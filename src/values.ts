import {
  describeSource,
  isLiquidError,
  LiquidLimitError,
  LiquidRenderError,
} from './errors.ts';
import { isSafe, plain } from './escape.ts';
import type { Command, CompareOp, Expr, Key } from './expression.ts';
import { limits, meter } from './limits.ts';
import {
  bigText,
  bitLength,
  hasMoreDigits,
  numberText,
  WholeFloat,
} from './numbers.ts';

/** An integer range, such as `(1..3)`. A reversed range holds nothing. */
export class Range {
  declare readonly from: number | bigint;
  declare readonly to: number | bigint;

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
    return `${scalarText(this.from)}..${scalarText(this.to)}`;
  }
}

/**
 * Shared module state: the renderer sets it before each tag or output, so
 * errors raised here point at it.
 */
export const position = { line: 1, column: 1 };

/**
 * Items made so far this render: the parts split makes and the elements of
 * each new array an array filter returns. They count against the length
 * limit, as each costs memory however short it is, and an assign can keep
 * every one. Items only read aren't counted.
 */
export const itemUsage = { items: 0 };

/** Adds `count` items, giving whether they pass the length limit. */
export const addItems = (count: number): boolean =>
  (itemUsage.items += count) > limits.length;

/** Adds `cost` to the work spent, giving whether it passes the work limit. */
export const addWork = (cost: number): boolean =>
  (meter.workSpent += cost) > meter.workCeiling;

/** What reading text costs, or nothing for another value. */
export const textCost = (value: unknown): number =>
  typeof value === 'string' ? value.length : 0;

/**
 * Whether `text` is too long to rewrite. Escaping can grow text several times
 * over, and growing a long enough string aborts the engine rather than
 * throwing.
 */
export const isTooLong = (text: string): boolean => text.length > limits.length;

/** Whether `value` has more digits than the length limit allows. */
export const hasTooManyDigits = (value: bigint): boolean =>
  hasMoreDigits(value, limits.length);

/**
 * An object made by a literal or Object.create(null). Anything else could
 * hand over keys from its prototype.
 */
export function isPlainObject(
  value: unknown
): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === null || proto === Object.prototype;
}

/** A Liquid hash: a plain or null-prototype object, or a Map. */
const isHash = (value: unknown): value is object =>
  value instanceof Map || isPlainObject(value);

/**
 * A hash's keys. Listing keys takes time in their number, so it costs that
 * much: measured, an object's take about twelve item reads each, as a wide
 * object's keys are sorted into insertion order, and a Map's about one.
 */
function hashKeys(hash: object): unknown[] {
  const keys = hash instanceof Map ? [...hash.keys()] : Object.keys(hash);
  meter.workSpent += hash instanceof Map ? keys.length : keys.length * 12;
  return keys;
}

const hashSize = (hash: object): number =>
  hash instanceof Map ? hash.size : hashKeys(hash).length;

/** Pairs from keys, as Object.entries takes about three times as long. */
const entries = (hash: object): [unknown, unknown][] =>
  hashKeys(hash).map((key) => [key, get(hash, key)]);

/** A hash's first [key, value] pair. A Map's is found without the rest. */
function firstEntry(hash: object): [unknown, unknown] | undefined {
  if (hash instanceof Map) return hash.entries().next().value;
  const [key] = hashKeys(hash);
  return key === undefined ? undefined : [key, get(hash, key)];
}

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
export function isPair(text: string, index: number): boolean {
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
export function codePoints(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i++, count++) {
    if (isPair(text, i)) i++;
  }
  return count;
}

const MISSING = Symbol();

/**
 * What `key` holds in `object` itself, or MISSING. Object keys are checked
 * with Object.hasOwn, so no template-supplied name reaches a prototype.
 */
function ownEntry(object: unknown, key: unknown): unknown {
  if (isPlainObject(object)) {
    return typeof key === 'string' && Object.hasOwn(object, key)
      ? resolve(object[key], object)
      : MISSING;
  }
  if (Array.isArray(object)) {
    return Number.isInteger(key)
      ? resolve(object.at(key as number), object)
      : MISSING;
  }
  return object instanceof Map && object.has(key)
    ? resolve(object.get(key), object)
    : MISSING;
}

type CommandName = Command['command'];

function find(object: unknown, key: unknown, command: boolean): unknown {
  const found = ownEntry(object, key);
  if (found !== MISSING) return found;
  return command && (key === 'first' || key === 'last' || key === 'size')
    ? applyCommand(object, key)
    : undefined;
}

/** A safe value's first, last and size are its text's. */
export function applyCommand(object: unknown, key: CommandName): unknown {
  const value = plain(object);
  if (typeof value === 'string') return textCommand(value, key);
  if (Array.isArray(value)) return listCommand(value, key);
  if (value instanceof Range) {
    return key === 'size'
      ? value.length
      : key === 'first'
        ? value.from
        : value.to;
  }
  if (isHash(value)) {
    if (key === 'size') return hashSize(value);
    return key === 'first' ? firstEntry(value) : undefined;
  }
  return key === 'size' ? numberSize(value) : undefined;
}

function textCommand(text: string, key: CommandName): string | number {
  if (key === 'size') return codePoints(text);
  return key === 'first'
    ? text.slice(0, isPair(text, 0) ? 2 : 1)
    : text.slice(isPair(text, text.length - 2) ? -2 : -1);
}

function listCommand(list: unknown[], key: CommandName): unknown {
  return key === 'size'
    ? list.length
    : resolve(list.at(key === 'first' ? 0 : -1), list);
}

/** An integer's size is its byte count, at least 8. */
function numberSize(value: unknown): number | undefined {
  if (Number.isSafeInteger(value)) return 8;
  if (typeof value !== 'bigint') return undefined;
  return Math.max(8, Math.ceil(bitLength(value) / 8));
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
    throw isLiquidError(cause)
      ? cause
      : new LiquidRenderError(
          'Looking up a variable threw an error',
          position,
          { cause }
        );
  }
}

/**
 * Looks up a variable: `root` in `scope`, then each key in turn, as lookup()
 * does. `evaluate` gives the value of a computed key, given `context`.
 * `plainScope` says the caller has found `scope` to be a plain object, or
 * the loop slots, whose own key `root` is then read whatever its type.
 */
export function lookupPath<C>(
  scope: object,
  root: unknown,
  keys: Key[],
  evaluate: (expr: Expr, context: C) => unknown,
  context: C,
  plainScope: boolean
): unknown {
  let value: unknown = scope;
  // Lookups dominate render time, so string keys skip lookup(). `plain`
  // marks a value already found to be a plain object, with no template or
  // data code run since.
  let plain = plainScope;
  for (let i = -1; i < keys.length; i++) {
    const key = i < 0 ? root : keys[i];
    if (typeof key !== 'string' && !(i < 0 && plainScope)) {
      value = lookupKey(value, key, i < 0, evaluate, context);
      plain = false;
      continue;
    }
    // A name, or the index of a loop slot, read as a name is.
    const name = key as string;
    try {
      if (!plain && !isPlainObject(value)) {
        value = mapEntry(value, name);
        continue;
      }
      const object = value as Record<string, unknown>;
      const found = Object.hasOwn(object, name) ? object[name] : undefined;
      plain = !Array.isArray(found) && isPlainObject(found);
      value = plain ? found : classifyFound(found, object);
    } catch (cause) {
      throw isLiquidError(cause)
        ? cause
        : new LiquidRenderError(
            'Looking up a variable threw an error',
            position,
            { cause }
          );
    }
  }
  return value;
}

/** Looks up a key that isn't a name: a computed root, an index, a command or a computed key. */
function lookupKey<C>(
  value: unknown,
  key: unknown,
  isRoot: boolean,
  evaluate: (expr: Expr, context: C) => unknown,
  context: C
): unknown {
  if (isRoot || typeof key === 'number') return lookup(value, key);
  return 'command' in (key as object)
    ? lookup(value, (key as Command).command, true)
    : lookup(value, evaluate(key as Expr, context));
}

const mapEntry = (value: unknown, key: string): unknown =>
  !Array.isArray(value) && value instanceof Map && value.has(key)
    ? resolve(value.get(key), value)
    : undefined;

/** As resolve(), for a value found that isn't a plain object. */
function classifyFound(found: unknown, owner: object): unknown {
  if (typeof found === 'function') return resolve(found, owner);
  return Array.isArray(found) ||
    found instanceof Map ||
    typeof found !== 'object' ||
    found === null
    ? found
    : instance(found);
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
    const all = collectionOf(collection);
    const span = Math.min(end, all.length) - start;
    // Infinity less an Infinity offset is NaN, which holds nothing.
    const length = span > 0 ? span : 0;
    if (all instanceof Range) return rangeItems(all, start, length, reversed);
    const copied = Math.min(length, most);
    const items = reversed
      ? all.slice(start + length - copied, start + length).reverse()
      : all.slice(start, start + copied);
    return { length, at: (index) => items[index] };
  } catch (cause) {
    throw isLiquidError(cause)
      ? cause
      : new LiquidRenderError('Reading a collection threw an error', position, {
          cause,
        });
  }
}

/** Items a loop can copy a stretch of. */
interface Sliceable {
  readonly length: number;
  slice(from: number, to: number): unknown[];
}

/** A hash's items are its [key, value] pairs. */
const collectionOf = (collection: unknown): Sliceable | Range =>
  Array.isArray(collection) || collection instanceof Range
    ? collection
    : isHash(collection)
      ? hashPairs(collection)
      : [];

/**
 * A hash's pairs, made only for the stretch a loop copies, since a wide
 * hash's pairs can take far more memory than its keys.
 */
function hashPairs(hash: object): Sliceable {
  const keys = hashKeys(hash);
  return {
    length: keys.length,
    slice(from, to) {
      meter.workSpent += to - from;
      return keys.slice(from, to).map((key) => [key, get(hash, key)]);
    },
  };
}

function rangeItems(
  range: Range,
  start: number,
  length: number,
  reversed: boolean
): Items {
  return {
    length,
    at: (index) => range.at(start + (reversed ? length - 1 - index : index)),
  };
}

/**
 * The items an array filter works on: an array's elements with nested arrays
 * spread in place, a range's integers, nothing for nil, or else the value
 * itself, a hash included. No one call reads more items than the length
 * limit, so data that shares nested arrays can't spread without bound.
 */
export function itemsOf(input: unknown): unknown[] {
  if (input == null) return [];
  if (input instanceof Range) {
    if (input.length > limits.length) {
      throw new LiquidLimitError('length', limits.length, position);
    }
    return Array.from({ length: input.length }, (_, index) => input.at(index));
  }
  if (!Array.isArray(input)) return [input];
  const items: unknown[] = [];
  spreadItems(input, items, newWalk());
  return items;
}

/** The arrays and hashes a walk is inside, and how many items it has read. */
interface Walk {
  seen: unknown[];
  read: number;
}

export const newWalk = (): Walk => ({ seen: [], read: 0 });

/**
 * Whether reading `count` more items takes `walk` past the length limit.
 * Holes count, so a sparse array can't make a walk loop for billions of
 * steps.
 */
function readsTooMany(walk: Walk, count: number): boolean {
  meter.workSpent += count;
  return (walk.read += count) > limits.length;
}

/**
 * Adds `list` to the arrays being walked, so one that holds itself fails
 * cleanly rather than recursing until the stack overflows.
 */
function enter(list: unknown[], walk: Walk, action: string): void {
  if (walk.seen.includes(list)) {
    throw new LiquidRenderError(
      `Array contains itself and can't be ${action}`,
      position
    );
  }
  if (walk.seen.push(list) > limits.depth) {
    throw new LiquidLimitError('depth', limits.depth, position);
  }
  if (readsTooMany(walk, list.length)) {
    throw new LiquidLimitError('length', limits.length, position);
  }
}

function spreadItems(list: unknown[], items: unknown[], walk: Walk): void {
  enter(list, walk, 'flattened');
  for (const element of list) {
    const item = resolve(element, list);
    if (Array.isArray(item)) spreadItems(item, items, walk);
    else items.push(item);
  }
  walk.seen.pop();
}

/** Counted before it is built, so a huge range fails rather than hangs. */
function rangeArray(range: Range): unknown[] {
  const { length } = range;
  if (addItems(length)) {
    throw new LiquidLimitError('length', limits.length, position);
  }
  return Array.from({ length }, (_, index) => range.at(index));
}

/**
 * `value` as a custom filter receives it: safe values as their HTML, whole
 * floats as numbers and ranges as arrays, inside arrays and hashes too. An
 * array or hash is copied only when something in it changes, and is left as
 * it is where it holds itself.
 */
export function toPlainJs(value: unknown, walk?: Walk): unknown {
  if (typeof value !== 'object' || value === null) return value;
  walk ??= newWalk();
  if (isSafe(value)) return value.html;
  if (value instanceof WholeFloat) return value.valueOf();
  if (value instanceof Range) return rangeArray(value);
  const list = Array.isArray(value);
  if ((!list && !isHash(value)) || walk.seen.includes(value)) return value;
  if (walk.seen.push(value) > limits.depth) {
    throw new LiquidLimitError('depth', limits.depth, position);
  }
  const copy = list ? plainList(value, walk) : plainHash(value, walk);
  walk.seen.pop();
  return copy;
}

function plainList(list: unknown[], walk: Walk): unknown[] {
  if (readsTooMany(walk, list.length)) {
    throw new LiquidLimitError('length', limits.length, position);
  }
  let changed = false;
  const items: unknown[] = [];
  for (const item of list) {
    const plainItem = toPlainJs(item, walk);
    changed ||= !Object.is(plainItem, item);
    items.push(plainItem);
  }
  return changed ? items : list;
}

function plainHash(hash: object, walk: Walk): object {
  const pairs = entries(hash);
  if (readsTooMany(walk, pairs.length)) {
    throw new LiquidLimitError('length', limits.length, position);
  }
  let changed = false;
  for (const pair of pairs) {
    const plainItem = toPlainJs(pair[1], walk);
    changed ||= !Object.is(plainItem, pair[1]);
    pair[1] = plainItem;
  }
  if (!changed) return hash;
  if (hash instanceof Map) return new Map(pairs);
  const copy = Object.fromEntries(pairs as [string, unknown][]);
  return Object.getPrototypeOf(hash) === null
    ? (Object.setPrototypeOf(copy, null) as object)
    : copy;
}

/** Only nil and false are falsy. */
export const truthy = (value: unknown): boolean =>
  value != null && value !== false;

const isNumber = (value: unknown): value is number | bigint | WholeFloat =>
  typeof value === 'number' ||
  typeof value === 'bigint' ||
  value instanceof WholeFloat;

/**
 * The items and entries one comparison may visit, shared by every
 * comparison a filter makes. Data that shares sub-arrays, or many large
 * hashes, would otherwise take exponential or quadratic time.
 */
export interface Budget {
  steps: number;
}

export const newBudget = (): Budget => ({ steps: limits.length });

/** Whether visiting `count` more values passes `budget`. */
function spend(budget: Budget, count: number): boolean {
  meter.workSpent += count;
  return (budget.steps -= count) < 0;
}

/** `budget` is made only once arrays or hashes are compared. */
function same(
  left: unknown,
  right: unknown,
  depth: number,
  budget?: Budget
): boolean {
  if (typeof left === 'string' && typeof right === 'string') {
    // Text of different lengths differs at once; of equal ones, it is read.
    if (left.length === right.length) meter.workSpent += left.length;
    return left === right;
  }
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
  if (depth++ >= limits.depth) {
    throw new LiquidLimitError('depth', limits.depth, position);
  }
  budget ??= newBudget();
  return list
    ? sameList(left, right as unknown[], depth, budget)
    : sameHash(left as object, right as object, depth, budget);
}

function sameList(
  left: unknown[],
  right: unknown[],
  depth: number,
  budget: Budget
): boolean {
  if (left.length !== right.length) return false;
  if (spend(budget, left.length)) {
    throw new LiquidLimitError('length', limits.length, position);
  }
  return left.every((item, index) => same(item, right[index], depth, budget));
}

function sameHash(
  left: object,
  right: object,
  depth: number,
  budget: Budget
): boolean {
  const keys = hashKeys(left);
  const size = keys.length;
  if (size !== hashSize(right)) return false;
  if (spend(budget, size)) {
    throw new LiquidLimitError('length', limits.length, position);
  }
  // Looking each key up on both sides takes about sixteen item reads.
  meter.workSpent += 16 * size;
  // Key by key, as building both hashes' pairs can take gigabytes.
  for (const key of keys) {
    if (
      !has(right, key) ||
      !same(get(left, key), get(right, key), depth, budget)
    ) {
      return false;
    }
  }
  return true;
}

const empty = (value: unknown): boolean =>
  value === '' ||
  (Array.isArray(value)
    ? value.length === 0
    : value instanceof Map
      ? value.size === 0
      : isPlainObject(value) && hashSize(value) === 0);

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
      throw isLiquidError(cause)
        ? cause
        : new LiquidRenderError('Comparing values threw an error', position, {
            cause,
          });
    }
  };

/**
 * Arrays and hashes compare by value; strings and numbers never match.
 * Comparisons that share `budget` visit no more values together than it
 * allows.
 */
export const equals = guard((left: unknown, right: unknown, budget?: Budget) =>
  same(left, right, 0, budget)
);

/** Matches '', [] and {}. */
export const isEmpty = guard(empty);

/** Matches nil, false, whitespace-only strings, [] and {}. */
export const isBlank = guard(blank);

function compareValues(op: CompareOp, left: unknown, right: unknown): boolean {
  if (op === '==') return same(left, right, 0);
  if (op === '!=') return !same(left, right, 0);
  if (op === 'contains') return contains(left, right);
  return order(op, left, right);
}

function contains(left: unknown, right: unknown): boolean {
  if (!truthy(left) || !truthy(right)) return false;
  // Checked first, so a sparse array of billions fails before it is scanned.
  if (
    (typeof left === 'string' || Array.isArray(left)) &&
    addWork(left.length)
  ) {
    throw new LiquidLimitError('work', meter.workLimit, position);
  }
  if (typeof left === 'string') return left.includes(stringify(right, false));
  if (Array.isArray(left)) {
    const budget = newBudget();
    return left.some((item) => same(item, right, 0, budget));
  }
  if (left instanceof Range) {
    if (!isNumber(right)) return false;
    const value = right.valueOf();
    return left.from <= value && value <= left.to;
  }
  return isHash(left) && has(left, right);
}

const isOrdered = (value: unknown) =>
  isNumber(value) || typeof value === 'string';

/** Types only: the values are variable data. */
const typeName = (value: unknown) =>
  typeof value === 'string'
    ? 'String'
    : Number.isSafeInteger(value) || typeof value === 'bigint'
      ? 'Integer'
      : 'Float';

function order(op: CompareOp, left: unknown, right: unknown): boolean {
  if (!isOrdered(left) || !isOrdered(right)) return false;
  if (isNumber(left) !== isNumber(right)) {
    throw new LiquidRenderError(
      `Comparison of ${typeName(left)} with ${typeName(right)} failed`,
      position
    );
  }
  if (typeof left === 'string') {
    meter.workSpent += Math.min(left.length, (right as string).length);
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
  let result: boolean;
  try {
    result = compareValues(op, left, right);
  } catch (cause) {
    throw isLiquidError(cause)
      ? cause
      : new LiquidRenderError(
          `Comparison with ${describeSource(op)} threw an error`,
          position,
          { cause }
        );
  }
  if (meter.workSpent > meter.workCeiling) {
    throw new LiquidLimitError('work', meter.workLimit, position);
  }
  return result;
}

/**
 * Orders text by code point, as UTF-8 bytes do. Comparing UTF-16 units
 * would put an emoji before U+FFFF.
 */
export function compareText(left: string, right: string): number {
  const shorter = Math.min(left.length, right.length);
  let i = 0;
  while (i < shorter && left.charCodeAt(i) === right.charCodeAt(i)) i++;
  meter.workSpent += i;
  return Math.sign(
    i < shorter
      ? (left.codePointAt(i) ?? 0) - (right.codePointAt(i) ?? 0)
      : left.length - right.length
  );
}

/**
 * Numbers order by value, text by code point and arrays item by item. Other
 * values tie when equal and otherwise don't order.
 */
function rank(
  left: unknown,
  right: unknown,
  depth: number,
  budget: Budget
): number | undefined {
  // Before ===, which reads equal text in full without charging for it.
  if (typeof left === 'string' && typeof right === 'string') {
    return compareText(left, right);
  }
  // Also spares walking a sub-array that both sides share.
  if (left === right) return 0;
  if (isNumber(left) && isNumber(right)) {
    const a = left.valueOf();
    const b = right.valueOf();
    return a < b ? -1 : a > b ? 1 : a == b ? 0 : undefined;
  }
  if (Array.isArray(left) && Array.isArray(right)) {
    return rankLists(left, right, depth, budget);
  }
  return same(left, right, depth, budget) ? 0 : undefined;
}

function rankLists(
  left: unknown[],
  right: unknown[],
  depth: number,
  budget: Budget
): number | undefined {
  if (depth++ >= limits.depth) {
    throw new LiquidLimitError('depth', limits.depth, position);
  }
  const shorter = Math.min(left.length, right.length);
  if (spend(budget, shorter)) {
    throw new LiquidLimitError('length', limits.length, position);
  }
  for (let i = 0; i < shorter; i++) {
    const order = rank(left[i], right[i], depth, budget);
    if (order !== 0) return order;
  }
  return Math.sign(left.length - right.length);
}

/**
 * The sort filter's order: as rank(), with nil after everything. Values that
 * don't order throw, so a sort either orders every item or fails.
 */
export function sortOrder(
  left: unknown,
  right: unknown,
  budget: Budget
): number {
  // Measured: sorting spends about two item reads per comparison.
  meter.workSpent += 2;
  const order = rank(left, right, 0, budget);
  if (order !== undefined) return order;
  if (isNil(left)) return 1;
  if (isNil(right)) return -1;
  throw new LiquidRenderError(
    "Can't sort values of incompatible types",
    position
  );
}

const scalarText = (value: unknown): string =>
  typeof value === 'number'
    ? numberText(value)
    : typeof value === 'bigint'
      ? bigText(value)
      : String(value);

function inspect(value: unknown, walk: Walk): string {
  value = convert(value);
  if (value == null) return 'nil';
  if (typeof value === 'string') return inspectString(value);
  const list = Array.isArray(value);
  if (!list && !isHash(value)) return scalarText(value);
  const { seen } = walk;
  if (seen.includes(value)) return list ? '[...]' : '{...}';
  if (seen.push(value) > limits.depth) {
    throw new LiquidLimitError('depth', limits.depth, position);
  }
  const items = list ? (value as unknown[]) : entries(value);
  if (readsTooMany(walk, items.length)) {
    throw new LiquidLimitError('length', limits.length, position);
  }
  const text = list
    ? `[${items.map((item) => inspect(item, walk)).join(', ')}]`
    : `{${(items as [unknown, unknown][])
        .map(([key, item]) => `${inspect(key, walk)}=>${inspect(item, walk)}`)
        .join(', ')}}`;
  seen.pop();
  return text;
}

/**
 * Quotes, controls and line separators get escapes, and #{, #$ and #@ a
 * backslash, so the text can't read as interpolation.
 */
function inspectString(text: string): string {
  if (isTooLong(text)) {
    throw new LiquidLimitError('length', limits.length, position);
  }
  return `"${text.replace(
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

/** Rewrites the text of one item that isn't an array, given the item. */
type Each = (item: unknown, text: string) => string;

/**
 * `flat` spreads arrays into the text; otherwise arrays print in inspect
 * form. `seen` holds the arrays being spread.
 */
function stringify(
  value: unknown,
  flat: boolean,
  walk?: Walk,
  each?: Each
): string {
  let text: string;
  if (typeof value === 'string') {
    text = value;
  } else {
    const converted = convert(value);
    if (flat && Array.isArray(converted)) {
      return spreadArray(converted, walk ?? newWalk(), each);
    }
    text =
      converted == null
        ? ''
        : !Array.isArray(converted) && !isHash(converted)
          ? scalarText(converted)
          : inspect(converted, newWalk());
    // Inspect form is built piece by piece, so the text it makes costs too.
    meter.workSpent += text.length;
  }
  return each ? each(value, text) : text;
}

function spreadArray(list: unknown[], walk: Walk, each?: Each): string {
  enter(list, walk, 'printed');
  let text = '';
  for (const element of list) {
    text += stringify(element, true, walk, each);
    // Checked as it grows, so joining fails cleanly before it passes the
    // longest string the engine can hold.
    if (isTooLong(text)) {
      throw new LiquidLimitError('length', limits.length, position);
    }
  }
  walk.seen.pop();
  return text;
}

function print(value: unknown, flat: boolean, each?: Each): string {
  if (typeof value === 'string' && !each) return value;
  try {
    return stringify(value, flat, undefined, each);
  } catch (cause) {
    throw isLiquidError(cause)
      ? cause
      : new LiquidRenderError('Printing a value threw an error', position, {
          cause,
        });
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
