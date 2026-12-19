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
   * escape, escape_once, h and raw can't be overridden. With escaping on, a
   * custom filter given a safe value receives its HTML, with string arguments
   * escaped to match.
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

function toFilters(value: unknown): FilterTable | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'object' || value === null) {
    throw new TypeError('Option filters must be an object');
  }
  const table = Object.create(null) as Record<string, Filter>;
  for (const name of Object.keys(value)) {
    const fn = own(value, name);
    if (typeof fn !== 'function') {
      throw new TypeError('Option filters must hold only functions');
    }
    if (ESCAPING.includes(name)) {
      throw new TypeError(
        "Filters escape, escape_once, h and raw can't be overridden"
      );
    }
    table[name] = fn as Filter;
  }
  return table;
}

/** Checks `options`, throwing TypeError or RangeError for a bad one. */
export function toSettings(options: unknown): Settings {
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
    filters: toFilters(own(options, 'filters')),
    limits: toLimits(own(options, 'limits')),
  };
}
