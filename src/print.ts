import { isOwnError, LiquidLimitError, LiquidRenderError } from './errors.ts';
import { unwrapSafe } from './escape.ts';
import { isTooLong, limits, meter, position } from './limits.ts';
import {
  convert,
  isHash,
  newWalk,
  scalarText,
  type Walk,
  walkInto,
} from './values.ts';

function inspect(value: unknown, walk: Walk): string {
  // A safe value inspects as the string it stands for.
  value = convert(unwrapSafe(value));
  if (value == null) return 'nil';
  if (typeof value === 'string') return inspectString(value);
  const list = Array.isArray(value);
  if (!list && !isHash(value)) return scalarText(value);
  const items = walkInto(walk, value);
  if (!items) return list ? '[...]' : '{...}';
  const text = list
    ? `[${joinInspected(items, (item) => inspect(item, walk))}]`
    : `{${joinInspected(
        items as [unknown, unknown][],
        ([key, item]) => `${inspect(key, walk)}=>${inspect(item, walk)}`
      )}}`;
  walk.seen.pop();
  return text;
}

/**
 * Checked as it grows: short strings repeated many times would otherwise
 * build text far past the limit before anything measured it.
 */
function joinInspected<T>(items: T[], inspectItem: (item: T) => string) {
  let text = '';
  for (const [index, item] of items.entries()) {
    text += (index === 0 ? '' : ', ') + inspectItem(item);
    if (isTooLong(text)) {
      throw new LiquidLimitError('length', limits.length, position);
    }
  }
  return text;
}

/**
 * Quotes, controls and line separators get escapes, and #{, #$ and #@ a
 * backslash, so the text can't read as interpolation.
 */
function inspectString(text: string): string {
  if (isTooLong(text)) {
    throw new LiquidLimitError('length', limits.length, position);
  }
  return `"${text.replace(
    // eslint-disable-next-line no-control-regex -- they are what it escapes
    /["\\\x00-\x1f\x7f-\x9f\u2028\u2029]|#(?=[{$@])/g,
    (c) => {
      const named = '"\\#\x07\b\t\n\v\f\r\x1b'.indexOf(c);
      return named === -1
        ? `\\u${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`
        : `\\${'"\\#abtnvfre'[named]}`;
    }
  )}"`;
}

/** Rewrites the text of one item that isn't an array, given the item. */
type Each = (item: unknown, text: string) => string;

/**
 * `flat` spreads arrays into the text; otherwise arrays print in inspect
 * form. `walk` holds the arrays being spread.
 */
export function stringify(
  value: unknown,
  flat: boolean,
  walk?: Walk,
  each?: Each
): string {
  let text: string;
  if (typeof value === 'string') {
    text = value;
  } else {
    const converted = convert(value);
    if (flat && Array.isArray(converted)) {
      return spreadArray(converted, walk ?? newWalk(), each);
    }
    text =
      converted == null
        ? ''
        : !Array.isArray(converted) && !isHash(converted)
          ? scalarText(converted)
          : inspect(converted, newWalk());
    // Inspect form is built piece by piece, so the text it makes costs too.
    meter.workSpent += text.length;
  }
  return each ? each(value, text) : text;
}

function spreadArray(list: unknown[], walk: Walk, each?: Each): string {
  if (!walkInto(walk, list)) {
    throw new LiquidRenderError('Array contains itself', position);
  }
  let text = '';
  for (const element of list) {
    text += stringify(element, true, walk, each);
    // Checked as it grows, so joining fails cleanly before it passes the
    // longest string the engine can hold.
    if (isTooLong(text)) {
      throw new LiquidLimitError('length', limits.length, position);
    }
  }
  walk.seen.pop();
  return text;
}

function print(value: unknown, flat: boolean, each?: Each): string {
  if (typeof value === 'string' && !each) return value;
  try {
    return stringify(value, flat, undefined, each);
  } catch (cause) {
    throw isOwnError(cause)
      ? cause
      : new LiquidRenderError('Printing failed', position, {
          cause,
        });
  }
}

/**
 * The text of a value inside other text, as `contains` and filters see it:
 * nil is '', and arrays and hashes print in inspect form, such as
 * `[1, "a"]` and `{"k"=>nil}`.
 */
export function toText(value: unknown): string {
  return print(value, false);
}

/**
 * The text `{{ }}` prints for a value: as toText(), except that arrays are
 * flattened and joined with nothing. `each` rewrites the text of the value,
 * or of each item a flattened array holds.
 */
export function toOutput(value: unknown, each?: Each): string {
  return print(value, true, each);
}
