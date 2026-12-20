import { LiquidLimitError } from '../errors.ts';
import { entity, escapeHtml, isSafe } from '../escape.ts';
import { isTooLong, limits, position } from '../limits.ts';
import { toText } from '../print.ts';
import { builtin, table } from './index.ts';

// The test() regex has no g flag, because a global regex carries lastIndex
// from one test() call to the next.
const UNESCAPED = /["'<>]|&(?![a-z]+;|#\d+;)/i;
const UNESCAPED_ALL = /["'<>]|&(?![a-z]+;|#\d+;)/gi;

/** The escape filter: nil stays nil, and a safe value is returned as it is. */
export function escape(input: unknown): unknown {
  return input == null || isSafe(input) ? input : escapeHtml(toText(input));
}

/**
 * The escape_once filter: as escape, but entities already present stay, and
 * nil becomes ''.
 */
export function escapeOnce(input: unknown): unknown {
  if (isSafe(input)) return input;
  const text = toText(input);
  if (isTooLong(text)) {
    throw new LiquidLimitError('length', limits.length, position);
  }
  return UNESCAPED.test(text) ? text.replace(UNESCAPED_ALL, entity) : text;
}

/** The raw filter: its input, which the output then prints unescaped. */
export function raw(input: unknown): unknown {
  return input;
}

const escapeFilter = /* @__PURE__ */ builtin(escape);

/** The filters every entry has built in. */
export const HTML = /* @__PURE__ */ table({
  escape: escapeFilter,
  escape_once: /* @__PURE__ */ builtin(escapeOnce),
  h: escapeFilter,
  raw: /* @__PURE__ */ builtin(raw),
});
