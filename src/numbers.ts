// Numbers as templates see them. An integer is a number when it is a safe
// integer, and a BigInt otherwise, so large values keep their digits. A float
// is any other number, or a WholeFloat.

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
export const toFloat = (value: number): number | WholeFloat =>
  Number.isInteger(value) ? new WholeFloat(value) : value;

const withPoint = (digits: string): string =>
  digits.includes('.') ? digits : `${digits}.0`;

/**
 * A float's text: shortest round-trip digits that always show a point, and
 * an exponent below 1e-4 or for whole values from 1e15.
 */
export function floatText(value: number): string {
  if (!Number.isFinite(value)) return String(value);
  const [digits, exponent] = value.toExponential().split('e');
  const power = Number(exponent);
  return power < -4 || (power > 14 && Number.isInteger(value))
    ? // The exponent has at least two digits.
      `${withPoint(digits)}e${exponent.replace(/\b\d$/, '0$&')}`
    : // String() drops the sign of -0.
      withPoint(Object.is(value, -0) ? '-0' : String(value));
}

/** A BigInt as a number when it is a safe integer. */
export const narrow = (digits: bigint): number | bigint => {
  const number = Number(digits);
  return Number.isSafeInteger(number) ? number : digits;
};

/** A whole number as an integer; + 0 turns -0 into 0. */
const exact = (value: number): number | bigint =>
  Number.isSafeInteger(value) ? value + 0 : BigInt(value);

/** A number's text: whole numbers print as integers, with every digit. */
export const numberText = (value: number): string =>
  Number.isInteger(value) ? String(exact(value)) : floatText(value);

/**
 * The integer `text` starts with, after any whitespace, or 0: `"12px"` is 12
 * and `"1_000"` is 1000.
 */
export function leadingInteger(text: string): number | bigint {
  const match = /^[\t-\r ]*([+-]?\d+(?:_\d+)*)/.exec(text);
  return match ? narrow(BigInt(match[1].replaceAll('_', ''))) : 0;
}

/**
 * `value` as a whole integer, or undefined when it isn't one. Strings must
 * hold nothing but the integer and surrounding whitespace; they may use
 * underscores between digits and a radix prefix: a leading 0 is octal, so
 * `"010"` is 8; 0x is hex, 0b is binary, 0o octal and 0d decimal.
 */
export function toInteger(value: unknown): number | bigint | undefined {
  if (typeof value === 'bigint') return narrow(value);
  if (typeof value === 'number') {
    return Number.isInteger(value) ? exact(value) : undefined;
  }
  if (typeof value !== 'string') return undefined;
  const match =
    /^[\t-\r ]*([+-]?)(0x[\da-f]+(?:_[\da-f]+)*|(?:0[bod]|0_?(?=\d))?\d+(?:_\d+)*)[\t-\r ]*$/i.exec(
      value
    );
  if (!match) return undefined;
  const [, sign, digits] = match;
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

/** `a + b`, exact for integers of any size. */
export function add(a: number | bigint, b: number | bigint): number | bigint {
  if (typeof a === 'number' && typeof b === 'number') {
    const sum = a + b;
    if (Number.isSafeInteger(sum)) return sum;
  }
  return narrow(BigInt(a) + BigInt(b));
}

/**
 * `value` as a number for arithmetic. A string holding only a decimal, such
 * as `"1.5"`, is a float; any other string is the integer it starts with.
 * Anything that isn't a number or string is 0.
 */
export function toNumber(value: unknown): number | bigint | WholeFloat {
  if (typeof value === 'number') {
    return Number.isInteger(value) ? exact(value) : value;
  }
  if (typeof value === 'bigint') return narrow(value);
  if (value instanceof WholeFloat) return value;
  if (typeof value !== 'string') return 0;
  return /^[\t-\r ]*-?\d+\.\d+[\t-\r ]*$/.test(value)
    ? toFloat(Number(value))
    : leadingInteger(value);
}
