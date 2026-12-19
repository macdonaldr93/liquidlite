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
import { keepingSafe } from './keep-safe.ts';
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
  remove,
  removeFirst,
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

/** Each built-in filter's most positional arguments, by function. */
const builtins = new WeakMap<Filter, number>();
const decoders = new WeakSet<Filter>();

/**
 * Marks `fn` as a built-in filter, which takes from `fn.length - 1` to
 * `arity` positional arguments. A marked filter keeps built-in semantics under
 * any name it is given, so the mark is by function, not by name.
 */
export function builtin<F extends Filter>(fn: F, arity = fn.length - 1): F {
  builtins.set(fn, arity);
  return fn;
}

/**
 * Marks `fn` as a built-in whose result is never safe, since decoding escaped
 * text can bring back the HTML that escaping took out. An escaping filter
 * before one doesn't take charge of escaping, as the decoding undoes it.
 * Marked by function, so a decoder renamed in the filters option still
 * decodes.
 */
function decoder<F extends Filter>(fn: F): F {
  decoders.add(fn);
  return builtin(fn);
}

/** The most positional arguments `fn` takes, or undefined for a custom one. */
export function builtinArity(fn: Filter): number | undefined {
  return builtins.get(fn);
}

/** Whether `fn` is a decoder: see decoder(). */
export function isDecoder(fn: Filter): boolean {
  return decoders.has(fn);
}

export const filters = /* @__PURE__ */ table<Filter>({
  abs: keepingSafe(abs),
  append: keepingSafe(append),
  at_least: keepingSafe(atLeast),
  at_most: keepingSafe(atMost),
  base64_decode: decoder(base64Decode),
  base64_encode: keepingSafe(base64Encode),
  base64_url_safe_decode: decoder(base64UrlSafeDecode),
  base64_url_safe_encode: keepingSafe(base64UrlSafeEncode),
  capitalize: keepingSafe(capitalize),
  ceil: keepingSafe(ceil),
  compact: keepingSafe(compact, 1),
  concat: keepingSafe(concat),
  default: keepingSafe(defaultTo, 2),
  divided_by: keepingSafe(dividedBy),
  downcase: keepingSafe(downcase),
  escape: builtin(escape),
  escape_once: builtin(escapeOnce),
  find: keepingSafe(find, 2),
  find_index: keepingSafe(findIndex, 2),
  first: keepingSafe(first),
  floor: keepingSafe(floor),
  h: builtin(escape),
  has: keepingSafe(has, 2),
  join: keepingSafe(join, 1),
  last: keepingSafe(last),
  lstrip: keepingSafe(lstrip),
  map: keepingSafe(map),
  minus: keepingSafe(minus),
  modulo: keepingSafe(modulo),
  newline_to_br: keepingSafe(newlineToBr),
  plus: keepingSafe(plus),
  prepend: keepingSafe(prepend),
  raw: builtin(raw),
  reject: keepingSafe(reject, 2),
  remove: keepingSafe(remove),
  remove_first: keepingSafe(removeFirst),
  remove_last: keepingSafe(removeLast),
  replace: keepingSafe(replace, 2),
  replace_first: keepingSafe(replaceFirst, 2),
  replace_last: keepingSafe(replaceLast),
  reverse: keepingSafe(reverse),
  round: keepingSafe(round, 1),
  rstrip: keepingSafe(rstrip),
  size: keepingSafe(size),
  slice: keepingSafe(slice, 2),
  sort: keepingSafe(sort, 1),
  sort_natural: keepingSafe(sortNatural, 1),
  split: keepingSafe(split),
  squish: keepingSafe(squish),
  strip: keepingSafe(strip),
  strip_html: keepingSafe(stripHtml),
  strip_newlines: keepingSafe(stripNewlines),
  sum: keepingSafe(sum, 1),
  times: keepingSafe(times),
  truncate: keepingSafe(truncate, 2),
  truncatewords: keepingSafe(truncatewords, 2),
  uniq: keepingSafe(uniq, 1),
  upcase: keepingSafe(upcase),
  url_decode: decoder(urlDecode),
  url_encode: keepingSafe(urlEncode),
  where: keepingSafe(where, 2),
});

/**
 * The filters that escape, or that leave escaping to the template's author.
 * With escaping on, an output whose chain has one of them after its last
 * decoding or custom filter prints exactly what its filters return, and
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
 * the author now owns escaping. A decoder's result is never safe.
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
