import { LiquidLimitError } from './errors.ts';
import { hasMoreDigits } from './numbers.ts';

/**
 * Limits on a template's parsing and rendering. Each but depth may be
 * Infinity.
 * @example
 * render(template, variables, { limits: { depth: 20, length: 100_000 } });
 */
export interface Limits {
  /**
   * Block nesting when parsing; data nesting when printing or comparing.
   * Default 100, from 1 to 1000. Brackets and parentheses in one expression
   * nest at most 100 deep whatever it is, since parsing them recurses.
   */
  depth: number;
  /**
   * Loop passes per render, nested loops and renders started inside it
   * included. Default 100,000.
   */
  iterations: number;
  /**
   * Caps, each on its own: the length of any one string created, the
   * output included; the array items filters make in one render; the items
   * one walk of nested arrays and hashes reads; the digits of an integer;
   * and the template's own length. Default 10,000,000. A value above
   * 2^29 - 24, the longest string V8 can hold, Infinity included, becomes
   * that.
   */
  length: number;
  /**
   * Work per render. Each output, condition tested and filter call costs
   * one unit, plus one per character, item or key it reads or makes, and
   * each loop pass one unit for its loop and one for each loop around it;
   * listing a wide object's keys, and arithmetic on very large numbers,
   * cost more. A render started inside another counts toward both.
   * Default 100,000,000.
   */
  work: number;
}

/**
 * Work and loop passes spent so far, and the totals at which the running
 * renders stop. A render started inside another keeps adding to the same
 * counts, so it can't spend more than the outer one has left.
 *
 * Most reads only add to `workSpent`, which stays cheap; the next operand,
 * key, argument, filter call, output, branch or pass checks it. Until then
 * the work is held back by the length limit, which caps any one read. Steps
 * that can take far longer, such as reading long digits, check as they charge.
 */
export const meter = {
  workSpent: 0,
  workCeiling: Infinity,
  passes: 0,
  passCeiling: Infinity,
  /** The work limit `workCeiling` came from, which errors report. */
  workLimit: Infinity,
  /** The iterations limit `passCeiling` came from, which errors report. */
  passLimit: Infinity,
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
 * Where rendering is: the renderer sets it before each tag or output, so
 * errors raised deeper down point at it.
 */
export const position = { line: 1, column: 1 };

/**
 * Items made so far this render: the parts split makes and the elements of
 * each new array an array filter returns. They count against the length
 * limit, as each costs memory however short it is, and an assign can keep
 * every one. Items only read aren't counted.
 */
export const itemUsage = { items: 0 };

/** Adds `count` items, giving whether they pass the length limit. */
export function addItems(count: number): boolean {
  return (itemUsage.items += count) > limits.length;
}

/** Adds `cost` to the work spent, throwing once it passes the work limit. */
export function spend(cost: number): void {
  if ((meter.workSpent += cost) > meter.workCeiling) {
    throw new LiquidLimitError('work', meter.workLimit, position);
  }
}

/**
 * Whether `text` is too long to rewrite. Escaping can grow text several times
 * over, and growing a long enough string aborts the engine rather than
 * throwing.
 */
export function isTooLong(text: string): boolean {
  return text.length > limits.length;
}

/** Whether `value` has more digits than the length limit allows. */
export function hasTooManyDigits(value: bigint): boolean {
  return hasMoreDigits(value, limits.length);
}

/** How many renders are running, counting those started inside another. */
let rendersRunning = 0;

/**
 * Runs `run` under `next`, then puts back all the state above however `run`
 * ends, since a filter, getter or toLiquid can compile or render another
 * template in the middle of a render. A render, `startsRender`, also gets
 * its own item count, and work and pass budgets narrowed to what the
 * render around it has left: the two share their spending, and stop at
 * whichever budget runs out first.
 */
export function withLimits<T>(
  next: Readonly<Limits>,
  run: () => T,
  startsRender = false
): T {
  const previous = limits;
  const { line, column } = position;
  const { items } = itemUsage;
  const { workCeiling, passCeiling, workLimit, passLimit } = meter;
  limits = next;
  if (startsRender) startBudgets();
  try {
    return run();
  } finally {
    if (startsRender) rendersRunning--;
    limits = previous;
    position.line = line;
    position.column = column;
    itemUsage.items = items;
    meter.workCeiling = workCeiling;
    meter.passCeiling = passCeiling;
    meter.workLimit = workLimit;
    meter.passLimit = passLimit;
  }
}

function startBudgets(): void {
  itemUsage.items = 0;
  if (rendersRunning++ === 0) meter.workSpent = meter.passes = 0;
  const ceiling = meter.workSpent + limits.work;
  if (ceiling < meter.workCeiling) {
    meter.workCeiling = ceiling;
    meter.workLimit = limits.work;
  }
  const passes = meter.passes + limits.iterations;
  if (passes < meter.passCeiling) {
    meter.passCeiling = passes;
    meter.passLimit = limits.iterations;
  }
}
