import { describeSource } from './errors.ts';
import {
  ESCAPING,
  isForeign,
  type Filter,
  type FilterTable,
} from './filters/index.ts';
import { DEFAULT_LIMITS, MAX_LENGTH, type Limits } from './limits.ts';
import { isPlainObject } from './values.ts';

/** Options for compile() and render(). */
export interface Options {
  /**
   * HTML-escape each output. On by default. Values from safe() print as they
   * are, and so does an output whose last escape, escape_once, h or raw
   * filter comes after any decoding or custom filter.
   */
  escape?: boolean | undefined;
  /**
   * Filters by name: your own, or built-ins from
   * `@bloombug/liquidlite/filters`. Each replaces a built-in of the same
   * name; escape, escape_once, h and raw can't be overridden. A filter's
   * result is escaped unless it returns safe(), even when its input was
   * safe. A template keeps the filters it was compiled with, and render()
   * reads a filters object only the first time it sees it.
   */
  filters?: Readonly<Record<string, Filter>> | undefined;
  /** Limits not given keep their defaults. */
  limits?: { [Name in keyof Limits]?: Limits[Name] | undefined } | undefined;
}

/**
 * Options once checked, copied so later changes can't reach a template. Every
 * key is an own property, so reading one never reaches a prototype.
 */
export interface Settings {
  escape: boolean;
  filters: FilterTable | undefined;
  limits: Readonly<Limits>;
}

const OPTIONS = ['escape', 'filters', 'limits'];
const LIMITS = ['depth', 'iterations', 'length', 'work'] as const;
const MAX_DEPTH = 1000;

export const DEFAULT_SETTINGS: Readonly<Settings> = Object.freeze({
  escape: true,
  filters: undefined,
  limits: DEFAULT_LIMITS,
});

function own(object: object, key: string): unknown {
  return Object.hasOwn(object, key)
    ? (object as Record<string, unknown>)[key]
    : undefined;
}

/** The first key of `value` not in `known`, quoted, or undefined. */
function unknownKey(
  value: object,
  known: readonly string[]
): string | undefined {
  const key = Object.keys(value).find((name) => !known.includes(name));
  return key === undefined ? undefined : describeSource(key);
}

function toLimit(name: keyof Limits, value: unknown): number {
  if (typeof value !== 'number') {
    throw new TypeError(`Limit ${name} must be a number`);
  }
  if (name === 'depth') {
    if (!(Number.isInteger(value) && value >= 1 && value <= MAX_DEPTH)) {
      throw new RangeError(
        `Limit depth must be an integer from 1 to ${MAX_DEPTH}`
      );
    }
  } else if (!(value > 0 && (Number.isInteger(value) || value === Infinity))) {
    throw new RangeError(
      `Limit ${name} must be a positive integer or Infinity`
    );
  }
  return value;
}

function toLimits(value: unknown): Readonly<Limits> {
  if (value === undefined) return DEFAULT_LIMITS;
  if (!isPlainObject(value)) {
    throw new TypeError('Option limits must be a plain object');
  }
  const unknown = unknownKey(value, LIMITS);
  if (unknown !== undefined) {
    throw new TypeError(`Unknown limit ${unknown}`);
  }
  const limits = { ...DEFAULT_LIMITS };
  for (const name of LIMITS) {
    const limit = own(value, name);
    if (limit !== undefined) limits[name] = toLimit(name, limit);
  }
  // Longer output can't be built, so it must stop at the limit instead.
  limits.length = Math.min(limits.length, MAX_LENGTH);
  return Object.freeze(limits);
}

/** Names the lexer reads as one; `contains` reads as an operator. */
const FILTER_NAME = /^[a-z_][\w-]*\??$/i;

function toFilter(name: string, fn: unknown): Filter {
  const quoted = describeSource(name);
  if (typeof fn !== 'function') {
    throw new TypeError(`Filter ${quoted} must be a function`);
  }
  if (!FILTER_NAME.test(name) || name === 'contains') {
    throw new TypeError(`Invalid filter name ${quoted}`);
  }
  if (ESCAPING.includes(name)) {
    throw new TypeError(`Can't override escaping filter ${quoted}`);
  }
  if (isForeign(fn as Filter)) {
    throw new TypeError(
      `Filter ${quoted} comes from another copy of liquidlite`
    );
  }
  return fn as Filter;
}

export function toFilters(value: unknown): FilterTable | undefined {
  if (value === undefined) return undefined;
  if (!isPlainObject(value)) {
    throw new TypeError('Option filters must be a plain object');
  }
  // Null-prototype, so `__proto__` is an ordinary key and no name, inherited
  // or polluted, is found unless it was given.
  const table = Object.create(null) as Record<string, Filter>;
  for (const name of Object.keys(value)) {
    table[name] = toFilter(name, value[name]);
  }
  return table;
}

/**
 * Checks `options`, throwing TypeError or RangeError for a bad one.
 * `readFilters` turns the filters option into a table.
 */
export function toSettings(
  options: unknown,
  readFilters = toFilters
): Settings {
  if (!isPlainObject(options)) {
    throw new TypeError('Options must be a plain object');
  }
  const unknown = unknownKey(options, OPTIONS);
  if (unknown !== undefined) {
    // Also what compile(template, variables) gets, hence the hint.
    throw new TypeError(
      `Unknown option ${unknown}. To pass variables, use render(template, variables) or compile(template)(variables)`
    );
  }
  const escape = own(options, 'escape');
  if (escape !== undefined && typeof escape !== 'boolean') {
    throw new TypeError('Option escape must be a boolean');
  }
  return {
    escape: escape ?? true,
    filters: readFilters(own(options, 'filters')),
    limits: toLimits(own(options, 'limits')),
  };
}
