/** Tab, newline, vertical tab, form feed, carriage return and space: ASCII only. */
export function isSpace(code: number): boolean {
  return code === 0x20 || (code >= 0x09 && code <= 0x0d);
}

/** What whitespace control trims: isSpace() and NUL. */
export function isStripSpace(code: number): boolean {
  return code === 0 || isSpace(code);
}

/** ASCII letters, digits and _. */
export function isWord(code: number): boolean {
  return (
    (code >= 0x61 && code <= 0x7a) ||
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x30 && code <= 0x39) ||
    code === 0x5f
  );
}

/** The first offset in [from, to) of `text` that isn't a space, or `to`. */
export function skipSpace(text: string, from: number, to: number): number {
  while (from < to && isSpace(text.charCodeAt(from))) from++;
  return from;
}

/**
 * The 1-based line and column of `offset`. Only errors need it, so it's
 * computed then rather than tracked for every token. Lines end at \n, so
 * \r\n counts once.
 */
export function lineColumn(
  template: string,
  offset: number
): { line: number; column: number } {
  let line = 1;
  let lineStart = 0;
  let next = template.indexOf('\n');
  while (next !== -1 && next < offset) {
    line++;
    lineStart = next + 1;
    next = template.indexOf('\n', lineStart);
  }
  return { line, column: offset - lineStart + 1 };
}
