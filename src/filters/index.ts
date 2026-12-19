import { escape, escapeOnce, raw } from '../escape.ts';
import {
  abs,
  atLeast,
  atMost,
  ceil,
  dividedBy,
  floor,
  minus,
  modulo,
  plus,
  round,
  times,
} from './number.ts';
import {
  append,
  base64Decode,
  base64Encode,
  base64UrlSafeDecode,
  base64UrlSafeEncode,
  capitalize,
  defaultTo,
  downcase,
  lstrip,
  newlineToBr,
  prepend,
  removeLast,
  replace,
  replaceFirst,
  replaceLast,
  rstrip,
  size,
  slice,
  split,
  squish,
  strip,
  stripHtml,
  stripNewlines,
  truncate,
  truncatewords,
  upcase,
  urlDecode,
  urlEncode,
} from './string.ts';

/**
 * A custom filter: called with the value before the pipe, then its
 * arguments. Its result is escaped unless it comes from safe().
 */
export type Filter = (input: unknown, ...args: unknown[]) => unknown;

// Null-prototype, so no filter name from a template can reach a prototype.
const table = <T>(entries: Record<string, T>): Partial<Record<string, T>> =>
  Object.freeze(Object.assign(Object.create(null) as object, entries));

// A built-in's required parameters, `length` less the input, are the fewest
// positional arguments a call may pass.
export const filters = table<Filter>({
  abs,
  append,
  at_least: atLeast,
  at_most: atMost,
  base64_decode: base64Decode,
  base64_encode: base64Encode,
  base64_url_safe_decode: base64UrlSafeDecode,
  base64_url_safe_encode: base64UrlSafeEncode,
  capitalize,
  ceil,
  default: defaultTo,
  divided_by: dividedBy,
  downcase,
  escape,
  escape_once: escapeOnce,
  floor,
  h: escape,
  lstrip,
  minus,
  modulo,
  newline_to_br: newlineToBr,
  plus,
  prepend,
  raw,
  remove: replace,
  remove_first: replaceFirst,
  remove_last: removeLast,
  replace,
  replace_first: replaceFirst,
  replace_last: replaceLast,
  round,
  rstrip,
  size,
  slice,
  split,
  squish,
  strip,
  strip_html: stripHtml,
  strip_newlines: stripNewlines,
  times,
  truncate,
  truncatewords,
  upcase,
  url_decode: urlDecode,
  url_encode: urlEncode,
});

/**
 * The most positional arguments a filter with optional parameters takes.
 * Every other filter takes exactly its required ones.
 */
export const MAX_ARGS = table<number>({
  default: 2,
  replace: 2,
  replace_first: 2,
  round: 1,
  slice: 2,
  truncate: 2,
  truncatewords: 2,
});

/**
 * The filters that escape, or that leave escaping to the template's author.
 * With escaping on, an output whose chain has one of them after any DECODING
 * filter prints exactly what its filters return, and every other output's
 * result is escaped.
 *
 * A safe value is HTML that is already escaped, or trusted, so it prints as it
 * is. These filters receive it as it is and never escape it again. A capture
 * stores a safe value because its body was escaped as it printed, and an
 * assign whose chain has one of these filters stores one because the author
 * took charge of escaping. Storing either as plain text would escape it a
 * second time when printed.
 *
 * Any other filter receives a safe value's HTML, and its string result, or
 * each string of an array result, stays safe, so a chain such as
 * `title | strip` doesn't escape twice. To keep the input and arguments the
 * same kind of text, string arguments are escaped first. An argument holding
 * an array or hash could carry text that wasn't escaped, so then the result
 * is not safe and is escaped when printed. A DECODING filter's result is
 * never safe. With escaping off nothing is made safe.
 */
export const ESCAPING: readonly string[] = Object.freeze([
  'escape',
  'escape_once',
  'h',
  'raw',
]);

/**
 * The filters whose result is never safe, since decoding escaped text can
 * bring back the HTML that escaping took out. An escaping filter before one
 * of them doesn't take charge of escaping, as the decoding undoes it.
 */
export const DECODING: readonly string[] = Object.freeze([
  'base64_decode',
  'base64_url_safe_decode',
  'url_decode',
]);
