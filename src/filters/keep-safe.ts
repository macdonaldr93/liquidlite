import { LiquidLimitError } from '../errors.ts';
import { escapeHtml, isSafe, safe, unwrapSafe } from '../escape.ts';
import type { Expr } from '../expression.ts';
import { limits, meter, position } from '../limits.ts';
import { WholeFloat } from '../numbers.ts';
import type { Call } from '../parse.ts';
import {
  argumentsOf,
  chargeRead,
  evaluate,
  keepSafeWith,
  type Context,
} from '../render.ts';
import { Range } from '../values.ts';
import { join } from './array.ts';
import { builtin, type Filter } from './index.ts';

function keepSafe(value: unknown): unknown {
  return typeof value === 'string'
    ? safe(value)
    : Array.isArray(value)
      ? value.map((item: unknown) =>
          typeof item === 'string' ? safe(item) : item
        )
      : value;
}

/**
 * Whether printing `value` could give HTML that no one escaped: text, or an
 * array, hash or host object, which can hold text. A whole float or a range
 * prints only digits.
 */
function mayHoldHtml(value: unknown): boolean {
  return (
    typeof value === 'string' ||
    (typeof value === 'object' &&
      value !== null &&
      !(value instanceof WholeFloat) &&
      !(value instanceof Range))
  );
}

/**
 * The items of an array join is given, or undefined for anything else. They
 * are read once, so a getter can't give a safe item when they are checked
 * and another when they are joined.
 */
function joinItems(input: unknown): unknown[] | undefined {
  if (!Array.isArray(input)) return undefined;
  if (input.length > limits.length) {
    throw new LiquidLimitError('length', limits.length, position);
  }
  return Array.from(input as unknown[]);
}

const SAFE = 1;
const DATA = 2;

/**
 * SAFE for a safe value, DATA for an array, hash or host object, which may
 * hold text no one escaped, and 0 for anything else.
 */
function htmlFlags(value: unknown): number {
  if (isSafe(value)) return SAFE;
  return typeof value !== 'string' && mayHoldHtml(value) ? DATA : 0;
}

function flagsOf(values: readonly unknown[]): number {
  let flags = 0;
  for (const value of values) flags |= htmlFlags(value);
  return flags;
}

/** A value as HTML: text is escaped, and a safe value is its HTML. */
function toHtml(value: unknown): unknown {
  if (isSafe(value)) return value.html;
  return typeof value === 'string' ? escapeHtml(value) : value;
}

/**
 * See ESCAPING. The input and arguments are all HTML or all text: HTML when a
 * safe value is among them and no data is, so the result is HTML too.
 */
function applyKeepingSafe(
  call: Call,
  input: unknown,
  context: Context
): unknown {
  const { fn, args, keywords } = call;
  const items = fn === join ? joinItems(input) : undefined;
  if (items !== undefined || keywords || args.length > 1) {
    return applyAsOneKind(
      call,
      items ?? input,
      argumentsOf(call, evaluateCharged, context)
    );
  }
  // The common calls skip building arrays.
  if (args.length === 0) {
    return isSafe(input) ? applyAsOneKind(call, input, []) : fn(input);
  }
  const arg = evaluate(args[0], context) ?? null;
  if (!isSafe(arg) && !isSafe(input)) return fn(input, chargeRead(arg));
  chargeRead(unwrapSafe(arg));
  return applyAsOneKind(call, input, [arg]);
}

/** A safe argument's text is read too, as chargeRead charges for text. */
function evaluateCharged(expr: Expr, context: Context): unknown {
  const value = evaluate(expr, context);
  if (isSafe(value)) meter.workSpent += value.html.length;
  return value;
}

/** `input` is join's items when an array, and keywords come last. */
function applyAsOneKind(
  call: Call,
  input: unknown,
  values: unknown[]
): unknown {
  const items = call.fn === join && Array.isArray(input) ? input : undefined;
  const options = call.keywords
    ? (values.pop() as Record<string, unknown>)
    : undefined;
  const flags =
    (items ? flagsOf(items) : htmlFlags(input)) |
    flagsOf(values) |
    (options ? flagsOf(Object.values(options)) : 0);
  if ((flags & SAFE) === 0) {
    if (options) values.push(options);
    return call.fn(input, ...values);
  }
  const asHtml = flags === SAFE;
  const convert = asHtml ? toHtml : unwrapSafe;
  const converted = values.map(convert);
  if (options) {
    for (const name in options) options[name] = convert(options[name]);
    converted.push(options);
  }
  const first = items ? (asHtml ? items.map(toHtml) : items) : convert(input);
  const result = call.fn(first, ...converted);
  return asHtml ? keepSafe(result) : result;
}

/**
 * Marks `fn` as a built-in, as builtin() does, whose result stays safe when
 * its input is: see ESCAPING.
 */
export function keepingSafe(
  fn: Parameters<typeof builtin>[0],
  arity?: number
): Filter {
  keepSafeWith(applyKeepingSafe);
  return builtin(fn, arity);
}
