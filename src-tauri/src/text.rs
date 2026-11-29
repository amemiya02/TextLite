//! Encoding detection, decoding and encoding of document text.

use encoding_rs::{Encoding, UTF_16BE, UTF_16LE, UTF_8};

const UTF8_BOM: &[u8] = &[0xEF, 0xBB, 0xBF];
const SNIFF_LEN: usize = 8192;

pub struct Decoded {
    pub text: String,
    pub encoding: &'static str,
    pub bom: bool,
    /// The content looks like binary data rather than text.
    pub binary: bool,
    /// Some bytes were not valid in the chosen encoding and were replaced.
    pub lossy: bool,
}

fn looks_binary(bytes: &[u8]) -> bool {
    bytes[..bytes.len().min(SNIFF_LEN)].contains(&0)
}

fn bom_len(bytes: &[u8], enc: &'static Encoding) -> usize {
    if enc == UTF_8 && bytes.starts_with(UTF8_BOM) {
        3
    } else if (enc == UTF_16LE && bytes.starts_with(&[0xFF, 0xFE]))
        || (enc == UTF_16BE && bytes.starts_with(&[0xFE, 0xFF]))
    {
        2
    } else {
        0
    }
}

fn decode_as(bytes: &[u8], enc: &'static Encoding, binary: bool) -> Decoded {
    let skip = bom_len(bytes, enc);
    let (text, lossy) = enc.decode_without_bom_handling(&bytes[skip..]);
    Decoded {
        text: text.into_owned(),
        encoding: enc.name(),
        bom: skip > 0,
        binary,
        lossy,
    }
}

/// BOM-less UTF-16 shows up as mostly-ASCII text with every other byte zero.
fn sniff_utf16(bytes: &[u8]) -> Option<&'static Encoding> {
    if bytes.len() < 4 || bytes.len() % 2 != 0 {
        return None;
    }
    let sample = &bytes[..bytes.len().min(4096) & !1];
    let pairs = sample.len() / 2;
    let even_zero = sample.iter().step_by(2).filter(|&&b| b == 0).count();
    let odd_zero = sample.iter().skip(1).step_by(2).filter(|&&b| b == 0).count();
    let many = pairs * 2 / 5;
    let few = pairs / 20;
    if odd_zero > many && even_zero <= few {
        Some(UTF_16LE)
    } else if even_zero > many && odd_zero <= few {
        Some(UTF_16BE)
    } else {
        None
    }
}

/// Decodes file bytes to a String. With `forced` the given encoding label is
/// used as-is; otherwise: BOM, then strict UTF-8, then statistical detection.
pub fn decode(bytes: Vec<u8>, forced: Option<&str>) -> Result<Decoded, String> {
    if let Some(label) = forced {
        let enc = Encoding::for_label(label.as_bytes())
            .ok_or_else(|| format!("Unknown encoding: {label}"))?;
        return Ok(decode_as(&bytes, enc, false));
    }

    if bytes.starts_with(UTF8_BOM) {
        return Ok(decode_as(&bytes, UTF_8, false));
    }
    if bytes.starts_with(&[0xFF, 0xFE]) && bytes.len() % 2 == 0 {
        return Ok(decode_as(&bytes, UTF_16LE, false));
    }
    if bytes.starts_with(&[0xFE, 0xFF]) && bytes.len() % 2 == 0 {
        return Ok(decode_as(&bytes, UTF_16BE, false));
    }

    // Must come before the UTF-8 check: BOM-less UTF-16 of ASCII text is also
    // valid UTF-8 (full of NULs).
    if let Some(enc) = sniff_utf16(&bytes) {
        return Ok(decode_as(&bytes, enc, false));
    }

    // The common case: valid UTF-8 is adopted without copying.
    let bytes = match String::from_utf8(bytes) {
        Ok(text) => {
            let binary = looks_binary(text.as_bytes());
            return Ok(Decoded {
                text,
                encoding: UTF_8.name(),
                bom: false,
                binary,
                lossy: false,
            });
        }
        Err(e) => e.into_bytes(),
    };

    let binary = looks_binary(&bytes);
    let sample = &bytes[..bytes.len().min(1 << 20)];
    let mut detector = chardetng::EncodingDetector::new(chardetng::Iso2022JpDetection::Allow);
    detector.feed(sample, sample.len() == bytes.len());
    let enc = detector.guess(None, chardetng::Utf8Detection::Allow);
    Ok(decode_as(&bytes, enc, binary))
}

/// "crlf", "lf", or "" when the text has no line breaks to judge by.
pub fn detect_eol(text: &str) -> &'static str {
    let sample = &text.as_bytes()[..text.len().min(256 * 1024)];
    let (mut crlf, mut lf) = (0usize, 0usize);
    for (i, &b) in sample.iter().enumerate() {
        if b == b'\n' {
            if i > 0 && sample[i - 1] == b'\r' {
                crlf += 1;
            } else {
                lf += 1;
            }
        }
    }
    match (crlf, lf) {
        (0, 0) => "",
        _ if crlf > lf => "crlf",
        _ => "lf",
    }
}

pub enum Encoded {
    /// The UTF-8 input can be written as-is, after this (possibly empty) BOM.
    Utf8 { bom: &'static [u8] },
    Other(Vec<u8>),
}

/// Converts UTF-8 document text into the target encoding. Refuses to save if
/// characters would be lost, rather than silently corrupting the file.
pub fn encode(utf8: &[u8], label: &str, bom: bool) -> Result<Encoded, String> {
    let enc = Encoding::for_label(label.as_bytes())
        .ok_or_else(|| format!("Unknown encoding: {label}"))?;
    if enc == UTF_8 {
        return Ok(Encoded::Utf8 {
            bom: if bom { UTF8_BOM } else { &[] },
        });
    }
    let text = std::str::from_utf8(utf8).map_err(|_| "The document is not valid UTF-8.")?;
    if enc == UTF_16LE || enc == UTF_16BE {
        let le = enc == UTF_16LE;
        let mut out = Vec::with_capacity(text.len() * 2 + 2);
        if bom {
            out.extend_from_slice(if le { &[0xFF, 0xFE] } else { &[0xFE, 0xFF] });
        }
        for unit in text.encode_utf16() {
            out.extend_from_slice(&if le {
                unit.to_le_bytes()
            } else {
                unit.to_be_bytes()
            });
        }
        return Ok(Encoded::Other(out));
    }
    let (bytes, _, unmappable) = enc.encode(text);
    if unmappable {
        return Err(format!(
            "Some characters cannot be represented in {}. Save with a different encoding, such as UTF-8.",
            enc.name()
        ));
    }
    Ok(Encoded::Other(bytes.into_owned()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn utf8_roundtrip_and_bom() {
        let d = decode("héllo\r\nwörld\r\n".as_bytes().to_vec(), None).unwrap();
        assert_eq!(d.encoding, "UTF-8");
        assert!(!d.bom && !d.binary && !d.lossy);
        assert_eq!(detect_eol(&d.text), "crlf");

        let mut with_bom = UTF8_BOM.to_vec();
        with_bom.extend_from_slice(b"abc\n");
        let d = decode(with_bom, None).unwrap();
        assert!(d.bom);
        assert_eq!(d.text, "abc\n");
        assert_eq!(detect_eol(&d.text), "lf");
    }

    #[test]
    fn utf16_with_and_without_bom() {
        let text = "Hello, world! This is plain text.";
        let mut le = vec![0xFF, 0xFE];
        le.extend(text.encode_utf16().flat_map(|u| u.to_le_bytes()));
        let d = decode(le.clone(), None).unwrap();
        assert_eq!((d.encoding, d.bom, d.text.as_str()), ("UTF-16LE", true, text));

        let d = decode(le[2..].to_vec(), None).unwrap();
        assert_eq!((d.encoding, d.bom, d.text.as_str()), ("UTF-16LE", false, text));

        match encode(text.as_bytes(), "utf-16le", true).unwrap() {
            Encoded::Other(bytes) => assert_eq!(bytes, le),
            _ => panic!("expected re-encoded bytes"),
        }
    }

    #[test]
    fn legacy_encoding_detected_and_roundtrips() {
        let original = "这是一个用于测试编码检测的中文文本文件。内容需要足够长才能可靠地判断。";
        let (gbk, _, _) = encoding_rs::GBK.encode(original);
        let d = decode(gbk.to_vec(), None).unwrap();
        assert_eq!(d.encoding, "GBK");
        assert_eq!(d.text, original);
        match encode(d.text.as_bytes(), d.encoding, false).unwrap() {
            Encoded::Other(bytes) => assert_eq!(bytes, gbk.to_vec()),
            _ => panic!("expected re-encoded bytes"),
        }
    }

    #[test]
    fn refuses_lossy_save() {
        assert!(encode("snowman ☃".as_bytes(), "windows-1252", false).is_err());
        assert!(encode("plain".as_bytes(), "windows-1252", false).is_ok());
    }

    #[test]
    fn flags_binary() {
        let d = decode(vec![0x89, b'P', b'N', b'G', 0, 0, 0, 1, 0xFF, 0xD8, 3], None).unwrap();
        assert!(d.binary);
    }
}
