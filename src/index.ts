import { all } from './filters/entry.ts';
import { HTML } from './filters/html.ts';
import { table } from './filters/index.ts';
import { compiler, renderer } from './template.ts';

export type { Template } from './template.ts';
export type { Options } from './options.ts';
export {
  LiquidError,
  LiquidLimitError,
  LiquidRenderError,
  LiquidSyntaxError,
} from './errors.ts';
export { safe } from './escape.ts';
export type { SafeHtml } from './escape.ts';
export type { Filter } from './filters/index.ts';
export type { Limits } from './limits.ts';

const BUILTINS = /* @__PURE__ */ table(HTML, all);

/**
 * Parses `template` into a function that renders it. Throws
 * LiquidSyntaxError for a template that isn't valid, and LiquidLimitError
 * for one that is too long or nests too deeply. A filter called with the
 * wrong number of arguments throws LiquidRenderError only when its output
 * renders. The options are read once, here. compile() never caches:
 * render() does.
 * @example
 * const card = compile<{ name: string }>('<h2>{{ name }}</h2>');
 * card({ name: 'Mug' }); // '<h2>Mug</h2>'
 */
export const compile = /* @__PURE__ */ compiler(BUILTINS);

/**
 * Renders `template` with `variables`, HTML-escaping each output unless
 * `options.escape` is false. Up to 256 templates stay compiled, each under
 * up to 8 settings, until the cache fills and starts again empty; one longer
 * than 256,000 characters is compiled on every call. Options are checked on every call, and
 * templates are cached by the values of escape and limits, so a new options
 * object each call doesn't recompile. A filters object is read once, the
 * first time it is used, and gets a cache of its own, so a filters object
 * written inline in the call recompiles the template every time: build it
 * once and pass per-request data as variables.
 * @example
 * render('Hi {{ name }}', { name: '<Ann>' }); // 'Hi &lt;Ann&gt;'
 */
export const render = /* @__PURE__ */ renderer(BUILTINS);
