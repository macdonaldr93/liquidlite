import { withLimits } from './limits.ts';
import { Lru } from './lru.ts';
import {
  DEFAULT_SETTINGS,
  toSettings,
  type Options,
  type Settings,
} from './options.ts';
import { parse } from './parse.ts';
import { render as renderNodes } from './render.ts';

/**
 * Renders a compiled template. With a type argument the variables are
 * checked against it, and they can be left out only when every key is
 * optional.
 */
export type Template<V extends object = object> = (
  ...variables: Partial<V> extends V ? [variables?: V | null] : [variables: V]
) => string;

/** Compiled templates for options whose filters make them unique. */
interface FilterCache {
  settings: Settings;
  templates: Lru<string, Template>;
}

const CACHE_SIZE = 256;
const NOT_A_STRING = 'Template must be a string';

/** Prototypes of boxed primitives, which aren't variables. */
const BOXED: unknown[] = [
  Number.prototype,
  String.prototype,
  Boolean.prototype,
  BigInt.prototype,
  Symbol.prototype,
];

function isVariables(value: unknown): value is object {
  if (typeof value !== 'object' || value === null) return false;
  try {
    return (
      !Array.isArray(value) && !BOXED.includes(Object.getPrototypeOf(value))
    );
  } catch {
    // A Proxy's trap threw, so it can't be checked.
    return false;
  }
}

function makeTemplate(template: string, settings: Settings): Template {
  const { limits } = settings;
  const nodes = withLimits(limits, () => parse(template, settings));
  return (variables?: object | null) => {
    const scope = variables ?? {};
    if (!isVariables(scope)) {
      throw new TypeError('Variables must be an object');
    }
    return withLimits(limits, () => renderNodes(nodes, scope));
  };
}

/** What sets settings apart in a cache key; filters never reach it. */
const settingsKey = ({ escape, limits: l }: Settings): string =>
  `${escape}|${l.depth}|${l.iterations}|${l.length}|${l.work}`;

const DEFAULT_KEY = settingsKey(DEFAULT_SETTINGS);
/** The most settings one template is kept compiled under. */
const VARIANTS = 8;
/**
 * The most recently used templates, each compiled under the settings it was
 * rendered with. Keyed by the template itself, never a string built from it,
 * because a new string must be hashed in full on every lookup.
 */
const templates = new Lru<string, Lru<string, Template>>(CACHE_SIZE);
const filterCaches = new WeakMap<object, FilterCache>();

function cached(
  cache: Lru<string, Template>,
  key: string,
  template: string,
  settings: Settings
): Template {
  let compiled = cache.get(key);
  if (!compiled) {
    compiled = makeTemplate(template, settings);
    cache.set(key, compiled);
  }
  return compiled;
}

function cachedBySettings(
  template: string,
  key: string,
  settings: Settings
): Template {
  let variants = templates.get(template);
  if (!variants) {
    variants = new Lru(VARIANTS);
    templates.set(template, variants);
  }
  return cached(variants, key, template, settings);
}

function templateFor(template: string, options: Options | undefined): Template {
  if (options === undefined) {
    return cachedBySettings(template, DEFAULT_KEY, DEFAULT_SETTINGS);
  }
  let own = filterCaches.get(options);
  if (!own) {
    const settings = toSettings(options);
    if (!settings.filters) {
      return cachedBySettings(template, settingsKey(settings), settings);
    }
    own = { settings, templates: new Lru(CACHE_SIZE) };
    filterCaches.set(options, own);
  }
  return cached(own.templates, template, template, own.settings);
}

/**
 * Parses `template` into a function that renders it. Throws
 * LiquidSyntaxError for a template that isn't valid. The options are read
 * once, here. compile() never caches: render() does.
 * @example
 * const card = compile<{ name: string }>('<h2>{{ name }}</h2>');
 * card({ name: 'Mug' }); // '<h2>Mug</h2>'
 */
export function compile<V extends object = object>(
  template: string,
  options?: Options
): Template<V> {
  if (typeof template !== 'string') throw new TypeError(NOT_A_STRING);
  const settings =
    options === undefined ? DEFAULT_SETTINGS : toSettings(options);
  return makeTemplate(template, settings);
}

/**
 * Renders `template` with `variables`, HTML-escaping each output unless
 * `options.escape` is false. The 256 most recently used templates stay
 * compiled, each under up to 8 settings. Options without filters are checked on every call and
 * cached by value, so an inline object costs nothing extra. Options with
 * filters are read once, the first time that object is used, and that object
 * gets a cache of its own.
 * @example
 * render('Hi {{ name }}', { name: '<Ann>' }); // 'Hi &lt;Ann&gt;'
 */
export function render<V extends object = object>(
  template: string,
  ...rest: Partial<V> extends V
    ? [variables?: V | null, options?: Options]
    : [variables: V, options?: Options]
): string {
  if (typeof template !== 'string') throw new TypeError(NOT_A_STRING);
  const [variables, options] = rest;
  return templateFor(template, options)(variables);
}
