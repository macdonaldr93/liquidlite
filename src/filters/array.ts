import { equals, sortOrder } from '../compare.ts';
import { LiquidLimitError, LiquidRenderError } from '../errors.ts';
import { unwrapSafe } from '../escape.ts';
import { addItems, limits, meter, position, spend } from '../limits.ts';
import { applyCommand, itemsOf, lookup } from '../lookup.ts';
import { type Integer, narrow, WholeFloat } from '../numbers.ts';
import { toText } from '../print.ts';
import { newWalk, Range, truthy, type Walk } from '../values.ts';
import { total } from './number.ts';
import { slice } from './string.ts';

/** Counts a new array's items toward the length limit. */
function counted<T>(items: T[]): T[] {
  if (addItems(items.length)) {
    throw new LiquidLimitError('length', limits.length, position);
  }
  return items;
}

/** What propertyOf() gives for an item that has no properties at all. */
const NO_PROPERTIES = Symbol('no props');

const CANT_SELECT = "Can't select that property";

function isWhole(value: unknown): value is Integer {
  return Number.isSafeInteger(value) || typeof value === 'bigint';
}

/** Floats, booleans, nil and ranges have no properties. */
function hasProperties(item: unknown): boolean {
  const value = unwrapSafe(item);
  return (
    typeof value === 'string' ||
    isWhole(value) ||
    (typeof value === 'object' &&
      value !== null &&
      !(value instanceof Range) &&
      !(value instanceof WholeFloat))
  );
}

/**
 * `property` of `item`, or NO_PROPERTIES. Text and integers have properties
 * too: text by substring or code point, integers by bit.
 */
function propertyOf(item: unknown, property: unknown): unknown {
  // Measured: a lookup takes about as long as reading four items.
  meter.workSpent += 4;
  if (!hasProperties(item)) return NO_PROPERTIES;
  const value = unwrapSafe(item);
  if (typeof value === 'string') return textProperty(value, property);
  return isWhole(value) ? bitOf(value, property) : lookup(value, property);
}

/** A number as an index into text or bits; a float is cut to an integer. */
function toIndex(property: unknown): Integer | undefined {
  return typeof property === 'bigint'
    ? property
    : typeof property === 'number' || property instanceof WholeFloat
      ? Math.trunc(Number(property))
      : undefined;
}

function textProperty(text: string, property: unknown): unknown {
  if (typeof property === 'string') {
    meter.workSpent += text.length;
    return text.includes(property) ? property : undefined;
  }
  const index = toIndex(property);
  if (index === undefined) throw new LiquidRenderError(CANT_SELECT, position);
  const character = slice(text, index);
  return character === '' ? undefined : character;
}

function bitOf(value: Integer, property: unknown): number {
  const index = toIndex(property);
  if (index === undefined) throw new LiquidRenderError(CANT_SELECT, position);
  if (typeof index === 'number' && !Number.isFinite(index)) {
    throw new LiquidRenderError('Invalid integer', position);
  }
  return index < 0 ? 0 : Number((BigInt(value) >> BigInt(index)) & 1n);
}

/**
 * Each item's `property`. Undefined when an item has no properties, which
 * makes the filter's result nil.
 */
function propertiesOf(
  items: unknown[],
  property: unknown
): unknown[] | undefined {
  const values: unknown[] = [];
  for (const item of items) {
    const value = propertyOf(item, property);
    if (value === NO_PROPERTIES) return undefined;
    values.push(value);
  }
  return values;
}

/** The items themselves without a property, or else their properties. */
function keysOf(items: unknown[], property: unknown): unknown[] | undefined {
  return property == null ? items : propertiesOf(items, property);
}

/** Without a target, any truthy property matches. */
function matcher(target: unknown, walk: Walk) {
  return (value: unknown) =>
    target == null ? truthy(value) : equals(value, target, walk);
}

/** An item without properties makes the result nil. */
function filterMatches(
  input: unknown,
  property: unknown,
  target: unknown,
  wanted: boolean
): unknown[] | undefined {
  const items = itemsOf(input);
  const values = propertiesOf(items, property);
  const test = matcher(target, newWalk());
  return values && counted(items.filter((_, i) => test(values[i]) === wanted));
}

/**
 * The index of the first matching item, or -1. Undefined for nil when an
 * item without properties comes before any match.
 */
function firstMatch(
  items: unknown[],
  property: unknown,
  target: unknown
): number | undefined {
  const test = matcher(target, newWalk());
  for (let index = 0; index < items.length; index++) {
    const value = propertyOf(items[index], property);
    if (value === NO_PROPERTIES) return undefined;
    if (test(value)) return index;
  }
  return -1;
}

export function join(input: unknown, separator: unknown = ' '): string {
  const glue = toText(separator);
  const texts = itemsOf(input).map(toText);
  // Checked before joining, so a long result fails before it's built.
  let length = glue.length * Math.max(texts.length - 1, 0);
  for (const text of texts) length += text.length;
  if (length > limits.length) {
    throw new LiquidLimitError('length', limits.length, position);
  }
  return texts.join(glue);
}

export function first(input: unknown): unknown {
  return applyCommand(input, 'first');
}

export function last(input: unknown): unknown {
  return applyCommand(input, 'last');
}

export function reverse(input: unknown): unknown[] {
  return counted(itemsOf(input).reverse());
}

/**
 * The items in the order of their keys. With a property, every item must
 * have properties, or the result is nil.
 */
function sortBy(
  input: unknown,
  property: unknown,
  keyOf: (value: unknown) => unknown
): unknown[] | undefined {
  const items = itemsOf(input);
  if (property != null) {
    if (!items.every(hasProperties)) return undefined;
    // A lone item is never compared, so its property is never selected.
    if (items.length < 2) return counted(items);
  }
  const keys = items.map((item) =>
    keyOf(property == null ? item : propertyOf(item, property))
  );
  const walk = newWalk();
  return counted(
    items
      .map((_, index) => index)
      .sort((a, b) => sortOrder(keys[a], keys[b], walk))
      .map((index) => items[index])
  );
}

export function sort(input: unknown, property: unknown = null): unknown {
  return sortBy(input, property, unwrapSafe);
}

/** Only ASCII letters fold, so É and é stay apart. */
function naturalKey(value: unknown): string | null {
  if (value == null) return null;
  const text = toText(value);
  meter.workSpent += text.length;
  return text.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());
}

export function sortNatural(input: unknown, property: unknown = null): unknown {
  return sortBy(input, property, naturalKey);
}

/** One Set key for values == finds equal, such as 1 and 1n. */
function primitiveKey(key: unknown): unknown {
  return key instanceof WholeFloat
    ? key.valueOf()
    : typeof key === 'bigint'
      ? narrow(key)
      : (key ?? null);
}

/**
 * A test for keys not seen before, comparing them as == does. Primitives
 * are looked up in a Set; only arrays and hashes are compared pairwise,
 * within one walk, so many large hashes can't compare for long.
 */
function firstSeen(): (key: unknown) => boolean {
  const primitives = new Set<unknown>();
  const objects: unknown[] = [];
  const walk = newWalk();
  return (key) => {
    // A Set hashes text in full, and its lookups take about two item reads.
    meter.workSpent += 2 + (typeof key === 'string' ? key.length : 0);
    if (typeof key !== 'object' || key === null || key instanceof WholeFloat) {
      const primitive = primitiveKey(key);
      if (primitives.has(primitive)) return false;
      primitives.add(primitive);
      return true;
    }
    // Unequal objects, such as class instances, can compare at no cost, so
    // each comparison is paid for up front.
    spend(objects.length);
    if (objects.some((kept) => equals(kept, key, walk))) return false;
    objects.push(key);
    return true;
  };
}

export function uniq(input: unknown, property: unknown = null): unknown {
  const items = itemsOf(input);
  // One item has nothing to compare with, so its property is never read and
  // an item without one can't fail or make the result nil.
  if (items.length < 2) return counted(items);
  const keys = keysOf(items, property);
  if (!keys) return undefined;
  const isNew = firstSeen();
  return counted(items.filter((_, index) => isNew(unwrapSafe(keys[index]))));
}

export function compact(input: unknown, property: unknown = null): unknown {
  const items = itemsOf(input);
  const keys = keysOf(items, property);
  return keys && counted(items.filter((_, index) => keys[index] != null));
}

/** Only `input` is flattened; `array` is added as it is. */
export function concat(input: unknown, array: unknown): unknown[] {
  if (!Array.isArray(array)) {
    throw new LiquidRenderError('Argument must be an array', position);
  }
  return counted([...itemsOf(input), ...(array as unknown[])]);
}

/** Items without properties give nil; `to_liquid` gives each item itself. */
export function map(input: unknown, property: unknown): unknown[] {
  return counted(
    itemsOf(input).map((item) => {
      if (property === 'to_liquid') return item;
      const value = propertyOf(item, property);
      return value === NO_PROPERTIES ? undefined : value;
    })
  );
}

export function where(
  input: unknown,
  property: unknown,
  target: unknown = null
): unknown {
  return filterMatches(input, property, target, true);
}

export function reject(
  input: unknown,
  property: unknown,
  target: unknown = null
): unknown {
  return filterMatches(input, property, target, false);
}

export function has(
  input: unknown,
  property: unknown,
  target: unknown = null
): unknown {
  const index = firstMatch(itemsOf(input), property, target);
  return index === undefined ? undefined : index >= 0;
}

export function find(
  input: unknown,
  property: unknown,
  target: unknown = null
): unknown {
  const items = itemsOf(input);
  return items[firstMatch(items, property, target) ?? -1];
}

export function findIndex(
  input: unknown,
  property: unknown,
  target: unknown = null
): unknown {
  const index = firstMatch(itemsOf(input), property, target);
  return index === -1 ? undefined : index;
}

/** Items without properties count as 0, as do values that aren't numbers. */
export function sum(input: unknown, property: unknown = null): unknown {
  const items = itemsOf(input);
  const values =
    property == null
      ? items
      : items.map((item) => {
          const value = propertyOf(item, property);
          return value === NO_PROPERTIES ? 0 : value;
        });
  return total(values.map(unwrapSafe));
}
