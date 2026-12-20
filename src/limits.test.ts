import { limitFailure, withLength } from '../test/helpers.ts';
import {
  DEFAULT_LIMITS,
  hasTooManyDigits,
  meter,
  position,
  spend,
  withLimits,
} from './limits.ts';

describe('spend()', () => {
  function underWork(work: number, run: () => void) {
    withLimits({ ...DEFAULT_LIMITS, work }, run, true);
  }

  it('lets a render spend exactly its work limit', () => {
    underWork(10, () => {
      spend(10);
      expect(meter.workSpent).toBe(10);
    });
  });

  it('throws once the work passes the limit, at the position rendering is at', () => {
    const error = limitFailure(() => {
      underWork(10, () => {
        position.line = 3;
        position.column = 7;
        spend(11);
      });
    });
    expect(error).toMatchObject({ limit: 'work', max: 10, line: 3, column: 7 });
  });
});

describe('hasTooManyDigits()', () => {
  it.each([1, 5, 20, 100, 1000])(
    'counts the decimal digits of BigInts, given a limit of %d',
    (length) => {
      withLength(length, () => {
        const largest = 10n ** BigInt(length) - 1n;
        expect(hasTooManyDigits(largest)).toBe(false);
        expect(hasTooManyDigits(largest + 1n)).toBe(true);
        // The sign isn't a digit.
        expect(hasTooManyDigits(-largest)).toBe(false);
        expect(hasTooManyDigits(-largest - 1n)).toBe(true);
      });
    }
  );
});
