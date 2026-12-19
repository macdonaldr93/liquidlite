// Integers read from template values. Each comes back as a number when it is
// a safe integer, and as a BigInt otherwise, so large values keep their
// digits.

/** A BigInt as a number when it is a safe integer. */
export const narrow = (digits: bigint): number | bigint => {
  const number = Number(digits);
  return Number.isSafeInteger(number) ? number : digits;
};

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
    return Number.isInteger(value) ? value + 0 : undefined;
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
export const add = (a: number | bigint, b: number | bigint): number | bigint =>
  typeof a === 'number' && typeof b === 'number'
    ? a + b
    : narrow(BigInt(a) + BigInt(b));
