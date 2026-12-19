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
  /** Loop passes per render, nested loops included. Default 100,000. */
  iterations: number;
  /**
   * The length of any one value created, the output included. Default
   * 10,000,000. Above MAX_LENGTH, Infinity included, it is MAX_LENGTH.
   */
  length: number;
  /** Work done per render, once its counting lands. Default 100,000,000. */
  work: number;
}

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
