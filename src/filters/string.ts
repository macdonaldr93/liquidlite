import { isEmpty } from '../compare.ts';
import { LiquidLimitError, LiquidRenderError } from '../errors.ts';
import { addItems, isTooLong, limits, position } from '../limits.ts';
import { applyCommand, lookup } from '../lookup.ts';
import { toInteger } from '../numbers.ts';
import { toText } from '../print.ts';
import { codePoints, isPair, isStripSpace } from '../text.ts';
import { truthy } from '../values.ts';

function joinWithinLimit(text: string, more: string): string {
  if (text.length + more.length > limits.length) {
    throw new LiquidLimitError('length', limits.length, position);
  }
  return text + more;
}

function argumentInteger(value: unknown): number {
  const integer = toInteger(value);
  if (integer === undefined) {
    throw new LiquidRenderError('Invalid integer', position);
  }
  return Number(integer);
}

function indexAfterCodePoints(text: string, points: number): number {
  let index = 0;
  for (; points > 0 && index < text.length; points--) {
    index += isPair(text, index) ? 2 : 1;
  }
  return index;
}

export function append(input: unknown, string: unknown): string {
  return joinWithinLimit(toText(input), toText(string));
}

export function prepend(input: unknown, string: unknown): string {
  return joinWithinLimit(toText(string), toText(input));
}

/**
 * `change` applied to the text of `input`. It can triple the length, so the
 * text is checked first; filter() checks the result.
 */
function changeCase(input: unknown, change: (text: string) => string): string {
  const text = toText(input);
  if (isTooLong(text)) {
    throw new LiquidLimitError('length', limits.length, position);
  }
  return change(text);
}

export function upcase(input: unknown): string {
  return changeCase(input, (text) => text.toUpperCase());
}

/** Σ is lowered first on its own, so no final-sigma rule turns it into ς. */
function lowercase(text: string): string {
  return text.replaceAll('Σ', 'σ').toLowerCase();
}

export function downcase(input: unknown): string {
  return changeCase(input, lowercase);
}

/** Title-cases the first character and lowercases the rest. */
export function capitalize(input: unknown): string {
  return changeCase(input, (text) => {
    const first = isPair(text, 0) ? 2 : 1;
    return titleCase(text.slice(0, first)) + lowercase(text.slice(first));
  });
}

/** DŽ, LJ, NJ and DZ, each in upper, title and lower case. */
const DIGRAPHS = 'ǄǅǆǇǈǉǊǋǌǱǲǳ';

function titleCase(letter: string): string {
  const digraph = letter === '' ? -1 : DIGRAPHS.indexOf(letter);
  if (digraph >= 0) return DIGRAPHS[digraph - (digraph % 3) + 1];
  const upper = letter.toUpperCase();
  // A Greek letter with a subscript iota keeps it as a mark, where
  // uppercasing makes it a capital Ι. Only a letter and the mark compose
  // into one title case letter; a perispomeni between them stays apart.
  if (/.\u0345/.test(letter.normalize('NFD'))) {
    const title = `${upper.slice(0, -1)}\u0345`;
    return upper.length > 2 ? title : title.normalize('NFC');
  }
  // A letter that uppercases to several, such as ß to SS, keeps only its
  // first capital: Ss.
  const capital = upper.search(/\p{Uppercase}/u) + 1;
  return capital > 0
    ? upper.slice(0, capital) + upper.slice(capital).toLowerCase()
    : upper;
}

// Unicode spaces such as U+00A0 are not stripped. Trimmed by index, since a
// pattern such as /\s+$/ backtracks through every run of spaces that isn't at
// the end.
function trimStart(text: string): string {
  let from = 0;
  while (from < text.length && isStripSpace(text.charCodeAt(from))) {
    from++;
  }
  return text.slice(from);
}

function trimEnd(text: string): string {
  let to = text.length;
  while (to > 0 && isStripSpace(text.charCodeAt(to - 1))) to--;
  return text.slice(0, to);
}

export function strip(input: unknown): string {
  return trimEnd(trimStart(toText(input)));
}

export function lstrip(input: unknown): string {
  return trimStart(toText(input));
}

export function rstrip(input: unknown): string {
  return trimEnd(toText(input));
}

/** Strips, then makes each run of ASCII whitespace one space; nil stays nil. */
export function squish(input: unknown): unknown {
  return input == null ? input : strip(input).replace(/[\t-\r ]+/g, ' ');
}

export function stripNewlines(input: unknown): string {
  return toText(input).replace(/\r?\n/g, '');
}

export function newlineToBr(input: unknown): string {
  const text = toText(input);
  let length = text.length;
  for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n', at + 1)) {
    length += text.charCodeAt(at - 1) === 13 ? 5 : 6;
  }
  if (length > limits.length) {
    throw new LiquidLimitError('length', limits.length, position);
  }
  return text.replace(/\r?\n/g, '<br />\n');
}

/** An opener and the closer that ends the span it starts. */
type Span = readonly [string, string];

const BLOCKS: readonly Span[] = [
  ['<script', '</script>'],
  ['<!--', '-->'],
  ['<style', '</style>'],
];
const TAGS: readonly Span[] = [['<', '>']];
const NO_CLOSER = -1;

export function stripHtml(input: unknown): string {
  return removeSpans(removeSpans(toText(input), BLOCKS), TAGS);
}

/**
 * Removes each span from an opener to the first closer after it. Where each
 * closer was last found is kept, so no stretch of text is searched twice for
 * the same closer, however many openers lack one.
 */
function removeSpans(text: string, spans: readonly Span[]): string {
  const closers = spans.map(() => 0);
  let out = '';
  let copied = 0;
  for (let at = text.indexOf('<'); at >= 0; at = text.indexOf('<', at)) {
    const end = spanEnd(text, at, spans, closers);
    if (end < 0) {
      at++;
    } else {
      out += text.slice(copied, at);
      copied = at = end;
    }
  }
  return out + text.slice(copied);
}

/** Where the span starting at `at` ends, or -1 when none starts there. */
function spanEnd(
  text: string,
  at: number,
  spans: readonly Span[],
  closers: number[]
): number {
  for (let i = 0; i < spans.length; i++) {
    const [opener, closer] = spans[i];
    if (!text.startsWith(opener, at)) continue;
    const after = at + opener.length;
    if (closers[i] !== NO_CLOSER && closers[i] < after) {
      closers[i] = text.indexOf(closer, after);
    }
    if (closers[i] !== NO_CLOSER) return closers[i] + closer.length;
  }
  return -1;
}

const REPLACEMENT_ESCAPE = /\\(k<|[\d&`'\\+])/g;

/**
 * Groups \1 to \9 and \+ insert nothing, as a text pattern has none. Length
 * is checked as it grows, since each \` or \' can copy the whole text.
 */
function expand(
  replacement: string,
  text: string,
  at: number,
  end: number,
  room: number
): string {
  let length = replacement.length;
  return replacement.replace(REPLACEMENT_ESCAPE, (_, escape: string) => {
    if (escape === 'k<') {
      throw new LiquidRenderError(
        "Named group in replacement isn't supported",
        position
      );
    }
    const match = text.slice(at, end);
    const parts: Partial<Record<string, string>> = {
      0: match,
      '&': match,
      '`': text.slice(0, at),
      "'": text.slice(end),
      '\\': '\\',
    };
    const part = parts[escape] ?? '';
    if ((length += part.length - 2) > room) {
      throw new LiquidLimitError('length', limits.length, position);
    }
    return part;
  });
}

/** Where `target` matches next; empty, it matches at every code point. */
function nextMatch(text: string, target: string, at: number): number {
  if (target !== '') return text.indexOf(target, at + target.length);
  if (at >= text.length) return -1;
  return at + (isPair(text, at) ? 2 : 1);
}

/**
 * `insert` before, between and after the code points of `text`, joined at
 * once: appending twice per code point builds a string of millions of
 * pieces, each taking far more memory than its text.
 */
function betweenCodePoints(text: string, insert: string): string {
  const points = Array.from(text);
  const length = text.length + (points.length + 1) * insert.length;
  if (length > limits.length) {
    throw new LiquidLimitError('length', limits.length, position);
  }
  return points.length > 0 ? insert + points.join(insert) + insert : insert;
}

function substitute(
  input: unknown,
  pattern: unknown,
  replacement: unknown,
  all: boolean
): string {
  const text = toText(input);
  const target = toText(pattern);
  const replacementText = toText(replacement);
  const escapes = replacementText.includes('\\');
  if (all && target === '' && !escapes) {
    return betweenCodePoints(text, replacementText);
  }
  return replaceMatches(text, target, replacementText, all, escapes);
}

/**
 * `text` with its first match of `target`, or every match if `all`, replaced.
 * `escapes` says whether `replacement` holds backslash escapes to expand.
 */
function replaceMatches(
  text: string,
  target: string,
  replacement: string,
  all: boolean,
  escapes: boolean
): string {
  let out = '';
  let copied = 0;
  for (
    let at = text.indexOf(target);
    at >= 0;
    at = all ? nextMatch(text, target, at) : -1
  ) {
    out = joinWithinLimit(out, text.slice(copied, at));
    const end = at + target.length;
    const room = limits.length - out.length;
    out = joinWithinLimit(
      out,
      escapes ? expand(replacement, text, at, end, room) : replacement
    );
    copied = end;
  }
  return joinWithinLimit(out, text.slice(copied));
}

export function replace(
  input: unknown,
  pattern: unknown,
  replacement: unknown = ''
): string {
  return substitute(input, pattern, replacement, true);
}

export function replaceFirst(
  input: unknown,
  pattern: unknown,
  replacement: unknown = ''
): string {
  return substitute(input, pattern, replacement, false);
}

// Apart from replace, as a built-in's mark gives its function one arity.
export function remove(input: unknown, pattern: unknown): string {
  return substitute(input, pattern, '', true);
}

export function removeFirst(input: unknown, pattern: unknown): string {
  return substitute(input, pattern, '', false);
}

/**
 * Where `pattern` last starts in `text`, or -1. A backward KMP search, as
 * lastIndexOf can take time in the product of their lengths.
 */
function lastIndexIn(text: string, pattern: string): number {
  const { length } = pattern;
  function unit(i: number) {
    return pattern.charCodeAt(length - 1 - i);
  }
  const fallback = new Int32Array(length);
  for (let i = 1, k = 0; i < length; i++) {
    while (k > 0 && unit(i) !== unit(k)) k = fallback[k - 1];
    if (unit(i) === unit(k)) k++;
    fallback[i] = k;
  }
  for (let i = text.length - 1, k = 0; i >= 0; i--) {
    const code = text.charCodeAt(i);
    while (k > 0 && code !== unit(k)) k = fallback[k - 1];
    if (code === unit(k) && ++k === length) return i;
  }
  return length === 0 ? text.length : -1;
}

/** The replacement goes in as it is, backslashes included. */
export function replaceLast(
  input: unknown,
  pattern: unknown,
  replacement: unknown
): string {
  const text = toText(input);
  const target = toText(pattern);
  const at = lastIndexIn(text, target);
  if (at < 0) return text;
  const start = joinWithinLimit(text.slice(0, at), toText(replacement));
  return joinWithinLimit(start, text.slice(at + target.length));
}

export function removeLast(input: unknown, pattern: unknown): string {
  return replaceLast(input, pattern, '');
}

/** Every part counts against the length limit, as each costs memory. */
export function split(input: unknown, pattern: unknown): string[] {
  const text = toText(input);
  const separator = toText(pattern);
  if (separator === '') {
    if (addItems(codePoints(text))) {
      throw new LiquidLimitError('length', limits.length, position);
    }
    return Array.from(text);
  }
  const parts = separator === ' ' ? splitWords(text) : splitOn(text, separator);
  if (addItems(parts.length)) {
    throw new LiquidLimitError('length', limits.length, position);
  }
  return parts;
}

function splitWords(text: string): string[] {
  return text.match(/[^\t-\r ]+/g) ?? [];
}

function splitOn(text: string, separator: string): string[] {
  const parts = text.split(separator);
  while (parts.at(-1) === '') parts.pop();
  return parts;
}

/** [from, to) for `length` of `count` items from `offset`, if in range. */
function sliceRange(
  count: number,
  offset: number,
  length: number
): [number, number] | undefined {
  const from = offset < 0 ? count + offset : offset;
  if (from < 0 || from > count || length < 0) return undefined;
  return [from, Math.min(from + length, count)];
}

/** Code points of a string or items of an array; negative offsets count back. */
export function slice(
  input: unknown,
  offset: unknown,
  length: unknown = 1
): unknown {
  const start = argumentInteger(offset);
  const count = truthy(length) ? argumentInteger(length) : 1;
  if (Array.isArray(input)) {
    const range = sliceRange(input.length, start, count);
    return range ? input.slice(...range) : [];
  }
  const text = toText(input);
  const range = sliceRange(codePoints(text), start, count);
  if (!range) return '';
  const [from, to] = range;
  return text.slice(
    indexAfterCodePoints(text, from),
    indexAfterCodePoints(text, to)
  );
}

/** At most `length` code points, the ellipsis included; nil stays nil. */
export function truncate(
  input: unknown,
  length: unknown = 50,
  ellipsis: unknown = '...'
): unknown {
  if (input == null) return input;
  const text = toText(input);
  const most = argumentInteger(length);
  const tail = toText(ellipsis);
  if (codePoints(text) <= most) return text;
  const kept = indexAfterCodePoints(text, most - codePoints(tail));
  return joinWithinLimit(text.slice(0, kept), tail);
}

/** The first `words` words joined by spaces, then the ellipsis; nil stays nil. */
export function truncatewords(
  input: unknown,
  words: unknown = 15,
  ellipsis: unknown = '...'
): unknown {
  if (input == null) return input;
  const text = toText(input);
  const kept = leadingWords(text, Math.max(argumentInteger(words), 1));
  return kept ? joinWithinLimit(kept.join(' '), toText(ellipsis)) : text;
}

/** The first `count` words of `text`, when anything follows them. */
function leadingWords(text: string, count: number): string[] | undefined {
  const word = /[^\t-\r ]+/g;
  const words: string[] = [];
  while (words.length < count) {
    const match = word.exec(text);
    if (!match) return undefined;
    words.push(match[0]);
  }
  return word.lastIndex < text.length ? words : undefined;
}

const encoder = new TextEncoder();

function percentByte(byte: number): string {
  return byte === 32
    ? '+'
    : `%${byte.toString(16).padStart(2, '0').toUpperCase()}`;
}

// Runs are capped so each one's growth is checked before much is built.
const UNRESERVED_RUN = /[^\w.~-]{1,4096}/gu;

/** Spaces become +, and nil stays nil. */
export function urlEncode(input: unknown): unknown {
  if (input == null) return input;
  const text = toText(input);
  let length = text.length;
  return text.replace(UNRESERVED_RUN, (run) => {
    // Joined at once, as appending byte by byte builds a string of
    // thousands of pieces that takes far more memory than its text.
    const encoded = Array.from(encoder.encode(run), percentByte).join('');
    length += encoded.length - run.length;
    if (length > limits.length) {
      throw new LiquidLimitError('length', limits.length, position);
    }
    return encoded;
  });
}

/** + becomes a space, and nil stays nil. */
export function urlDecode(input: unknown): unknown {
  if (input == null) return input;
  return toText(input)
    .replaceAll('+', ' ')
    .replace(/(?:%[\da-f]{2})+/gi, (run) => {
      try {
        return decodeURIComponent(run);
      } catch {
        throw new LiquidRenderError('Invalid byte sequence in UTF-8', position);
      }
    });
}

function encodeBase64(input: unknown): string {
  const text = toText(input);
  // Base64 is longer than the text, so this check spares encoding it.
  if (isTooLong(text)) {
    throw new LiquidLimitError('length', limits.length, position);
  }
  const bytes = encoder.encode(text);
  if (Math.ceil(bytes.length / 3) * 4 > limits.length) {
    throw new LiquidLimitError('length', limits.length, position);
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

export function base64Encode(input: unknown): string {
  return encodeBase64(input);
}

export function base64UrlSafeEncode(input: unknown): string {
  return encodeBase64(input).replace(/[+/]/g, (c) => (c === '+' ? '-' : '_'));
}

// With the length a multiple of 4, the character before the padding must
// leave no stray bits.
const PADDED_BASE64 = /^[\dA-Za-z+/]*(?:[AQgw]==|[AEIMQUYcgkosw048]=)?$/;

// ignoreBOM keeps a leading byte order mark, which decoding would drop.
const utf8 = new TextDecoder('utf-8', { ignoreBOM: true });

/** Bytes that aren't UTF-8 become U+FFFD. */
function decodeBase64(text: string): string {
  if (text.length % 4 !== 0 || !PADDED_BASE64.test(text)) {
    throw new LiquidRenderError('Invalid base64', position);
  }
  return utf8.decode(Uint8Array.from(atob(text), (c) => c.charCodeAt(0)));
}

export function base64Decode(input: unknown): string {
  return decodeBase64(toText(input));
}

function padBase64(text: string): string {
  return text.endsWith('=') ? text : text.padEnd((text.length + 3) & ~3, '=');
}

/** Padding is optional, and + and / are accepted as well as - and _. */
export function base64UrlSafeDecode(input: unknown): string {
  return decodeBase64(
    padBase64(toText(input)).replace(/[-_]/g, (c) => (c === '-' ? '+' : '/'))
  );
}

/** `fallback` for nil, false, '', [] or {}; `allow_false: true` keeps false. */
export function defaultTo(
  input: unknown,
  fallback: unknown = '',
  options?: unknown
): unknown {
  const unset = truthy(lookup(options, 'allow_false'))
    ? input == null
    : !truthy(input);
  return unset || isEmpty(input) ? fallback : input;
}

/** Code points, items or entries; an integer's size is its byte count. */
export function size(input: unknown): unknown {
  return applyCommand(input, 'size') ?? 0;
}
