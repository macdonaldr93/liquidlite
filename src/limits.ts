/**
 * Limits on a template's parsing and rendering. Each but depth may be
 * Infinity.
 * @example
 * render(template, variables, { limits: { depth: 20, length: 100_000 } });
 */
export interface Limits {
  /**
   * Block nesting when parsing; data nesting when printing or comparing.
   * Default 100, from 1 to 1000.
   */
  depth: number;
  /**
   * Loop passes per render, nested loops and renders started inside it
   * included. Default 100,000.
   */
  iterations: number;
  /**
   * The length of any one value created, the output included, and the
   * number of array items filters make in one render. Default 10,000,000.
   * A value above 2^29 - 24, the longest string the engine can hold,
   * Infinity included, becomes that. Also caps the template's own length.
   */
  length: number;
  /**
   * Work per render. Each output, condition tested, loop pass and filter
   * call costs one unit, plus one per character, item or key it reads or
   * makes; listing a wide object's keys, and arithmetic on very large
   * numbers, cost more. A render started inside another counts toward both.
   * Default 100,000,000.
   */
  work: number;
}

/**
 * Work and loop passes spent so far, and the totals at which the running
 * renders stop. A render started inside another keeps adding to the same
 * counts, so it can't spend more than the outer one has left.
 *
 * Reads and comparisons only add to `workSpent`, which stays cheap; the next
 * output, branch, pass, filter call or comparison checks it. Until then the
 * work is held back by the length limit, which caps any one operation.
 */
export const meter = {
  workSpent: 0,
  workCeiling: Infinity,
  passes: 0,
  passCeiling: Infinity,
  /** The work limit `workCeiling` came from, which errors report. */
  workLimit: Infinity,
};

/** The longest string the engine can hold. */
export const MAX_LENGTH = 2 ** 29 - 24;

export const DEFAULT_LIMITS: Readonly<Limits> = Object.freeze({
  depth: 100,
  iterations: 100_000,
  length: 10_000_000,
  work: 100_000_000,
});

/**
 * The limits of the template being parsed or rendered. Each template brings
 * its own, so this is swapped rather than changed.
 */
export let limits = DEFAULT_LIMITS;

/** Puts `next` in force and returns the limits it replaces. */
export function swapLimits(next: Readonly<Limits>): Readonly<Limits> {
  const previous = limits;
  limits = next;
  return previous;
}

/**
 * Runs `run` under `next`, then puts back the limits it replaced, however
 * `run` ends. A template can render another from inside a filter, so each
 * restores what was there before it.
 */
export function withLimits<T>(next: Readonly<Limits>, run: () => T): T {
  const previous = swapLimits(next);
  try {
    return run();
  } finally {
    limits = previous;
  }
}
