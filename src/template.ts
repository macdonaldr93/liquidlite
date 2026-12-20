import { LiquidLimitError, markReported } from './errors.ts';
import type { FilterTable } from './filters/index.ts';
import { withLimits } from './limits.ts';
import { Cache } from './cache.ts';
import {
  DEFAULT_SETTINGS,
  toFilters,
  toSettings,
  type Options,
  type Settings,
} from './options.ts';
import { parse } from './parse.ts';
import { render as renderNodes } from './render.ts';

/**
 * Renders a compiled template. With a type argument the variables are
 * checked against it, and they can be left out only when every key is
 * optional. Templates read only own keys of plain objects, and any key of a
 * Map. A function found is called with its owner as `this`, and a class
 * instance becomes its toLiquid(), falling back to toJSON(); one with
 * neither has no keys a template can read.
 */
export type Template<V extends object = object> = (
  ...variables: Partial<V> extends V ? [variables?: V | null] : [variables: V]
) => string;

/** A filters object, read once, and the templates compiled with it. */
interface FilterCache {
  table: FilterTable | undefined;
  templates: Templates;
}

/** Templates, each compiled under up to VARIANTS settings. */
type Templates = Cache<string, Cache<string, Template>>;

const CACHE_SIZE = 256;
/**
 * The longest template kept, and the most source kept in one cache, counted
 * once for each settings a template is compiled under, since each compiled
 * copy takes tens of bytes of memory per character of source. Each filters
 * object has a cache of its own, but those objects come from host code, so
 * no template can make more caches.
 */
const MAX_CACHED = 256_000;
const MAX_CACHED_SOURCE = 4_000_000;
function newCache(): Templates {
  return new Cache(CACHE_SIZE, MAX_CACHED_SOURCE);
}
const NOT_A_STRING = 'Template must be a string';

/** Prototypes of boxed primitives, which aren't variables. */
const BOXED = new Set<unknown>([
  Number.prototype,
  String.prototype,
  Boolean.prototype,
  BigInt.prototype,
  Symbol.prototype,
]);

function isVariables(value: unknown): value is object {
  if (typeof value !== 'object' || value === null) return false;
  try {
    return !Array.isArray(value) && !BOXED.has(Object.getPrototypeOf(value));
  } catch {
    // A Proxy's trap threw, so it can't be checked.
    return false;
  }
}

function makeTemplate(
  template: string,
  settings: Settings,
  builtins: FilterTable
): Template {
  const { limits } = settings;
  // Checked first, as tokens and nodes take many times the source's memory.
  if (template.length > limits.length) {
    throw new LiquidLimitError('length', limits.length, { line: 1, column: 1 });
  }
  let nodes;
  try {
    nodes = withLimits(limits, () => parse(template, settings, builtins));
  } catch (error) {
    markReported(error);
    throw error;
  }
  return (variables?: object | null) => {
    const scope = variables ?? {};
    if (!isVariables(scope)) {
      throw new TypeError('Variables must be an object');
    }
    try {
      return renderNodes(nodes, scope, limits);
    } catch (error) {
      markReported(error);
      throw error;
    }
  };
}

/** What sets settings apart in a cache key; filters never reach it. */
function settingsKey({ escape, limits: l }: Settings): string {
  return `${escape}|${l.depth}|${l.iterations}|${l.length}|${l.work}`;
}

const DEFAULT_KEY = /* @__PURE__ */ settingsKey(DEFAULT_SETTINGS);

/** The most settings one template is kept compiled under. */
const VARIANTS = 8;

/** What render() keeps for one table of built-in filters. */
interface Engine {
  builtins: FilterTable;
  /**
   * Templates rendered, each compiled under the settings it was rendered
   * with. Keyed by the template itself, never a string built from it,
   * because a new string must be hashed in full on every lookup.
   */
  templates: Templates;
  /** Keyed by filters object, so inline ones can still be collected. */
  filterCaches: WeakMap<object, FilterCache>;
}

function cachedBySettings(
  builtins: FilterTable,
  cache: Templates,
  template: string,
  settings: Settings,
  key = settingsKey(settings)
): Template {
  if (template.length > MAX_CACHED) {
    return makeTemplate(template, settings, builtins);
  }
  const variants = cache.get(template) ?? new Cache(VARIANTS);
  let compiled = variants.get(key);
  if (!compiled) {
    compiled = makeTemplate(template, settings, builtins);
    const { size } = variants;
    variants.set(key, compiled);
    // A variant that took the place of another leaves the weight as it was.
    if (variants.size > size) {
      cache.set(template, variants, template.length * variants.size);
    }
  }
  return compiled;
}

function filterCache({ filterCaches }: Engine, filters: object): FilterCache {
  let cache = filterCaches.get(filters);
  if (!cache) {
    cache = { table: toFilters(filters), templates: newCache() };
    filterCaches.set(filters, cache);
  }
  return cache;
}

function templateFor(
  engine: Engine,
  template: string,
  options: Options | undefined
): Template {
  const { builtins, templates } = engine;
  if (options === undefined) {
    return cachedBySettings(
      builtins,
      templates,
      template,
      DEFAULT_SETTINGS,
      DEFAULT_KEY
    );
  }
  let cache = templates;
  const settings = toSettings(options, (filters) => {
    if (typeof filters !== 'object' || filters === null) {
      return toFilters(filters);
    }
    const own = filterCache(engine, filters);
    cache = own.templates;
    return own.table;
  });
  return cachedBySettings(builtins, cache, template, settings);
}

/** compile() with `builtins` as its built-in filters. */
export function compiler(builtins: FilterTable) {
  return function compile<V extends object = object>(
    template: string,
    options?: Options
  ): Template<V> {
    if (typeof template !== 'string') throw new TypeError(NOT_A_STRING);
    const settings =
      options === undefined ? DEFAULT_SETTINGS : toSettings(options);
    return makeTemplate(template, settings, builtins);
  };
}

/**
 * render() with `builtins` as its built-in filters, and caches of its own,
 * since a template compiles differently under other built-ins.
 */
export function renderer(builtins: FilterTable) {
  const engine: Engine = {
    builtins,
    templates: newCache(),
    filterCaches: new WeakMap(),
  };
  return function render<V extends object = object>(
    template: string,
    ...rest: Partial<V> extends V
      ? [variables?: V | null, options?: Options]
      : [variables: V, options?: Options]
  ): string {
    if (typeof template !== 'string') throw new TypeError(NOT_A_STRING);
    const [variables, options] = rest;
    return templateFor(engine, template, options)(variables);
  };
}
