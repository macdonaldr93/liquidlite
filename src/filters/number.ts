import {
  bitLength,
  calculate,
  chargePower,
  Decimal,
  decimalMath,
  floatOf,
  maxDigits,
  narrow,
  operate,
  pow10,
  toFloat,
  toNumber,
  type Integer,
  type Operator,
} from '../numbers.ts';
import { LiquidRenderError } from '../errors.ts';
import { meter, position, spend } from '../limits.ts';

type Operand = ReturnType<typeof toNumber>;

/** NaN or ±Infinity, which do their arithmetic as floats. */
function isNonFinite(value: Operand): value is number {
  return typeof value === 'number' && !Number.isFinite(value);
}

function isInteger(value: Operand): value is Integer {
  return !(value instanceof Decimal) && !isNonFinite(value);
}

function isZero(value: Operand): boolean {
  return value instanceof Decimal ? value.digits == 0 : value === 0;
}

function asDecimal(value: Integer | Decimal): Decimal {
  return value instanceof Decimal ? value : new Decimal(value, 0);
}

function asFloat(value: Operand): number {
  return value instanceof Decimal ? floatOf(value) : Number(value);
}

/** What a filter returns for `value`: a Decimal becomes a float. */
function asResult(value: Operand): unknown {
  return value instanceof Decimal ? toFloat(floatOf(value)) : value;
}

const DIVIDED_BY_ZERO = 'Divided by 0';

const NOT_FINITE = "Can't round Infinity or NaN";

/** An operand's size in 64-bit words. */
function words(value: Operand): number {
  const digits = value instanceof Decimal ? value.digits : value;
  return typeof digits === 'bigint' ? (bitLength(digits) >> 6) + 1 : 1;
}

/**
 * What `a op b` costs. Multiplying and dividing BigInts takes time that
 * grows with both sizes, so repeated squaring can't run unbounded. Measured,
 * a word of BigInt arithmetic takes about four item reads.
 */
function mathCost(a: Operand, b: Operand, op: Operator): number {
  const x = words(a);
  const y = words(b);
  return 4 * (op === '+' || op === '-' ? x + y : x * y);
}

/**
 * `input op operand`. Integers stay integers; a float on either side makes a
 * float, worked out on decimals so 0.1 plus 0.2 is 0.3.
 */
function arithmetic(input: unknown, operand: unknown, op: Operator): unknown {
  const a = toNumber(input);
  const b = toNumber(operand);
  // Checked first, so one huge product fails before it is worked out.
  spend(mathCost(a, b, op));
  if (op === '%' && isZero(b)) {
    throw new LiquidRenderError(DIVIDED_BY_ZERO, position);
  }
  if (isInteger(a) && isInteger(b)) {
    if (op === '/' && b === 0) {
      throw new LiquidRenderError(DIVIDED_BY_ZERO, position);
    }
    return calculate(a, b, op);
  }
  // These have no exact form, so they follow the float rules: dividing by
  // zero gives ±Infinity or NaN, and zero keeps its sign.
  if (
    isNonFinite(a) ||
    isNonFinite(b) ||
    (op === '/' && (isZero(a) || isZero(b)))
  ) {
    const x = asFloat(a);
    const y = asFloat(b);
    return toFloat(op === '/' ? x / y : operate(x, y, op));
  }
  return asResult(decimalMath(asDecimal(a), asDecimal(b), op));
}

export function plus(input: unknown, operand: unknown): unknown {
  return arithmetic(input, operand, '+');
}

export function minus(input: unknown, operand: unknown): unknown {
  return arithmetic(input, operand, '-');
}

export function times(input: unknown, operand: unknown): unknown {
  return arithmetic(input, operand, '*');
}

/** `input` divided by `operand`, floored when both are integers. */
export function dividedBy(input: unknown, operand: unknown): unknown {
  return arithmetic(input, operand, '/');
}

/** The floored remainder of `input` divided by `operand`. */
export function modulo(input: unknown, operand: unknown): unknown {
  return arithmetic(input, operand, '%');
}

/** `digits` as an integer, given `scale` of zero or less. */
function decimalInteger({ digits, scale }: Decimal): Integer {
  if (digits == 0) return 0;
  chargePower(digits, -scale);
  return calculate(digits, pow10(-scale), '*');
}

/** `decimal` rounded half away from zero to `places` decimal places. */
function roundDecimal(decimal: Decimal, places: number): Decimal {
  const { digits, scale } = decimal;
  const shift = scale - places;
  if (shift <= 0) return decimal;
  const negative = digits < 0 || Object.is(digits, -0);
  // Past every digit the result is zero, which also keeps a huge negative
  // `places` from building 10^shift.
  if (shift > maxDigits(digits)) {
    return new Decimal(negative ? -0 : 0, places);
  }
  chargePower(digits, shift);
  const unit = 10n ** BigInt(shift);
  const magnitude = narrow(
    (BigInt(absolute(digits)) * 2n + unit) / (unit * 2n)
  );
  // -0 for a negative input that rounds to zero, as floats give.
  return new Decimal(
    negative ? (magnitude === 0 ? -0 : -magnitude) : magnitude,
    places
  );
}

/** Places must fit in a signed 32-bit integer. */
const MAX_PLACES = 2 ** 31;

function placesOf(places: unknown): number {
  const value = toNumber(places);
  if (isNonFinite(value)) throw new LiquidRenderError(NOT_FINITE, position);
  const count = Math.trunc(asFloat(value));
  if (count < -MAX_PLACES || count >= MAX_PLACES) {
    throw new LiquidRenderError(
      `Decimal places must be from ${-MAX_PLACES} to ${MAX_PLACES - 1}`,
      position
    );
  }
  return count;
}

/** `input` rounded half away from zero to `places` decimal places. */
export function round(input: unknown, places: unknown = 0): unknown {
  const value = toNumber(input);
  const count = placesOf(places);
  if (isNonFinite(value)) {
    if (count > 0) return value;
    throw new LiquidRenderError(NOT_FINITE, position);
  }
  const rounded = roundDecimal(asDecimal(value), count);
  return value instanceof Decimal && count > 0
    ? asResult(rounded)
    : decimalInteger(rounded);
}

function toWhole(input: unknown, ceiling: boolean): Integer {
  const value = toNumber(input);
  if (isNonFinite(value)) throw new LiquidRenderError(NOT_FINITE, position);
  if (!(value instanceof Decimal)) return value;
  const { digits, scale } = value;
  if (scale <= 0) return decimalInteger(value);
  chargePower(digits, scale);
  const unit = pow10(scale);
  return ceiling
    ? -calculate(-digits, unit, '/')
    : calculate(digits, unit, '/');
}

export function floor(input: unknown): Integer {
  return toWhole(input, false);
}

export function ceil(input: unknown): Integer {
  return toWhole(input, true);
}

function absolute(value: Integer): Integer {
  return typeof value === 'bigint'
    ? value < 0n
      ? -value
      : value
    : Math.abs(value);
}

export function abs(input: unknown): unknown {
  const value = toNumber(input);
  return value instanceof Decimal
    ? asResult(new Decimal(absolute(value.digits), value.scale))
    : absolute(value);
}

// Any finite operand orders as 0 against a non-finite one: a BigInt too
// big for a float would otherwise round to Infinity and tie with it.
function orderOf(value: Operand): number {
  return isNonFinite(value) ? value : 0;
}

function greater(a: Operand, b: Operand): boolean {
  return isNonFinite(a) || isNonFinite(b)
    ? orderOf(a) > orderOf(b)
    : decimalMath(asDecimal(a), asDecimal(b), '-').digits > 0;
}

/** `input`, or `minimum` when that is greater. */
export function atLeast(input: unknown, minimum: unknown): unknown {
  const value = toNumber(input);
  const bound = toNumber(minimum);
  return asResult(greater(bound, value) ? bound : value);
}

/** `input`, or `maximum` when that is less. */
export function atMost(input: unknown, maximum: unknown): unknown {
  const value = toNumber(input);
  const bound = toNumber(maximum);
  return asResult(greater(value, bound) ? bound : value);
}

function add(a: Operand, b: Operand): Operand {
  meter.workSpent += mathCost(a, b, '+');
  return isInteger(a) && isInteger(b)
    ? calculate(a, b, '+')
    : isNonFinite(a) || isNonFinite(b)
      ? asFloat(a) + asFloat(b)
      : decimalMath(asDecimal(a), asDecimal(b), '+');
}

/**
 * The sum of `values` as numbers. A float makes the result a float, but the
 * sum stays exact until the end, so 0.1 and 0.2 make 0.3.
 */
export function total(values: unknown[]): unknown {
  return asResult(
    values.reduce<Operand>((sum, value) => add(sum, toNumber(value)), 0)
  );
}
