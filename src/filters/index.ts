import {
  compact,
  concat,
  find,
  findIndex,
  first,
  has,
  join,
  last,
  map,
  reject,
  reverse,
  sort,
  sortNatural,
  sum,
  uniq,
  where,
} from './array.ts';
import { escape, escapeOnce, raw } from './html.ts';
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
 * arguments, and with `this` undefined. Keyword arguments arrive last, as
 * one null-prototype object. Values arrive as plain JS, inside arrays and
 * hashes too: safe values as their HTML, ranges as arrays, whole floats
 * such as 2.0 as numbers, and integers past Number.MAX_SAFE_INTEGER as
 * BigInt, so arithmetic on an input that may be large must handle both.
 * Host objects arrive as they are, not copied. Its result is escaped unless
 * it comes from safe().
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- so a filter can declare the types it expects, such as (input: string) => string
export type Filter = (input: any, ...args: any[]) => unknown;

/** Filters by name. Only own properties are read. */
export type FilterTable = Partial<Record<string, Filter>>;

// Null-prototype, so no filter name from a template can reach a prototype.
function table<T>(entries: Record<string, T>): Partial<Record<string, T>> {
  return Object.freeze(Object.assign(Object.create(null) as object, entries));
}

// A built-in's required parameters, `length` less the input, are the fewest
// positional arguments a call may pass.
export const filters = /* @__PURE__ */ table<Filter>({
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
  compact,
  concat,
  default: defaultTo,
  divided_by: dividedBy,
  downcase,
  escape,
  escape_once: escapeOnce,
  find,
  find_index: findIndex,
  first,
  floor,
  h: escape,
  has,
  join,
  last,
  lstrip,
  map,
  minus,
  modulo,
  newline_to_br: newlineToBr,
  plus,
  prepend,
  raw,
  reject,
  remove: replace,
  remove_first: replaceFirst,
  remove_last: removeLast,
  replace,
  replace_first: replaceFirst,
  replace_last: replaceLast,
  reverse,
  round,
  rstrip,
  size,
  slice,
  sort,
  sort_natural: sortNatural,
  split,
  squish,
  strip,
  strip_html: stripHtml,
  strip_newlines: stripNewlines,
  sum,
  times,
  truncate,
  truncatewords,
  uniq,
  upcase,
  url_decode: urlDecode,
  url_encode: urlEncode,
  where,
});

/**
 * The most positional arguments a filter with optional parameters takes.
 * Every other filter takes exactly its required ones.
 */
export const MAX_ARGS = /* @__PURE__ */ table<number>({
  compact: 1,
  default: 2,
  find: 2,
  find_index: 2,
  has: 2,
  join: 1,
  reject: 2,
  replace: 2,
  replace_first: 2,
  round: 1,
  slice: 2,
  sort: 1,
  sort_natural: 1,
  sum: 1,
  truncate: 2,
  truncatewords: 2,
  uniq: 1,
  where: 2,
});

/**
 * The filters that escape, or that leave escaping to the template's author.
 * With escaping on, an output whose chain has one of them after its last
 * DECODING or custom filter prints exactly what its filters return, and
 * every other output's result is escaped. This is a trap: the author who
 * writes escape owns the rest of the chain, so `{{ x | escape | append: y }}`
 * and `{{ x | escape | default: y }}` print y unescaped.
 *
 * A safe value is HTML that is already escaped, or trusted, so it prints as
 * it is. These filters receive it as it is and never escape it again. A
 * capture stores a safe value because its body was escaped as it printed,
 * and an assign whose chain takes charge this way stores one because the
 * author took charge of escaping. Storing either as plain text would escape
 * it a second time when printed.
 *
 * Any other built-in filter takes its input and arguments as one kind of
 * text. With a safe value among them, all go in as HTML, strings escaped,
 * and the string result, or each string of an array result, stays safe: so
 * `title | strip` doesn't escape twice, and `"&" | append: html` escapes
 * only the `&`. With none, all go in as plain text and the result is not
 * safe, so `2.0 | remove_first: nil | append: "&"` hands later filters `&`,
 * not `&amp;`. An array, hash or host object could carry text that wasn't
 * escaped, so with one among them all go in as plain text too, a safe value
 * as its HTML, and the result is escaped when printed. After an escaping
 * filter takes charge, the filters that follow take all as plain text, as
 * the author now owns escaping. A DECODING filter's result is never safe.
 * With escaping off nothing is made safe.
 *
 * A custom filter gets safe values as their HTML and engine values as plain
 * JS. Its result is never kept safe: the engine can't know what it did with
 * the HTML, so only safe() can vouch for it.
 *
 * join takes an array's items as its input, so with a safe item among them,
 * such as the parts a safe value splits into, each string item is escaped
 * and the result stays safe. No other filter takes an array's items this
 * way, since printing the array in inspect form would add quotes that
 * aren't escaped.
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
