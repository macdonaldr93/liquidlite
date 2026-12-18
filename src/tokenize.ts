// Splits a template into text, output and tag tokens, following the closing
// rules of Shopify's tokenizer. It makes one forward pass with indexOf and
// never backtracks, so hostile input stays linear. Whitespace control is
// applied here rather than in the parser, because raw and comment leave no
// token behind, yet Shopify trims around them as tags.
import { describeSource, LiquidSyntaxError } from './errors.ts';

/**
 * Offsets into the template: `start` is where a text begins, an output's
 * `{{` or a tag's name; `offset` is where its `markup` begins: an output's
 * expression or a tag's arguments.
 */
export type Token =
  // raw marks a raw body, which is never blank text.
  | { type: 'text'; value: string; start: number; raw?: true }
  | { type: 'output'; markup: string; start: number; offset: number }
  | {
      type: 'tag';
      name: string;
      markup: string;
      start: number;
      offset: number;
    };

type TextToken = Extract<Token, { type: 'text' }>;

// Character codes are written inline with a comment: esbuild keeps
// top-level consts as variables.

/** Tab, newline, vertical tab, form feed, carriage return and space: ASCII only. */
export function isSpace(code: number): boolean {
  return code === 0x20 || (code >= 0x09 && code <= 0x0d);
}

/** What whitespace control trims: isSpace() and NUL. */
function isStripSpace(code: number): boolean {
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
 */
export function tokenize(template: string): Token[] {
  const tokens: Token[] = [];
  const length = template.length;
  // The next {% at or after the last position asked for. Positions only move
  // forward, so each {% is found once instead of rescanning to the end.
  let nextTagOpen = -2;
  // Text that a following {%- or {{- may trim. Shopify trims only text that
  // directly precedes the tag: never a raw body, and never text with a
  // comment or raw block between it and the tag.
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
   * ends it. Shopify ends it just after the first }, which makes a valid
   * output only when a second } follows. If a {% comes before
   * that }, the token becomes a tag that ends at the next %}, and
   * outputHitTag is set.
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
   * Whether the token [from, close + 2) ends a raw block. Shopify looks only
   * at the last {% in the token that is followed by a name, so that one
   * decides. Returns that {%, where the raw body ends, or -1.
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

  /**
   * Skips the body of the raw or comment whose name is at `nameAt`, from
   * `from` to its closing tag, and returns where the body ends. A comment
   * skips everything but nested comments and raw blocks. Errors name the
   * outermost unclosed block.
   */
  function skipBody(from: number, nameAt: number, name: string): number {
    let inRaw = name === 'raw';
    let depth = inRaw ? 0 : 1;
    let at = from;
    for (;;) {
      const open = findOpen(at);
      if (open === -1) break;
      let close: number;
      if (template.charCodeAt(open + 1) === 0x25 /* % */) {
        close = template.indexOf('%}', open + 2);
      } else {
        const end = outputEnd(open);
        if (end === -1) break;
        // A raw body ends at any token ending in %}, even one that starts
        // with {{; a comment only reads tokens that start with {%.
        if (!inRaw || template.charCodeAt(end - 2) !== 0x25 /* % */) {
          at = end;
          continue;
        }
        close = end - 2;
      }
      if (close === -1) break;
      at = close + 2;
      if (inRaw) {
        const bodyEnd = endrawAt(open, close);
        if (bodyEnd === -1) continue;
        inRaw = false;
        if (depth === 0) return setCloser(close, bodyEnd);
        continue;
      }
      const start = nameStart(open);
      const end = nameEnd(start, true);
      if (isName(start, end, 'raw')) inRaw = true;
      else if (isName(start, end, 'comment')) depth++;
      else if (isName(start, end, 'endcomment') && --depth === 0) {
        return setCloser(close, open);
      }
    }
    throw syntaxError(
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

  /** The source between `start` and `end` without surrounding spaces. */
  function strip(start: number, end: number): string {
    const from = skip(start, end);
    let to = end;
    while (to > from && isSpace(template.charCodeAt(to - 1))) to--;
    return template.slice(from, to);
  }

  function readOutput(open: number): number {
    const end = outputEnd(open);
    if (
      end === -1 ||
      outputHitTag ||
      template.charCodeAt(end - 2) !== 0x7d /* } */
    ) {
      throw syntaxError(
        open,
        `Output ${describeSource(template.slice(open))} was not closed with }}`
      );
    }
    const close = end - 2;
    const trimLeft = template.charCodeAt(open + 2) === 0x2d; /* - */
    const trimRight =
      close - 1 >= open + 2 && template.charCodeAt(close - 1) === 0x2d; /* - */
    const markupStart = trimLeft ? open + 3 : open + 2;
    const markupEnd = Math.max(markupStart, trimRight ? close - 1 : close);
    if (trimLeft) trimBefore();
    const offset = skip(markupStart, markupEnd);
    tokens.push({
      type: 'output',
      markup: strip(offset, markupEnd),
      start: open,
      offset,
    });
    trimmable = undefined;
    trimNext = trimRight;
    return end;
  }

  function readTag(open: number): number {
    const close = template.indexOf('%}', open + 2);
    if (close === -1) {
      throw syntaxError(
        open,
        `Tag ${describeSource(template.slice(open))} was not closed with %}`
      );
    }
    const start = nameStart(open);
    const end = nameEnd(start, true);
    if (end === start) {
      throw syntaxError(
        open,
        `Tag ${describeSource(template.slice(open, close + 2))} has no name`
      );
    }
    const trimRight = template.charCodeAt(close - 1) === 0x2d; /* - */
    const markupEnd = trimRight ? Math.max(end, close - 1) : close;
    if (template.charCodeAt(open + 2) === 0x2d /* - */) trimBefore();
    trimmable = undefined;
    trimNext = trimRight;

    // Errors from here on point at the tag name, whose line Shopify reports.
    if (isName(start, end, 'raw')) {
      if (strip(end, markupEnd) !== '') {
        throw syntaxError(start, 'Tag "raw" takes no arguments');
      }
      const bodyEnd = skipBody(close + 2, start, 'raw');
      pushText(close + 2, bodyEnd, true);
      trimNext = closerTrims;
      return closerEnd;
    }
    if (isName(start, end, 'comment')) {
      skipBody(close + 2, start, 'comment');
      trimNext = closerTrims;
      return closerEnd;
    }
    if (end - start === 1 && template.charCodeAt(start) === 0x23 /* # */) {
      checkInlineComment(open, start, markupEnd, close);
      return close + 2;
    }
    tokens.push({
      type: 'tag',
      name: template.slice(start, end),
      markup: strip(end, markupEnd),
      start,
      offset: skip(end, markupEnd),
    });
    return close + 2;
  }

  /**
   * Throws unless every line of the inline comment's text, up to `markupEnd`,
   * after the first starts with #. Shopify requires it so that a later
   * version can end these comments at the line without breaking templates.
   */
  function checkInlineComment(
    open: number,
    nameAt: number,
    markupEnd: number,
    close: number
  ): void {
    let lineStart = false;
    for (let at = nameAt + 1; at < markupEnd; at++) {
      const code = template.charCodeAt(at);
      if (
        code === 0x0a /*
         */
      )
        lineStart = true;
      else if (lineStart && !isSpace(code)) {
        if (code !== 0x23 /* # */) {
          throw syntaxError(
            nameAt,
            `Inline comment ${describeSource(template.slice(open, close + 2))} has a line that does not start with #`
          );
        }
        lineStart = false;
      }
    }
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
