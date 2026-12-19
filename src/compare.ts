import {
  describeSource,
  isOwnError,
  LiquidLimitError,
  LiquidRenderError,
} from './errors.ts';
import { isSafe, unwrapSafe } from './escape.ts';
import type { CompareOp } from './expression.ts';
import { addWork, meter, position } from './limits.ts';
import { stringify } from './print.ts';
import {
  descend,
  get,
  has,
  hashKeys,
  hashSize,
  isHash,
  isNil,
  isNumber,
  isPlainObject,
  newWalk,
  Range,
  readItems,
  truthy,
  type Walk,
} from './values.ts';

/** `walk` is made only once arrays or hashes are compared. */
function same(left: unknown, right: unknown, walk?: Walk): boolean {
  if (typeof left === 'string' && typeof right === 'string') {
    // Text of different lengths differs at once; of equal ones, it is read.
    if (left.length === right.length) meter.workSpent += left.length;
    return left === right;
  }
  if (left === right || (isNil(left) && isNil(right))) return true;
  // Safe values inside arrays and hashes compare as their text.
  if (isSafe(left) || isSafe(right)) {
    return same(unwrapSafe(left), unwrapSafe(right), walk);
  }
  // Loose == compares a bigint with a number by value.
  if (isNumber(left) && isNumber(right)) {
    return left.valueOf() == right.valueOf();
  }
  return sameContents(left, right, walk);
}

/** Ranges compare by their bounds, arrays and hashes by what they hold. */
function sameContents(left: unknown, right: unknown, walk?: Walk): boolean {
  if (left instanceof Range) {
    return (
      right instanceof Range && left.from == right.from && left.to == right.to
    );
  }
  const list = Array.isArray(left);
  if (!(list ? Array.isArray(right) : isHash(left) && isHash(right))) {
    return false;
  }
  // Not walkInto(): data that holds itself is stopped by the depth limit.
  walk ??= newWalk();
  descend(walk, left);
  const result = list
    ? sameList(left, right as unknown[], walk)
    : sameHash(left as object, right as object, walk);
  walk.seen.pop();
  return result;
}

function sameList(left: unknown[], right: unknown[], walk: Walk): boolean {
  if (left.length !== right.length) return false;
  readItems(walk, left.length);
  return left.every((item, index) => same(item, right[index], walk));
}

function sameHash(left: object, right: object, walk: Walk): boolean {
  const keys = hashKeys(left);
  const size = keys.length;
  if (size !== hashSize(right)) return false;
  readItems(walk, size);
  // Looking each key up on both sides takes about sixteen item reads.
  meter.workSpent += 16 * size;
  // Key by key, as building both hashes' pairs can take gigabytes.
  for (const key of keys) {
    if (!has(right, key) || !same(get(left, key), get(right, key), walk)) {
      return false;
    }
  }
  return true;
}

function empty(value: unknown): boolean {
  return (
    value === '' ||
    (Array.isArray(value)
      ? value.length === 0
      : value instanceof Map
        ? value.size === 0
        : isPlainObject(value) && hashSize(value) === 0)
  );
}

function blank(value: unknown): boolean {
  return (
    isNil(value) ||
    value === false ||
    (typeof value === 'string' ? !/[^ \t\n\v\f\r]/.test(value) : empty(value))
  );
}

/** Data can run host code, so what that code throws becomes a LiquidRenderError. */
function wrapHostErrors<A extends unknown[]>(fn: (...args: A) => boolean) {
  return (...args: A): boolean => {
    try {
      return fn(...args);
    } catch (cause) {
      throw isOwnError(cause)
        ? cause
        : new LiquidRenderError('Comparing values threw an error', position, {
            cause,
          });
    }
  };
}

/**
 * Arrays and hashes compare by value; strings and numbers never match.
 * Comparisons that share `walk` read no more items together than the
 * length limit.
 */
export const equals = /* @__PURE__ */ wrapHostErrors(
  (left: unknown, right: unknown, walk?: Walk) => same(left, right, walk)
);

/** Matches '', [] and {}. */
export const isEmpty = /* @__PURE__ */ wrapHostErrors(empty);

/** Matches nil, false, whitespace-only strings, [] and {}. */
export const isBlank = /* @__PURE__ */ wrapHostErrors(blank);

function compareValues(op: CompareOp, left: unknown, right: unknown): boolean {
  if (op === '==') return same(left, right);
  if (op === '!=') return !same(left, right);
  if (op === 'contains') return contains(left, right);
  return compareOrder(op, left, right);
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
    const walk = newWalk();
    return left.some((item) => same(item, right, walk));
  }
  if (left instanceof Range) {
    if (!isNumber(right)) return false;
    const value = right.valueOf();
    return left.from <= value && value <= left.to;
  }
  return isHash(left) && has(left, right);
}

function isOrdered(value: unknown) {
  return isNumber(value) || typeof value === 'string';
}

/** Errors name only the type, as the value is variable data. */
function typeName(value: unknown) {
  return typeof value === 'string'
    ? 'String'
    : Number.isSafeInteger(value) || typeof value === 'bigint'
      ? 'Integer'
      : 'Float';
}

function compareOrder(op: CompareOp, left: unknown, right: unknown): boolean {
  if (!isOrdered(left) || !isOrdered(right)) return false;
  if (isNumber(left) !== isNumber(right)) {
    throw new LiquidRenderError(
      `Comparison of ${typeName(left)} with ${typeName(right)} failed`,
      position
    );
  }
  let a = left as number;
  let b = right as number;
  // Strings order as sort orders them, by the sign of compareText.
  if (typeof left === 'string') {
    a = compareText(left, right as string);
    b = 0;
  }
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
    throw isOwnError(cause)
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
function compareText(left: string, right: string): number {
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
function rank(left: unknown, right: unknown, walk: Walk): number | undefined {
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
    return rankLists(left, right, walk);
  }
  return same(left, right, walk) ? 0 : undefined;
}

function rankLists(
  left: unknown[],
  right: unknown[],
  walk: Walk
): number | undefined {
  descend(walk, left);
  const shorter = Math.min(left.length, right.length);
  readItems(walk, shorter);
  let order: number | undefined = 0;
  for (let i = 0; i < shorter && order === 0; i++) {
    order = rank(left[i], right[i], walk);
  }
  walk.seen.pop();
  return order === 0 ? Math.sign(left.length - right.length) : order;
}

/**
 * The sort filter's order: as rank(), with nil after everything. Values that
 * don't order throw, so a sort either orders every item or fails.
 */
export function sortOrder(left: unknown, right: unknown, walk: Walk): number {
  // Measured: sorting spends about two item reads per comparison.
  meter.workSpent += 2;
  const order = rank(left, right, walk);
  if (order !== undefined) return order;
  if (isNil(left)) return 1;
  if (isNil(right)) return -1;
  throw new LiquidRenderError(
    "Can't sort values of incompatible types",
    position
  );
}
