import { meter, spend } from './limits.ts';

/** A safe integer number, or a BigInt, so large values keep their digits. */
export type Integer = number | bigint;

/** An arithmetic operator; / and % floor when both sides are integers. */
export type Operator = '+' | '-' | '*' | '/' | '%';

/**
 * A float whose value is whole, such as 2.0, which a JS number can't tell
 * from the integer 2. A boxed number, so arithmetic and ordering see its
 * value, though == between two of them compares identity.
 */
export class WholeFloat extends Number {
  override toString(): string {
    return floatText(this.valueOf());
  }
}

/** `value` as a float, marked when it is whole. */
export function toFloat(value: number): number | WholeFloat {
  return Number.isInteger(value) ? new WholeFloat(value) : value;
}

function withPoint(digits: string): string {
  return digits.includes('.') ? digits : `${digits}.0`;
}

function twoDigitExponent(exponent: string): string {
  return exponent.replace(/\b\d$/, '0$&');
}

/**
 * A float's text: shortest round-trip digits that always show a point, and
 * an exponent below 1e-4 or for whole values from 1e15.
 */
export function floatText(value: number): string {
  if (!Number.isFinite(value)) return String(value);
  const [digits, exponent] = value.toExponential().split('e');
  const power = Number(exponent);
  return power < -4 || (power > 14 && Number.isInteger(value))
    ? `${withPoint(digits)}e${twoDigitExponent(exponent)}`
    : // String() drops the sign of -0.
      withPoint(Object.is(value, -0) ? '-0' : String(value));
}

/** A BigInt as a number when it is a safe integer. */
export function narrow(digits: bigint): number | bigint {
  const number = Number(digits);
  return Number.isSafeInteger(number) ? number : digits;
}

/** A number's text: safe integers print as integers, the rest as floats. */
export function numberText(value: number): string {
  return Number.isSafeInteger(value) ? String(value) : floatText(value);
}

/**
 * Charges for turning `count` digits into a BigInt or back, before it starts.
 * Both slow faster than the digits grow, so long numbers cost more than their
 * length.
 */
function chargeDigits(count: number): void {
  spend(count > 1000 ? count + count ** 2 / 10_000 : count);
}

/** A BigInt's decimal text, charged for, as it is slow to build. */
export function bigText(value: bigint): string {
  chargeDigits(maxDigits(value));
  return String(value);
}

/** The integer `text` starts with, after any whitespace, or 0. */
export function leadingInteger(text: string): number | bigint {
  const match = /^[\t-\r ]*([+-]?\d+(?:_\d+)*)/.exec(text);
  if (!match) return 0;
  chargeDigits(match[1].length);
  return narrow(BigInt(match[1].replaceAll('_', '')));
}

/**
 * `value` as an integer, or undefined when it isn't one. Strings may have
 * whitespace, underscores and a radix prefix; a bare leading 0 is octal.
 */
export function toInteger(value: unknown): number | bigint | undefined {
  if (typeof value === 'bigint') {
    bitLength(value); // For the work it charges, as in toNumber().
    return narrow(value);
  }
  if (typeof value === 'number') {
    // + 0 turns -0 into 0: integers have no negative zero.
    return Number.isSafeInteger(value) ? value + 0 : undefined;
  }
  if (typeof value !== 'string') return undefined;
  const match =
    /^[\t-\r ]*([+-]?)(0x[\da-f]+(?:_[\da-f]+)*|(?:0[bod]|0_?)?\d+(?:_\d+)*)[\t-\r ]*$/i.exec(
      value
    );
  if (!match) return undefined;
  const [, sign, digits] = match;
  chargeDigits(digits.length);
  // BigInt reads 0x, 0b and 0o itself.
  const text = digits
    .replaceAll('_', '')
    .replace(/^0(?=\d)/, '0o')
    .replace(/^0d/i, '');
  try {
    const magnitude = BigInt(text);
    return narrow(sign === '-' ? -magnitude : magnitude);
  } catch {
    // A digit outside the radix.
    return undefined;
  }
}

/**
 * `a op b` for two numbers or two BigInts, with / and % floored. The same
 * operators serve both types, floats included; the casts only satisfy
 * TypeScript.
 */
export function operate<T extends number | bigint>(
  a: T,
  b: T,
  op: Operator
): T {
  const x = a as number;
  const y = b as number;
  if (op === '+') return (x + y) as T;
  if (op === '-') return (x - y) as T;
  if (op === '*') return (x * y) as T;
  const remainder = x % y;
  const modulo =
    remainder != 0 && remainder < 0 !== y < 0 ? remainder + y : remainder;
  return (op === '%' ? modulo : (x - modulo) / y) as T;
}

/**
 * `a op b`, exact for integers of any size: numbers while the result is a
 * safe integer, BigInts past that. `b` must not be 0 for / and %.
 */
export function calculate(a: Integer, b: Integer, op: Operator): Integer {
  if (typeof a === 'number' && typeof b === 'number') {
    const result = operate(a, b, op);
    if (Number.isSafeInteger(result)) return result;
  }
  return narrow(operate(BigInt(a), BigInt(b), op));
}

/** `digits` × 10^-`scale`, exactly. Zero keeps its sign, as floats do. */
export class Decimal {
  declare readonly digits: Integer;
  declare readonly scale: number;

  constructor(digits: Integer, scale: number) {
    this.digits = digits;
    this.scale = scale;
  }
}

/**
 * Charges for building 10^`exponent` and dividing or multiplying `value` by
 * it, before either starts, at four units per pair of 64-bit words, as
 * arithmetic is charged. Below 10^16 neither is a BigInt, and both are quick.
 */
export function chargePower(value: Integer, exponent: number): void {
  // A 64-bit word holds more than 19 digits.
  if (exponent > 15) {
    spend(4 * ((bitLength(value) >> 6) + 1) * (Math.floor(exponent / 19) + 1));
  }
}

/** 10^`exponent`, a BigInt once past the safe integers. */
export function pow10(exponent: number): Integer {
  return exponent < 16 ? 10 ** exponent : 10n ** BigInt(exponent);
}

const LOG10_2 = Math.log10(2);

// Bit counts times log10(2) carry rounding error; this margin covers it at
// any length a string can have. It only ever widens the bounds.
const MARGIN = 1e-6;

/**
 * The number of bits in `value`'s magnitude. Decimal text of a long BigInt
 * is far slower to build than hex, so digit counts start from this. Building
 * the hex costs one unit of work per 64-bit word.
 */
export function bitLength(value: Integer): number {
  const hex = (value < 0 ? -value : value).toString(16);
  meter.workSpent += hex.length >> 4;
  return (hex.length - 1) * 4 + 32 - Math.clz32(parseInt(hex[0], 16));
}

/** At least as many as `value`'s decimal digits, and close to it. */
export function maxDigits(value: Integer): number {
  return Math.floor(bitLength(value) * LOG10_2 + MARGIN) + 1;
}

const LOG2_10 = Math.log2(10);

/** Magnitudes to compare against for a digit count. */
interface Bounds {
  digits: number;
  /** A power of two at most 10^digits: anything below it is shorter. */
  below: bigint;
  /** A power of two above 10^digits: anything from it up is longer. */
  above: bigint;
  /** 10^digits, built only when a value falls between the two. */
  power?: bigint;
}

// Kept because the count is usually the length limit, which stays the same
// from one call to the next. Powers of two are quick to build, and BigInts of
// different lengths compare without reading their digits.
let bounds: Bounds = { digits: 0, below: 1n, above: 1n };

/** Whether `value` has more than `count` decimal digits. */
export function hasMoreDigits(value: bigint, count: number): boolean {
  const magnitude = value < 0n ? -value : value;
  if (bounds.digits !== count) {
    const bits = count * LOG2_10;
    // No BigInt holds 2^30 bits, nor can its bounds be built.
    if (bits >= 2 ** 30) return false;
    bounds = {
      digits: count,
      below: 1n << BigInt(Math.max(Math.floor(bits - MARGIN), 0)),
      above: 1n << BigInt(Math.ceil(bits + MARGIN)),
    };
  }
  if (magnitude < bounds.below) return false;
  if (magnitude >= bounds.above) return true;
  bounds.power ??= 10n ** BigInt(count);
  return magnitude >= bounds.power;
}

/** `decimal`'s digits at scale `to`, which is at least its own. */
function rescale({ digits, scale }: Decimal, to: number): Integer {
  return calculate(digits, pow10(to - scale), '*');
}

/**
 * `a op b`, exact except that / stops after about 40 significant digits,
 * more than a float can hold. Zero results take the sign floats would give
 * them, and `b` must not be 0 for / and %.
 */
export function decimalMath(a: Decimal, b: Decimal, op: Operator): Decimal {
  if (op === '*') {
    return new Decimal(calculate(a.digits, b.digits, '*'), a.scale + b.scale);
  }
  if (op === '/') {
    const extra = Math.max(40 - maxDigits(a.digits) + maxDigits(b.digits), 0);
    return new Decimal(
      calculate(rescale(a, a.scale + extra), b.digits, '/'),
      a.scale + extra - b.scale
    );
  }
  const scale = Math.max(a.scale, b.scale);
  const digits = calculate(rescale(a, scale), rescale(b, scale), op);
  // A floored modulo of zero is positive zero, unless -0 was divided.
  const zero = Object.is(a.digits, -0) ? -0 : 0;
  return new Decimal(op === '%' && digits == 0 ? zero : digits, scale);
}

/** The float nearest to `decimal`. */
export function floatOf({ digits, scale }: Decimal): number {
  if (typeof digits === 'bigint') {
    return digits < 0n ? -bigFloat(-digits, scale) : bigFloat(digits, scale);
  }
  // String() drops the sign of -0.
  return Object.is(digits, -0) ? -0 : Number(`${digits}e${-scale}`);
}

/**
 * The float nearest to `magnitude` × 10^-`scale`, worked out in binary,
 * since decimal text of a long BigInt is slow to build.
 */
function bigFloat(magnitude: bigint, scale: number): number {
  if (scale <= 0) {
    // A BigInt is at least 1, so past 10^308 the float is Infinity.
    return -scale > 308 ? Infinity : Number(magnitude * 10n ** BigInt(-scale));
  }
  const excess = scale - maxDigits(magnitude);
  // Below the smallest float.
  if (excess > 330) return 0;
  // A result this small may be subnormal, which the binary rounding below
  // would round twice.
  if (excess > 300) return Number(`${magnitude}e${-scale}`);
  chargePower(magnitude, scale);
  const divisor = 10n ** BigInt(scale);
  // Enough bits that the quotient holds more than a float's 53, plus a
  // sticky low bit for any remainder, so Number() rounds once, correctly.
  const shift = Math.max(bitLength(divisor) - bitLength(magnitude) + 64, 0);
  const scaled = magnitude << BigInt(shift);
  const quotient = scaled / divisor;
  const sticky = quotient * divisor === scaled ? 0n : 1n;
  return Number(quotient | sticky) * 2 ** -shift;
}

/** A decimal's text, such as `-1.5e-7` or `12.50`, as a Decimal. */
function parseDecimal(text: string): Decimal {
  const [, whole, fraction = '', exponent = '0'] =
    /^(-?\d+)(?:\.(\d+))?(?:e(.+))?$/.exec(text) ?? [];
  const digits = `${whole}${fraction}`;
  chargeDigits(digits.length);
  const number = Number(digits);
  return new Decimal(
    Number.isSafeInteger(number) ? number : BigInt(digits),
    fraction.length - Number(exponent)
  );
}

/** A float as the decimal it prints as, or itself when it isn't finite. */
function floatDecimal(value: number): Decimal | number {
  return Number.isFinite(value)
    ? parseDecimal(Object.is(value, -0) ? '-0' : value.toExponential())
    : value;
}

/**
 * `value` as an operand: an integer, a Decimal of a float's printed digits,
 * or NaN or ±Infinity. A string is a decimal only when it holds nothing else,
 * otherwise the integer it starts with; anything else is 0.
 */
export function toNumber(value: unknown): Integer | Decimal {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) ? value + 0 : floatDecimal(value);
  }
  if (typeof value === 'bigint') {
    // Called for the work it charges: anything done with a BigInt takes time
    // in its size.
    bitLength(value);
    return narrow(value);
  }
  if (value instanceof WholeFloat) return floatDecimal(value.valueOf());
  if (typeof value !== 'string') return 0;
  return /^[\t-\r ]*-?\d+\.\d+[\t-\r ]*$/.test(value)
    ? parseDecimal(value.trim())
    : leadingInteger(value);
}
