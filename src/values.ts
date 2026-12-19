// Value semantics for rendering: lookups, truthiness, comparisons and the
// text a value prints as. Template-supplied names are checked with
// Object.hasOwn, so no lookup reaches a prototype.
import {
  describeSource,
  LiquidError,
  LiquidLimitError,
  LiquidRenderError,
} from './errors.ts';
import { plain } from './escape.ts';
import type { Command, CompareOp, Expr, Key } from './expression.ts';
import { limits, type Limits } from './limits.ts';
import { hasMoreDigits, numberText, WholeFloat } from './numbers.ts';

/** An integer range, such as `(1..3)`. A reversed range holds nothing. */
export class Range {
  readonly from: number | bigint;
  readonly to: number | bigint;

  constructor(from: number | bigint, to: number | bigint) {
    // Bounds share a type so they can be subtracted.
    const big = typeof from === 'bigint' || typeof to === 'bigint';
    this.from = big ? BigInt(from) : from;
    this.to = big ? BigInt(to) : to;
  }

  /** How many integers it holds; imprecise past 2^53. */
  get length(): number {
    const { from, to } = this;
    const length =
      typeof from === 'bigint'
        ? Number((to as bigint) - from) + 1
        : (to as number) - from + 1;
    return Math.max(length, 0);
  }

  /** The integer `index` places after the first. */
  at(index: number): number | bigint {
    const { from } = this;
    return typeof from === 'bigint' ? from + BigInt(index) : from + index;
  }

  toString(): string {
    return `${this.from}..${this.to}`;
  }
}

/**
 * Shared module state: the renderer sets it before each tag or output, so
 * errors raised here point at it.
 */
export const position = { line: 1, column: 1 };

/**
 * A LiquidRenderError at `position` with `cause` attached, or `cause` itself
 * when it is already a LiquidError.
 */
export function renderError(message: string, cause?: unknown): LiquidError {
  try {
    // instanceof can itself throw, through a Proxy's getPrototypeOf trap.
    if (cause instanceof LiquidError) return cause;
  } catch {
    // Unknown, so it gets wrapped.
  }
  return new LiquidRenderError(message, position.line, position.column, {
    cause,
  });
}

/** A LiquidLimitError for `limit` at `position`. */
export const limitError = (limit: keyof Limits): LiquidLimitError =>
  new LiquidLimitError(limit, limits[limit], position.line, position.column);

/**
 * Whether `text` is too long to rewrite. Escaping can grow text several times
 * over, and growing a long enough string aborts the engine rather than
 * throwing.
 */
export const isTooLong = (text: string): boolean => text.length > limits.length;

/** Whether `value` has more digits than the length limit allows. */
export const hasTooManyDigits = (value: bigint): boolean =>
  hasMoreDigits(value, limits.length);

/** A plain or null-prototype object. */
function isObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === null || proto === Object.prototype;
}

/** A Liquid hash: a plain or null-prototype object, or a Map. */
const isHash = (value: unknown): value is object =>
  value instanceof Map || isObject(value);

const entries = (hash: object): [unknown, unknown][] =>
  hash instanceof Map ? [...hash] : Object.entries(hash);

const has = (hash: object, key: unknown): boolean =>
  hash instanceof Map
    ? hash.has(key)
    : typeof key === 'string' && Object.hasOwn(hash, key);

const get = (hash: object, key: unknown): unknown =>
  hash instanceof Map
    ? hash.get(key)
    : (hash as Record<string, unknown>)[key as string];

/** Functions are only called by an explicit lookup; elsewhere they are nil. */
const isNil = (value: unknown): boolean =>
  value == null || typeof value === 'function';

/** A class instance becomes its toLiquid(), falling back to toJSON(). */
function convert(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) {
    return typeof value === 'function' ? undefined : value;
  }
  return Array.isArray(value) || isHash(value) ? value : instance(value);
}

function instance(value: object): unknown {
  const { toLiquid, toJSON } = value as Record<string, unknown>;
  return typeof toLiquid === 'function'
    ? (toLiquid.call(value) as unknown)
    : typeof toJSON === 'function'
      ? (toJSON.call(value) as unknown)
      : value;
}

function resolve(value: unknown, owner: unknown): unknown {
  return convert(
    typeof value === 'function'
      ? (value as (this: unknown) => unknown).call(owner)
      : value
  );
}

/** Whether a surrogate pair, one code point, starts at `index`. */
function isPair(text: string, index: number): boolean {
  const code = text.charCodeAt(index);
  return (
    code >= 0xd800 &&
    code < 0xdc00 &&
    (text.charCodeAt(index + 1) & 0xfc00) === 0xdc00
  );
}

/**
 * Liquid counts code points. Counted in place, since spreading a long string
 * into an array can exhaust the heap.
 */
function codePoints(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i++, count++) {
    if (isPair(text, i)) i++;
  }
  return count;
}

function find(object: unknown, key: unknown, command: boolean): unknown {
  if (isObject(object)) {
    if (typeof key === 'string' && Object.hasOwn(object, key)) {
      return resolve(object[key], object);
    }
  } else if (Array.isArray(object)) {
    if (Number.isInteger(key)) return resolve(object.at(key as number), object);
  } else if (object instanceof Map && object.has(key)) {
    return resolve(object.get(key), object);
  }
  const first = key === 'first';
  if (!command || (!first && key !== 'last' && key !== 'size')) {
    return undefined;
  }
  // A safe value's first, last and size are its text's.
  object = plain(object);
  if (typeof object === 'string') {
    if (key === 'size') return codePoints(object);
    return first
      ? object.slice(0, isPair(object, 0) ? 2 : 1)
      : object.slice(isPair(object, object.length - 2) ? -2 : -1);
  }
  if (Array.isArray(object)) {
    return key === 'size'
      ? object.length
      : resolve(object.at(first ? 0 : -1), object);
  }
  if (object instanceof Range) {
    return key === 'size' ? object.length : first ? object.from : object.to;
  }
  if (isHash(object)) {
    if (key === 'size') {
      return object instanceof Map ? object.size : Object.keys(object).length;
    }
    return first ? entries(object)[0] : undefined;
  }
  // An integer's size is its byte count, at least 8.
  if (key === 'size') {
    if (Number.isSafeInteger(object)) return 8;
    if (typeof object === 'bigint') {
      const hex = (object < 0 ? -object : object).toString(16);
      return Math.max(8, Math.ceil(hex.length / 2));
    }
  }
  return undefined;
}

/**
 * Looks up `key` in `object`, giving undefined (nil) when nothing is there.
 * - Objects match own keys only; Maps match any key.
 * - Arrays take integer indexes, with negatives counting from the end.
 * - `command` marks a dotted size, first or last, which applies when no key
 *   has the name.
 * - A function found is called with its owner as `this`, and a class
 *   instance becomes its toLiquid(), falling back to toJSON().
 * - Anything these throw becomes a LiquidRenderError.
 */
export function lookup(
  object: unknown,
  key: unknown,
  command = false
): unknown {
  try {
    return find(object, key, command);
  } catch (cause) {
    throw renderError('Looking up a variable threw an error', cause);
  }
}

/**
 * Looks up a variable: `root` in `scope`, then each key in turn, as lookup()
 * does. `evaluate` gives the value of a computed key, given `context`.
 */
export function lookupPath<C>(
  scope: object,
  root: unknown,
  keys: Key[],
  evaluate: (expr: Expr, context: C) => unknown,
  context: C
): unknown {
  let value: unknown = scope;
  // Lookups dominate render time, so string keys skip lookup(). `plain`
  // marks a value already found to be a plain object, with no template or
  // data code run since.
  let plain = false;
  for (let i = -1; i < keys.length; i++) {
    const key = i < 0 ? root : keys[i];
    if (typeof key !== 'string') {
      value =
        i < 0 || typeof key === 'number'
          ? lookup(value, key)
          : 'command' in (key as object)
            ? lookup(value, (key as Command).command, true)
            : lookup(value, evaluate(key as Expr, context));
      plain = false;
      continue;
    }
    try {
      if (!plain && !isObject(value)) {
        value =
          !Array.isArray(value) && value instanceof Map && value.has(key)
            ? resolve(value.get(key), value)
            : undefined;
        continue;
      }
      const object = value as Record<string, unknown>;
      plain = false;
      if (!Object.hasOwn(object, key)) {
        value = undefined;
        continue;
      }
      const found = object[key];
      if (typeof found === 'function') {
        value = resolve(found, object);
      } else if (!Array.isArray(found) && isObject(found)) {
        value = found;
        plain = true;
      } else {
        value =
          Array.isArray(found) ||
          found instanceof Map ||
          typeof found !== 'object' ||
          found === null
            ? found
            : instance(found);
      }
    } catch (cause) {
      throw renderError('Looking up a variable threw an error', cause);
    }
  }
  return value;
}

/** What a for loop visits, in the order it visits them. */
export interface Items {
  readonly length: number;
  at(index: number): unknown;
}

/**
 * The items a for loop visits, from index `start` up to `end`: an array's
 * elements, a range's integers, or a hash's [key, value] pairs. A non-empty
 * string is one item whatever the indexes, and anything else has none.
 * Neither index may be negative. Only the first `most` items are copied, so
 * a huge or hostile collection costs no more than the passes it gets;
 * `length` still counts them all.
 */
export function loopItems(
  collection: unknown,
  start: number,
  end: number,
  reversed: boolean,
  most: number
): Items {
  try {
    if (typeof collection === 'string') {
      return collection === '' ? [] : [collection];
    }
    const all =
      Array.isArray(collection) || collection instanceof Range
        ? collection
        : isHash(collection)
          ? entries(collection)
          : [];
    const length = Math.max(Math.min(end, all.length) - start, 0);
    if (all instanceof Range) {
      return {
        length,
        at: (index) => all.at(start + (reversed ? length - 1 - index : index)),
      };
    }
    const copied = Math.min(length, most);
    const items: unknown[] = reversed
      ? all.slice(start + length - copied, start + length).reverse()
      : all.slice(start, start + copied);
    return { length, at: (index) => items[index] };
  } catch (cause) {
    throw renderError('Reading a collection threw an error', cause);
  }
}

/** Only nil and false are falsy. */
export const truthy = (value: unknown): boolean =>
  value != null && value !== false;

const isNumber = (value: unknown): value is number | bigint | WholeFloat =>
  typeof value === 'number' ||
  typeof value === 'bigint' ||
  value instanceof WholeFloat;

function same(left: unknown, right: unknown, depth: number): boolean {
  if (left === right || (isNil(left) && isNil(right))) return true;
  // Loose == compares a bigint with a number by value.
  if (isNumber(left) && isNumber(right)) {
    return left.valueOf() == right.valueOf();
  }
  if (left instanceof Range) {
    return (
      right instanceof Range && left.from == right.from && left.to == right.to
    );
  }
  const list = Array.isArray(left);
  if (!(list ? Array.isArray(right) : isHash(left) && isHash(right))) {
    return false;
  }
  if (depth++ >= limits.depth) throw limitError('depth');
  if (list) {
    const other = right as unknown[];
    return (
      left.length === other.length &&
      left.every((item, index) => same(item, other[index], depth))
    );
  }
  const pairs = entries(left as object);
  return (
    pairs.length === entries(right as object).length &&
    pairs.every(
      ([key, value]) =>
        has(right as object, key) &&
        same(value, get(right as object, key), depth)
    )
  );
}

const empty = (value: unknown): boolean =>
  value === '' ||
  (Array.isArray(value)
    ? value.length === 0
    : value instanceof Map
      ? value.size === 0
      : isObject(value) && Object.keys(value).length === 0);

const blank = (value: unknown): boolean =>
  isNil(value) ||
  value === false ||
  (typeof value === 'string' ? !/[^ \t\n\v\f\r]/.test(value) : empty(value));

/** Turns anything `fn` throws into a LiquidRenderError. */
const guard =
  <A extends unknown[]>(fn: (...args: A) => boolean) =>
  (...args: A): boolean => {
    try {
      return fn(...args);
    } catch (cause) {
      throw renderError('Comparing values threw an error', cause);
    }
  };

/** Arrays and hashes compare by value; strings and numbers never match. */
export const equals = guard((left: unknown, right: unknown) =>
  same(left, right, 0)
);

/** Matches '', [] and {}. */
export const isEmpty = guard(empty);

/** Matches nil, false, whitespace-only strings, [] and {}. */
export const isBlank = guard(blank);

function compareValues(op: CompareOp, left: unknown, right: unknown): boolean {
  if (op === '==') return same(left, right, 0);
  if (op === '!=') return !same(left, right, 0);
  if (op === 'contains') {
    if (!truthy(left) || !truthy(right)) return false;
    if (typeof left === 'string') return left.includes(stringify(right, false));
    if (Array.isArray(left)) return left.some((item) => same(item, right, 0));
    if (left instanceof Range) {
      if (!isNumber(right)) return false;
      const value = right.valueOf();
      return left.from <= value && value <= left.to;
    }
    return isHash(left) && has(left, right);
  }
  const ordered = (value: unknown) =>
    isNumber(value) || typeof value === 'string';
  if (!ordered(left) || !ordered(right)) return false;
  if (isNumber(left) !== isNumber(right)) {
    // Types only: the values are variable data.
    const type = (value: unknown) =>
      typeof value === 'string'
        ? 'String'
        : Number.isSafeInteger(value) || typeof value === 'bigint'
          ? 'Integer'
          : 'Float';
    throw renderError(`Comparison of ${type(left)} with ${type(right)} failed`);
  }
  const a = left as number;
  const b = right as number;
  return op === '<'
    ? a < b
    : op === '>'
      ? a > b
      : op === '<='
        ? a <= b
        : a >= b;
}

/**
 * Evaluates a condition's comparison.
 * - == and != compare by value, as equals() does.
 * - <, >, <= and >= give false unless both sides are numbers or strings;
 *   a number against a string throws.
 * - contains checks for a substring of a string, an element of an array or
 *   a key of a hash, and is false when either side is nil or false.
 */
export function compare(op: CompareOp, left: unknown, right: unknown): boolean {
  try {
    return compareValues(op, left, right);
  } catch (cause) {
    throw renderError(
      `Comparison with ${describeSource(op)} threw an error`,
      cause
    );
  }
}

const scalarText = (value: unknown): string =>
  typeof value === 'number' ? numberText(value) : String(value);

function inspect(value: unknown, seen: unknown[]): string {
  value = convert(value);
  if (value == null) return 'nil';
  if (typeof value === 'string') {
    // Quotes, controls and line separators get escapes, and #{, #$ and #@
    // a backslash, so the text can't read as interpolation.
    if (isTooLong(value)) throw limitError('length');
    return `"${value.replace(
      // eslint-disable-next-line no-control-regex -- they are what it escapes
      /["\\\x00-\x1f\x7f-\x9f\u2028\u2029]|#(?=[{$@])/g,
      (c) => {
        const named = '"\\#\x07\b\t\n\v\f\r\x1b'.indexOf(c);
        return named < 0
          ? `\\u${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`
          : `\\${'"\\#abtnvfre'[named]}`;
      }
    )}"`;
  }
  const list = Array.isArray(value);
  if (!list && !isHash(value)) return scalarText(value);
  if (seen.includes(value)) return list ? '[...]' : '{...}';
  if (seen.push(value) > limits.depth) throw limitError('depth');
  const text = list
    ? `[${(value as unknown[]).map((item) => inspect(item, seen)).join(', ')}]`
    : `{${entries(value)
        .map(([key, item]) => `${inspect(key, seen)}=>${inspect(item, seen)}`)
        .join(', ')}}`;
  seen.pop();
  return text;
}

/**
 * `flat` spreads arrays into the text; otherwise arrays print in inspect
 * form. `seen` holds the arrays being spread.
 */
/** Rewrites the text of one item that isn't an array, given the item. */
type Each = (item: unknown, text: string) => string;

function stringify(
  value: unknown,
  flat: boolean,
  seen?: unknown[],
  each?: Each
): string {
  const item = value;
  let text: string;
  if (typeof value === 'string') {
    text = value;
  } else {
    value = convert(value);
    if (value == null) {
      text = '';
    } else if (!Array.isArray(value) && !isHash(value)) {
      text = scalarText(value);
    } else if (!flat || !Array.isArray(value)) {
      text = inspect(value, []);
    } else {
      // Shopify overflows the stack here; failing cleanly is deliberate.
      seen ??= [];
      if (seen.includes(value)) {
        throw renderError("Array contains itself and can't be printed");
      }
      if (seen.push(value) > limits.depth) throw limitError('depth');
      text = '';
      for (const element of value) {
        text += stringify(element, true, seen, each);
        // Checked as it grows, so joining fails cleanly before it passes
        // the longest string the engine can hold.
        if (isTooLong(text)) throw limitError('length');
      }
      seen.pop();
      return text;
    }
  }
  return each ? each(item, text) : text;
}

function print(value: unknown, flat: boolean, each?: Each): string {
  if (typeof value === 'string' && !each) return value;
  try {
    return stringify(value, flat, undefined, each);
  } catch (cause) {
    throw renderError('Printing a value threw an error', cause);
  }
}

/**
 * The text of a value inside other text, as `contains` and filters see it:
 * nil is '', and arrays and hashes print in inspect form, such as
 * `[1, "a"]` and `{"k"=>nil}`.
 */
export const toText = (value: unknown): string => print(value, false);

/**
 * The text `{{ }}` prints for a value: as toText(), except that arrays are
 * flattened and joined with nothing. `each` rewrites the text of the value,
 * or of each item a flattened array holds.
 */
export const toOutput = (value: unknown, each?: Each): string =>
  print(value, true, each);
