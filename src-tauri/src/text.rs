//! Encoding detection, decoding, encoding and atomic writing of document text.

use std::path::Path;

use encoding_rs::{Encoding, UTF_16BE, UTF_16LE, UTF_8};

use crate::atomic_write;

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

#[inline]
pub fn looks_binary(bytes: &[u8]) -> bool {
    memchr::memchr(0, &bytes[..bytes.len().min(SNIFF_LEN)]).is_some()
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

/// BOM-less UTF-16 shows up as mostly-ASCII text with every other byte zero and
/// printable/whitespace code units (rejecting raw binary u16 arrays of control codes).
fn sniff_utf16(bytes: &[u8]) -> Option<&'static Encoding> {
    if bytes.len() < 4 || !bytes.len().is_multiple_of(2) {
        return None;
    }
    let sample = &bytes[..bytes.len().min(4096) & !1];
    let pairs = sample.len() / 2;
    let (mut even_zero, mut odd_zero, mut le_ctrl, mut be_ctrl) = (0usize, 0usize, 0usize, 0usize);
    for &[a, b] in sample.as_chunks::<2>().0 {
        if a == 0 {
            even_zero += 1;
        }
        if b == 0 {
            odd_zero += 1;
        }
        let le = u16::from_le_bytes([a, b]);
        let be = u16::from_be_bytes([a, b]);
        if le < 0x20 && !matches!(le, 0x09 | 0x0A | 0x0D) {
            le_ctrl += 1;
        }
        if be < 0x20 && !matches!(be, 0x09 | 0x0A | 0x0D) {
            be_ctrl += 1;
        }
    }
    let many = pairs * 2 / 5;
    let few = pairs / 20;
    if odd_zero > many && even_zero <= few && le_ctrl <= few {
        Some(UTF_16LE)
    } else if even_zero > many && odd_zero <= few && be_ctrl <= few {
        Some(UTF_16BE)
    } else {
        None
    }
}

/// Decodes file bytes to a String. With `forced` the given encoding label is
/// used as-is; otherwise: BOM, then BOM-less UTF-16 sniff, then strict UTF-8,
/// then statistical detection.
pub fn decode(bytes: Vec<u8>, forced: Option<&str>) -> Result<Decoded, String> {
    if let Some(label) = forced {
        let enc = Encoding::for_label(label.as_bytes())
            .ok_or_else(|| format!("Unknown encoding: {label}"))?;
        return Ok(decode_as(&bytes, enc, false));
    }

    if bytes.starts_with(UTF8_BOM) {
        let binary = looks_binary(&bytes[3..]);
        return Ok(decode_as(&bytes, UTF_8, binary));
    }
    if bytes.len().is_multiple_of(2) {
        if bytes.starts_with(&[0xFF, 0xFE]) {
            return Ok(decode_as(&bytes, UTF_16LE, false));
        }
        if bytes.starts_with(&[0xFE, 0xFF]) {
            return Ok(decode_as(&bytes, UTF_16BE, false));
        }
        if let Some(enc) = sniff_utf16(&bytes) {
            return Ok(decode_as(&bytes, enc, false));
        }
    }

    // Fast path: valid UTF-8 is adopted without copying.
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

/// The line ending most lines have ("lf", "crlf", "cr", or "" without line breaks),
/// and whether there are others. "cr" only if there is nothing else: beside others it is
/// how programs redraw a progress line in a log, not how lines end.
pub fn detect_eol(text: &str) -> (&'static str, bool) {
    let bytes = text.as_bytes();
    let (mut lf, mut crlf, mut cr) = (0usize, 0usize, 0usize);
    for pos in memchr::memchr2_iter(b'\n', b'\r', bytes) {
        if bytes[pos] == b'\r' {
            if bytes.get(pos + 1) != Some(&b'\n') {
                cr += 1;
            }
        } else if pos > 0 && bytes[pos - 1] == b'\r' {
            crlf += 1;
        } else {
            lf += 1;
        }
    }
    let eol = match (lf, crlf, cr) {
        (0, 0, 0) => "",
        (0, 0, _) => "cr",
        _ if lf >= crlf => "lf",
        _ => "crlf",
    };
    let kinds = [lf, crlf, cr].into_iter().filter(|&n| n > 0).count();
    (eol, kinds > 1)
}

pub enum Encoded {
    Utf8 { bom: &'static [u8] },
    Other(Vec<u8>),
}

/// Converts UTF-8 document text into the target encoding. Validates UTF-8 even
/// for UTF-8 targets and refuses to save if characters would be lost.
pub fn encode(utf8: &[u8], label: &str, bom: bool) -> Result<Encoded, String> {
    let enc = Encoding::for_label(label.as_bytes())
        .ok_or_else(|| format!("Unknown encoding: {label}"))?;
    let text = std::str::from_utf8(utf8).map_err(|_| "The document is not valid UTF-8.")?;
    if enc == UTF_8 {
        return Ok(Encoded::Utf8 {
            bom: if bom { UTF8_BOM } else { &[] },
        });
    }
    if enc == UTF_16LE || enc == UTF_16BE {
        let le = enc == UTF_16LE;
        let mut out = Vec::with_capacity(text.len() * 2 + 2);
        if bom {
            out.extend_from_slice(if le { &[0xFF, 0xFE] } else { &[0xFE, 0xFF] });
        }
        for unit in text.encode_utf16() {
            out.extend_from_slice(&if le { unit.to_le_bytes() } else { unit.to_be_bytes() });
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

/// Encodes `utf8` and writes it atomically to `path`.
pub fn write_encoded(path: &Path, utf8: &[u8], label: &str, bom: bool) -> Result<(), String> {
    match encode(utf8, label, bom)? {
        Encoded::Utf8 { bom } => atomic_write(path, &[bom, utf8]),
        Encoded::Other(bytes) => atomic_write(path, &[&bytes]),
    }
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Rng(u64);
    impl Rng {
        fn next(&mut self) -> u64 {
            self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            self.0
        }
        fn gen_range(&mut self, max: usize) -> usize {
            (self.next() as usize) % max
        }
    }

    fn rand_unicode(rng: &mut Rng, max_len: usize) -> String {
        const POOL: &[char] = &[
            'a', 'Z', '0', ' ', '\t', '\n', '\r', 'é', 'ö', 'İ', '中', '文', '日', '😀', '🦀', '☃',
        ];
        let len = rng.gen_range(max_len + 1);
        (0..len).map(|_| POOL[rng.gen_range(POOL.len())]).collect()
    }

    #[test]
    fn utf8_roundtrip_and_bom() {
        let d = decode("héllo\r\nwörld\r\n".as_bytes().to_vec(), None).unwrap();
        assert_eq!((d.encoding, d.bom, d.binary, d.lossy), ("UTF-8", false, false, false));
        assert_eq!(detect_eol(&d.text), ("crlf", false));

        let mut with_bom = UTF8_BOM.to_vec();
        with_bom.extend_from_slice(b"abc\n");
        let d = decode(with_bom, None).unwrap();
        assert!(d.bom && !d.binary && d.text == "abc\n");
        assert_eq!(detect_eol(&d.text), ("lf", false));
    }

    #[test]
    fn detects_line_endings_and_mixtures_anywhere_in_the_text() {
        assert_eq!(detect_eol("no breaks"), ("", false));
        assert_eq!(detect_eol("a\rb\rc\r"), ("cr", false));
        assert_eq!(detect_eol("a\r\nb\r\nc\n"), ("crlf", true));
        assert_eq!(detect_eol("a\nb\nprogress 1%\rprogress 2%\n"), ("lf", true));
        // Mostly progress output: still a file whose lines end with \n.
        assert_eq!(detect_eol("start\n1%\r2%\r3%\r4%\rdone\n"), ("lf", true));
        assert_eq!(detect_eol("a\nb\r\n"), ("lf", true));
        let far = format!("{}one\r\n", "line\n".repeat(200_000));
        assert_eq!(detect_eol(&far), ("lf", true));
        assert_eq!(detect_eol(&"line\r\n".repeat(200_000)), ("crlf", false));
    }

    #[test]
    fn property_utf8_and_utf16_roundtrip() {
        let mut rng = Rng(0x5EED_1234);
        for _ in 0..200 {
            let s = rand_unicode(&mut rng, 120);
            for (enc, bom) in [
                ("UTF-8", false),
                ("UTF-8", true),
                ("UTF-16LE", true),
                ("UTF-16BE", true),
            ] {
                let raw = match encode(s.as_bytes(), enc, bom).unwrap() {
                    Encoded::Utf8 { bom: b } => [b, s.as_bytes()].concat(),
                    Encoded::Other(v) => v,
                };
                let dec = decode(raw, None).unwrap();
                assert_eq!(dec.text, s, "roundtrip failed for {enc} bom={bom}");
                assert_eq!(dec.encoding, enc);
                assert_eq!(dec.bom, bom);
                assert!(!dec.lossy);
            }
        }
    }

    #[test]
    fn counterexample_fixes_invalid_utf8_and_binary_sniffing() {
        // Counterexample #3: invalid UTF-8 rejected even when target is UTF-8
        assert!(encode(&[0xFF, 0xFE, 0x80], "UTF-8", false).is_err());

        // Counterexample #4a: UTF-8 BOM followed by NULs is flagged binary
        let bom_bin = vec![0xEF, 0xBB, 0xBF, 0, 0, 0, 1, 2, 3];
        assert!(decode(bom_bin, None).unwrap().binary);

        // Counterexample #4b: binary u16 array is NOT misidentified as UTF-16 text
        let mut u16_bin = Vec::new();
        for v in 1u16..500u16 {
            u16_bin.extend_from_slice(&v.to_le_bytes());
        }
        let d = decode(u16_bin, None).unwrap();
        assert!(d.binary, "expected binary=true, got enc={} binary={}", d.encoding, d.binary);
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
    }

    #[test]
    fn legacy_encoding_detected_and_roundtrips() {
        let original = "这是一个用于测试编码检测的中文文本文件。内容需要足够长才能可靠地判断。";
        let (gbk, _, _) = encoding_rs::GBK.encode(original);
        let d = decode(gbk.to_vec(), None).unwrap();
        assert_eq!((d.encoding, d.text.as_str()), ("GBK", original));
        match encode(d.text.as_bytes(), d.encoding, false).unwrap() {
            Encoded::Other(bytes) => assert_eq!(bytes, gbk.to_vec()),
            _ => panic!("expected re-encoded bytes"),
        }
    }

    #[test]
    fn refuses_lossy_save_and_flags_binary() {
        assert!(encode("snowman ☃".as_bytes(), "windows-1252", false).is_err());
        assert!(encode("plain".as_bytes(), "windows-1252", false).is_ok());
        let d = decode(vec![0x89, b'P', b'N', b'G', 0, 0, 0, 1, 0xFF, 0xD8, 3], None).unwrap();
        assert!(d.binary);
    }
}
