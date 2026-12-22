// JSON layout. Works on the text itself rather than on parsed values, so long
// numbers, key order, duplicate keys and escapes come out exactly as written.

/** Lays out JSON with one `indent` per level, or on a single line when it is null. Throws if `source` is not JSON. */
export function formatJson(source: string, indent: string | null): string {
  JSON.parse(source);
  const out: string[] = [];
  const colon = indent === null ? ":" : ": ";
  let depth = 0;
  const breakLine = () => {
    if (indent !== null) out.push("\n", indent.repeat(depth));
  };
  const skipSpace = (i: number) => {
    while (i < source.length && source.charCodeAt(i) <= 32) i++;
    return i;
  };

  let i = skipSpace(0);
  while (i < source.length) {
    const c = source[i];
    if (c === "{" || c === "[") {
      const next = skipSpace(i + 1);
      if (source[next] === "}" || source[next] === "]") {
        out.push(c, source[next]);
        i = next + 1;
      } else {
        out.push(c);
        depth++;
        breakLine();
        i++;
      }
    } else if (c === "}" || c === "]") {
      depth--;
      breakLine();
      out.push(c);
      i++;
    } else if (c === ",") {
      out.push(c);
      breakLine();
      i++;
    } else if (c === ":") {
      out.push(colon);
      i++;
    } else {
      const from = i;
      if (c === '"') {
        for (i++; source[i] !== '"'; i++) if (source[i] === "\\") i++;
        i++;
      } else {
        while (i < source.length && source.charCodeAt(i) > 32 && !",:]}".includes(source[i])) i++;
      }
      out.push(source.slice(from, i));
    }
    i = skipSpace(i);
  }
  return out.join("");
}
