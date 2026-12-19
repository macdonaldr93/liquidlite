import { ESCAPING, type Filter } from './filters/index.ts';
import { DEFAULT_LIMITS, MAX_LENGTH, type Limits } from './limits.ts';
import type { FilterTable } from './parse.ts';

/** Options for compile() and render(). */
export interface Options {
  /**
   * HTML-escape each output. On by default. Outputs whose filters include
   * escape, escape_once, h or raw, and values from safe(), print unescaped.
   */
  escape?: boolean;
  /**
   * Custom filters by name, used instead of a built-in of the same name.
   * escape, escape_once, h and raw can't be overridden. A filter's result is
   * escaped unless it returns safe(), even when its input was safe. A filters
   * object is read once; changes to it after first use are ignored.
   */
  filters?: Readonly<Record<string, Filter>>;
  /** Limits not given keep their defaults. */
  limits?: Partial<Limits>;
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

/**
 * An object made by a literal or Object.create(null). Anything else could
 * hand over keys from its prototype.
 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === null || proto === Object.prototype;
}

const own = (object: object, key: string): unknown =>
  Object.hasOwn(object, key)
    ? (object as Record<string, unknown>)[key]
    : undefined;

const hasUnknownKey = (value: object, known: readonly string[]): boolean =>
  Object.keys(value).some((key) => !known.includes(key));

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
  if (hasUnknownKey(value, LIMITS)) {
    throw new TypeError(
      'Unknown limit; expected depth, iterations, length or work'
    );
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
  if (typeof fn !== 'function') {
    throw new TypeError('Option filters must hold only functions');
  }
  if (!FILTER_NAME.test(name)) {
    throw new TypeError('Option filters must have names a template can call');
  }
  if (name === 'contains') {
    throw new TypeError("Filter names can't be contains; it is an operator");
  }
  if (ESCAPING.includes(name)) {
    throw new TypeError(
      "Filters escape, escape_once, h and raw can't be overridden"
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
  if (hasUnknownKey(options, OPTIONS)) {
    // Also what a 1.x compile(template, variables) call gets.
    throw new TypeError(
      'Unknown option; expected escape, filters or limits. To pass variables, use render(template, variables) or compile(template)(variables)'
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
