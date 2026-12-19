import { describeSource, LiquidSyntaxError } from './errors.ts';

/**
 * Offsets into the template: `start` is where a text begins, an output's
 * `{{` or a tag's name; [`offset`, `end`) is the markup, an output's
 * expression or a tag's arguments, without surrounding spaces.
 */
export type Token =
  // raw marks a raw body, which is never blank text.
  | { type: 'text'; value: string; start: number; raw?: true }
  | { type: 'output'; start: number; offset: number; end: number }
  | { type: 'tag'; name: string; start: number; offset: number; end: number };

type TextToken = Extract<Token, { type: 'text' }>;

// Character codes are written inline with a comment: esbuild keeps
// top-level consts as variables.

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

/**
 * Splits `template` into tokens, applying whitespace control. Throws
 * LiquidSyntaxError for an unclosed or nameless tag, an unclosed output, raw
 * or comment, or a malformed inline comment.
 *
 * It makes one forward pass with indexOf and never backtracks, so hostile
 * input stays linear. Whitespace control is applied here rather than in the
 * parser, because raw and comment leave no token behind, yet trim around them
 * as tags do.
 */
export function tokenize(template: string): Token[] {
  const tokens: Token[] = [];
  const length = template.length;
  // The next {% at or after the last position asked for. Positions only move
  // forward, so each {% is found once instead of rescanning to the end.
  let nextTagOpen = -2;
  // Text that a following {%- or {{- may trim: only text that directly
  // precedes the tag, never a raw body, and never text with a comment or raw
  // block between it and the tag.
  let trimmable: TextToken | undefined;
  // Set by -}} or -%}: the next text loses its leading whitespace.
  let trimNext = false;
  // Set by outputEnd: the {{ ran into a {% before any }.
  let outputHitTag = false;
  // Set by skipBody: the end of the closing tag and whether it trims the text
  // after it.
  let closerEnd = 0;
  let closerTrims = false;

  function syntaxError(start: number, message: string): LiquidSyntaxError {
    const { line, column } = lineColumn(template, start);
    return new LiquidSyntaxError(message, line, column);
  }

  function findTagOpen(from: number): number {
    if (nextTagOpen !== -1 && nextTagOpen < from) {
      nextTagOpen = template.indexOf('{%', from);
    }
    return nextTagOpen;
  }

  function findOpen(from: number): number {
    let at = template.indexOf('{', from);
    while (at !== -1) {
      const next = template.charCodeAt(at + 1);
      if (next === 0x7b /* { */ || next === 0x25 /* % */) return at;
      at = template.indexOf('{', at + 1);
    }
    return -1;
  }

  /**
   * Where the token starting with the {{ at `open` ends, or -1 if nothing
   * ends it. It ends just after the first }, which makes a valid output only
   * when a second } follows. If a {% comes before that }, the token becomes a
   * tag that ends at the next %}, and outputHitTag is set.
   */
  function outputEnd(open: number): number {
    const close = template.indexOf('}', open + 2);
    const tagOpen = findTagOpen(open + 2);
    outputHitTag = tagOpen !== -1 && (close === -1 || tagOpen < close);
    if (outputHitTag) {
      const tagClose = template.indexOf('%}', tagOpen + 2);
      return tagClose === -1 ? -1 : tagClose + 2;
    }
    if (close === -1) return -1;
    return template.charCodeAt(close + 1) === 0x7d /* } */
      ? close + 2
      : close + 1;
  }

  /** The end of the tag name that starts at `at`, or `at` if there is none. */
  function nameEnd(at: number, allowHash: boolean): number {
    if (allowHash && template.charCodeAt(at) === 0x23 /* # */) return at + 1;
    let end = at;
    while (isWord(template.charCodeAt(end))) end++;
    return end;
  }

  /** Where a tag's name starts: after `{%`, an optional `-` and spaces. */
  function nameStart(open: number): number {
    let at = open + 2;
    if (template.charCodeAt(at) === 0x2d /* - */) at++;
    while (isSpace(template.charCodeAt(at))) at++;
    return at;
  }

  function isName(start: number, end: number, name: string): boolean {
    return end - start === name.length && template.startsWith(name, start);
  }

  /**
   * Whether the token [from, close + 2) ends a raw block. Only the last {% in
   * the token that is followed by a name decides. Returns that {%, where the
   * raw body ends, or -1.
   */
  function endrawAt(from: number, close: number): number {
    let at = template.lastIndexOf('{%', close - 1);
    while (at >= from) {
      const start = nameStart(at);
      const end = nameEnd(start, false);
      if (end > start) return isName(start, end, 'endraw') ? at : -1;
      at = at === 0 ? -1 : template.lastIndexOf('{%', at - 1);
    }
    return -1;
  }

  /** Where the token at `open` ends, or -1 if nothing ends it. */
  function tokenEnd(open: number): number {
    if (template.charCodeAt(open + 1) !== 0x25 /* % */) return outputEnd(open);
    const close = template.indexOf('%}', open + 2);
    return close === -1 ? -1 : close + 2;
  }

  /**
   * Skips a raw body from `from` to its endraw, and returns where the body
   * ends, or -1 if nothing closes it. Any token ending in %} can close it,
   * even one that starts with {{.
   */
  function skipRaw(from: number): number {
    let at = from;
    for (;;) {
      const open = findOpen(at);
      at = open === -1 ? -1 : tokenEnd(open);
      if (at === -1) return -1;
      const close = at - 2;
      if (template.charCodeAt(close) !== 0x25 /* % */) continue;
      const bodyEnd = endrawAt(open, close);
      if (bodyEnd !== -1) return setCloser(close, bodyEnd);
    }
  }

  /**
   * Skips a comment body from `from` to its endcomment, and returns where the
   * body ends, or -1 if nothing closes it. Only nested comments and raw
   * blocks count; outputs are skipped whole.
   */
  function skipComment(from: number): number {
    let depth = 1;
    let at = from;
    for (;;) {
      const open = findOpen(at);
      at = open === -1 ? -1 : tokenEnd(open);
      if (at === -1) return -1;
      if (template.charCodeAt(open + 1) !== 0x25 /* % */) continue;
      const start = nameStart(open);
      const end = nameEnd(start, true);
      if (isName(start, end, 'raw')) {
        if (skipRaw(at) === -1) return -1;
        at = closerEnd;
      } else if (isName(start, end, 'comment')) {
        depth++;
      } else if (isName(start, end, 'endcomment') && --depth === 0) {
        return setCloser(at - 2, open);
      }
    }
  }

  /** Errors name the outermost unclosed block. */
  function unclosedBlock(nameAt: number, name: string): LiquidSyntaxError {
    return syntaxError(
      nameAt,
      `Tag "${name}" was never closed with {% end${name} %}`
    );
  }

  function setCloser(close: number, bodyEnd: number): number {
    closerEnd = close + 2;
    closerTrims = template.charCodeAt(close - 1) === 0x2d; /* - */
    return bodyEnd;
  }

  function pushText(start: number, end: number, raw: boolean): void {
    let from = start;
    if (trimNext && !raw) {
      while (from < end && isStripSpace(template.charCodeAt(from))) from++;
    }
    trimNext = false;
    trimmable = undefined;
    if (from === end) return;
    const token: TextToken = {
      type: 'text',
      value: template.slice(from, end),
      start: from,
    };
    if (raw) token.raw = true;
    tokens.push(token);
    if (!raw) trimmable = token;
  }

  /** Applies a {%- or {{-: strips the end of the text just before it. */
  function trimBefore(): void {
    if (trimmable === undefined) return;
    const value = trimmable.value;
    let end = value.length;
    while (end > 0 && isStripSpace(value.charCodeAt(end - 1))) end--;
    if (end === 0) tokens.pop();
    else trimmable.value = value.slice(0, end);
    trimmable = undefined;
  }

  /** The first offset in [from, to) that isn't a space, or `to`. */
  function skip(from: number, to: number): number {
    while (from < to && isSpace(template.charCodeAt(from))) from++;
    return from;
  }

  /** `to`, moved back past spaces but not before `from`. */
  function trimEnd(from: number, to: number): number {
    while (to > from && isSpace(template.charCodeAt(to - 1))) to--;
    return to;
  }

  function readOutput(open: number): number {
    const end = outputEnd(open);
    if (
      end === -1 ||
      outputHitTag ||
      template.charCodeAt(end - 2) !== 0x7d /* } */
    ) {
      throw unclosedOutput(open);
    }
    const close = end - 2;
    const trimLeft = template.charCodeAt(open + 2) === 0x2d; /* - */
    const trimRight =
      close - 1 >= open + 2 && template.charCodeAt(close - 1) === 0x2d; /* - */
    if (trimLeft) trimBefore();
    pushOutput(
      open,
      trimLeft ? open + 3 : open + 2,
      trimRight ? close - 1 : close
    );
    trimmable = undefined;
    trimNext = trimRight;
    return end;
  }

  function pushOutput(open: number, from: number, to: number): void {
    const markupEnd = Math.max(from, to);
    const offset = skip(from, markupEnd);
    tokens.push({
      type: 'output',
      start: open,
      offset,
      end: trimEnd(offset, markupEnd),
    });
  }

  function unclosedOutput(open: number): LiquidSyntaxError {
    return syntaxError(
      open,
      `Output ${describeSource(template.slice(open))} was not closed with }}`
    );
  }

  function readTag(open: number): number {
    const close = template.indexOf('%}', open + 2);
    if (close === -1) throw unclosedTag(open);
    const start = nameStart(open);
    const end = nameEnd(start, true);
    if (end === start) throw namelessTag(open, close);
    const trimRight = template.charCodeAt(close - 1) === 0x2d; /* - */
    if (template.charCodeAt(open + 2) === 0x2d /* - */) trimBefore();
    trimmable = undefined;
    trimNext = trimRight;
    const markupEnd = trimRight ? Math.max(end, close - 1) : close;
    // Errors from here on point at the tag name, which may be on a later line
    // than the {%.
    if (isName(start, end, 'raw')) return readRaw(start, end, markupEnd, close);
    if (isName(start, end, 'comment')) return readComment(start, close);
    if (end - start === 1 && template.charCodeAt(start) === 0x23 /* # */) {
      if (!linesStartWithHash(start + 1, markupEnd)) {
        throw badInlineComment(open, start, close);
      }
      return close + 2;
    }
    pushTag(start, end, markupEnd);
    return close + 2;
  }

  function pushTag(start: number, nameEnd: number, markupEnd: number): void {
    const offset = skip(nameEnd, markupEnd);
    tokens.push({
      type: 'tag',
      name: template.slice(start, nameEnd),
      start,
      offset,
      end: trimEnd(offset, markupEnd),
    });
  }

  function unclosedTag(open: number): LiquidSyntaxError {
    return syntaxError(
      open,
      `Tag ${describeSource(template.slice(open))} was not closed with %}`
    );
  }

  function namelessTag(open: number, close: number): LiquidSyntaxError {
    return syntaxError(
      open,
      `Tag ${describeSource(template.slice(open, close + 2))} has no name`
    );
  }

  /** Pushes the raw body after the raw tag whose name is [start, end). */
  function readRaw(
    start: number,
    end: number,
    markupEnd: number,
    close: number
  ): number {
    if (skip(end, markupEnd) !== markupEnd) {
      throw syntaxError(start, 'Tag "raw" takes no arguments');
    }
    const bodyEnd = skipRaw(close + 2);
    if (bodyEnd === -1) throw unclosedBlock(start, 'raw');
    pushText(close + 2, bodyEnd, true);
    trimNext = closerTrims;
    return closerEnd;
  }

  function readComment(start: number, close: number): number {
    if (skipComment(close + 2) === -1) throw unclosedBlock(start, 'comment');
    trimNext = closerTrims;
    return closerEnd;
  }

  /**
   * Whether every line of an inline comment's text, [from, to), after the
   * first starts with #. Requiring it leaves room to end these comments at
   * the line without breaking templates.
   */
  function linesStartWithHash(from: number, to: number): boolean {
    let lineStart = false;
    for (let at = from; at < to; at++) {
      const code = template.charCodeAt(at);
      if (code === 0x0a /* newline */) lineStart = true;
      else if (lineStart && !isSpace(code)) {
        if (code !== 0x23 /* # */) return false;
        lineStart = false;
      }
    }
    return true;
  }

  function badInlineComment(
    open: number,
    nameAt: number,
    close: number
  ): LiquidSyntaxError {
    return syntaxError(
      nameAt,
      `Inline comment ${describeSource(template.slice(open, close + 2))} has a line that does not start with #`
    );
  }

  let at = 0;
  while (at < length) {
    const open = findOpen(at);
    if (open === -1) {
      pushText(at, length, false);
      break;
    }
    if (open > at) pushText(at, open, false);
    at =
      template.charCodeAt(open + 1) === 0x25 /* % */
        ? readTag(open)
        : readOutput(open);
  }
  return tokens;
}
