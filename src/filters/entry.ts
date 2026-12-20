import * as array from './array.ts';
import { decoder, table, type Filter } from './index.ts';
import { keepingSafe } from './keep-safe.ts';
import * as number from './number.ts';
import * as string from './string.ts';

const append: Filter = /* @__PURE__ */ keepingSafe(string.append);
const base64Decode: Filter = /* @__PURE__ */ decoder(string.base64Decode);
const base64Encode: Filter = /* @__PURE__ */ keepingSafe(string.base64Encode);
const base64UrlSafeDecode: Filter = /* @__PURE__ */ decoder(
  string.base64UrlSafeDecode
);
const base64UrlSafeEncode: Filter = /* @__PURE__ */ keepingSafe(
  string.base64UrlSafeEncode
);
const capitalize: Filter = /* @__PURE__ */ keepingSafe(string.capitalize);
/**
 * The `default` filter, which JavaScript can't export under that name. Pass
 * it as `{ default: defaultTo }`; in a group it keeps the name `default`.
 */
const defaultTo: Filter = /* @__PURE__ */ keepingSafe(string.defaultTo, 2);
const downcase: Filter = /* @__PURE__ */ keepingSafe(string.downcase);
const lstrip: Filter = /* @__PURE__ */ keepingSafe(string.lstrip);
const newlineToBr: Filter = /* @__PURE__ */ keepingSafe(string.newlineToBr);
const prepend: Filter = /* @__PURE__ */ keepingSafe(string.prepend);
const remove: Filter = /* @__PURE__ */ keepingSafe(string.remove);
const removeFirst: Filter = /* @__PURE__ */ keepingSafe(string.removeFirst);
const removeLast: Filter = /* @__PURE__ */ keepingSafe(string.removeLast);
const replace: Filter = /* @__PURE__ */ keepingSafe(string.replace, 2);
const replaceFirst: Filter = /* @__PURE__ */ keepingSafe(
  string.replaceFirst,
  2
);
const replaceLast: Filter = /* @__PURE__ */ keepingSafe(string.replaceLast);
const rstrip: Filter = /* @__PURE__ */ keepingSafe(string.rstrip);
const slice: Filter = /* @__PURE__ */ keepingSafe(string.slice, 2);
const split: Filter = /* @__PURE__ */ keepingSafe(string.split);
const squish: Filter = /* @__PURE__ */ keepingSafe(string.squish);
const strip: Filter = /* @__PURE__ */ keepingSafe(string.strip);
const stripHtml: Filter = /* @__PURE__ */ keepingSafe(string.stripHtml);
const stripNewlines: Filter = /* @__PURE__ */ keepingSafe(string.stripNewlines);
const truncate: Filter = /* @__PURE__ */ keepingSafe(string.truncate, 2);
const truncatewords: Filter = /* @__PURE__ */ keepingSafe(
  string.truncatewords,
  2
);
const upcase: Filter = /* @__PURE__ */ keepingSafe(string.upcase);
const urlDecode: Filter = /* @__PURE__ */ decoder(string.urlDecode);
const urlEncode: Filter = /* @__PURE__ */ keepingSafe(string.urlEncode);
const compact: Filter = /* @__PURE__ */ keepingSafe(array.compact, 1);
const concat: Filter = /* @__PURE__ */ keepingSafe(array.concat);
const find: Filter = /* @__PURE__ */ keepingSafe(array.find, 2);
const findIndex: Filter = /* @__PURE__ */ keepingSafe(array.findIndex, 2);
const first: Filter = /* @__PURE__ */ keepingSafe(array.first);
const has: Filter = /* @__PURE__ */ keepingSafe(array.has, 2);
const join: Filter = /* @__PURE__ */ keepingSafe(array.join, 1);
const last: Filter = /* @__PURE__ */ keepingSafe(array.last);
const map: Filter = /* @__PURE__ */ keepingSafe(array.map);
const reject: Filter = /* @__PURE__ */ keepingSafe(array.reject, 2);
const reverse: Filter = /* @__PURE__ */ keepingSafe(array.reverse);
const size: Filter = /* @__PURE__ */ keepingSafe(string.size);
const sort: Filter = /* @__PURE__ */ keepingSafe(array.sort, 1);
const sortNatural: Filter = /* @__PURE__ */ keepingSafe(array.sortNatural, 1);
const sum: Filter = /* @__PURE__ */ keepingSafe(array.sum, 1);
const uniq: Filter = /* @__PURE__ */ keepingSafe(array.uniq, 1);
const where: Filter = /* @__PURE__ */ keepingSafe(array.where, 2);
const abs: Filter = /* @__PURE__ */ keepingSafe(number.abs);
const atLeast: Filter = /* @__PURE__ */ keepingSafe(number.atLeast);
const atMost: Filter = /* @__PURE__ */ keepingSafe(number.atMost);
const ceil: Filter = /* @__PURE__ */ keepingSafe(number.ceil);
const dividedBy: Filter = /* @__PURE__ */ keepingSafe(number.dividedBy);
const floor: Filter = /* @__PURE__ */ keepingSafe(number.floor);
const minus: Filter = /* @__PURE__ */ keepingSafe(number.minus);
const modulo: Filter = /* @__PURE__ */ keepingSafe(number.modulo);
const plus: Filter = /* @__PURE__ */ keepingSafe(number.plus);
const round: Filter = /* @__PURE__ */ keepingSafe(number.round, 1);
const times: Filter = /* @__PURE__ */ keepingSafe(number.times);

/** Filters by name: see table(). */
function group<T extends Record<string, Filter>>(filters: T): Readonly<T> {
  return table(filters) as Readonly<T>;
}

/** The string filters, default among them. */
export const strings = /* @__PURE__ */ group({
  append,
  base64_decode: base64Decode,
  base64_encode: base64Encode,
  base64_url_safe_decode: base64UrlSafeDecode,
  base64_url_safe_encode: base64UrlSafeEncode,
  capitalize,
  default: defaultTo,
  downcase,
  lstrip,
  newline_to_br: newlineToBr,
  prepend,
  remove,
  remove_first: removeFirst,
  remove_last: removeLast,
  replace,
  replace_first: replaceFirst,
  replace_last: replaceLast,
  rstrip,
  slice,
  split,
  squish,
  strip,
  strip_html: stripHtml,
  strip_newlines: stripNewlines,
  truncate,
  truncatewords,
  upcase,
  url_decode: urlDecode,
  url_encode: urlEncode,
});

/** The array filters, size, first and last among them. */
export const arrays = /* @__PURE__ */ group({
  compact,
  concat,
  find,
  find_index: findIndex,
  first,
  has,
  join,
  last,
  map,
  reject,
  reverse,
  size,
  sort,
  sort_natural: sortNatural,
  sum,
  uniq,
  where,
});

/** The math filters. */
export const math = /* @__PURE__ */ group({
  abs,
  at_least: atLeast,
  at_most: atMost,
  ceil,
  divided_by: dividedBy,
  floor,
  minus,
  modulo,
  plus,
  round,
  times,
});

/**
 * Every filter but escape, escape_once, h and raw, which are always built in.
 * `{ filters: all }` gives what the default import has built in.
 */
export const all = /* @__PURE__ */ table(strings, arrays, math) as Readonly<
  typeof strings & typeof arrays & typeof math
>;

export {
  abs,
  append,
  atLeast as at_least,
  atMost as at_most,
  base64Decode as base64_decode,
  base64Encode as base64_encode,
  base64UrlSafeDecode as base64_url_safe_decode,
  base64UrlSafeEncode as base64_url_safe_encode,
  capitalize,
  ceil,
  compact,
  concat,
  defaultTo,
  dividedBy as divided_by,
  downcase,
  find,
  findIndex as find_index,
  first,
  floor,
  has,
  join,
  last,
  lstrip,
  map,
  minus,
  modulo,
  newlineToBr as newline_to_br,
  plus,
  prepend,
  reject,
  remove,
  removeFirst as remove_first,
  removeLast as remove_last,
  replace,
  replaceFirst as replace_first,
  replaceLast as replace_last,
  reverse,
  round,
  rstrip,
  size,
  slice,
  sort,
  sortNatural as sort_natural,
  split,
  squish,
  strip,
  stripHtml as strip_html,
  stripNewlines as strip_newlines,
  sum,
  times,
  truncate,
  truncatewords,
  uniq,
  upcase,
  urlDecode as url_decode,
  urlEncode as url_encode,
  where,
};
