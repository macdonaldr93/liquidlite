import { HTML } from './filters/html.ts';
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

/**
 * Parses `template` into a function that renders it, with only escape,
 * escape_once, h and raw built in: pass other filters, such as those from
 * `@bloombug/liquidlite/filters`, in `options.filters`. Throws
 * LiquidSyntaxError for a template that isn't valid, and LiquidLimitError
 * for one that is too long or nests too deeply. A filter called with the
 * wrong number of arguments throws LiquidRenderError only when its output
 * renders. The options are read once, here. compile() never caches:
 * render() does.
 * @example
 * import { upcase } from '@bloombug/liquidlite/filters';
 *
 * const card = compile<{ name: string }>('<h2>{{ name | upcase }}</h2>', {
 *   filters: { upcase },
 * });
 * card({ name: 'Mug' }); // '<h2>MUG</h2>'
 */
export const compile = /* @__PURE__ */ compiler(HTML);

/**
 * Renders `template` with `variables`, with only escape, escape_once, h and
 * raw built in, HTML-escaping each output unless `options.escape` is false.
 * Pass other filters in `options.filters`, as one object built once, such as
 * `{ ...strings, where }` from `@bloombug/liquidlite/filters`: a filters
 * object is read the first time it is used and gets a cache of its own, so
 * one written inline in the call recompiles the template every time. The 256
 * most recently used templates stay compiled, each under up to 8 settings;
 * one longer than 256,000 characters is compiled on every call.
 * @example
 * render('Hi {{ name }}', { name: '<Ann>' }); // 'Hi &lt;Ann&gt;'
 */
export const render = /* @__PURE__ */ renderer(HTML);
