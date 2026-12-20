import { limitFailure } from '../test/helpers.ts';
import {
  DEFAULT_LIMITS,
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
