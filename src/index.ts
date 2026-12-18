import type { SafeHtml as Html } from './escape.ts';

export { compile, render } from './template.ts';
export type { Template } from './template.ts';
export type { Options } from './options.ts';
export {
  LiquidError,
  LiquidLimitError,
  LiquidRenderError,
  LiquidSyntaxError,
} from './errors.ts';
export { safe } from './escape.ts';
export type { Filter } from './filters/index.ts';
export type { Limits } from './limits.ts';

/** HTML from safe(). It prints without escaping. */
export type SafeHtml = Html;
