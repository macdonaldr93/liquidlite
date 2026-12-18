// The built-in filters, keyed by the name templates use. The tables have no
// prototype, so no filter name can reach one.
import { escape, escapeOnce, raw } from '../escape.ts';
import { append, newlineToBr } from './string.ts';

/**
 * A custom filter: called with the value before the pipe, then its
 * arguments. Its result is escaped unless it comes from safe().
 */
export type Filter = (input: unknown, ...args: unknown[]) => unknown;

const table = <T>(entries: Record<string, T>): Partial<Record<string, T>> =>
  Object.freeze(Object.assign(Object.create(null) as object, entries));

// A built-in's required parameters, `length` less the input, are the fewest
// positional arguments a call may pass.
export const filters = table<Filter>({
  append,
  escape,
  escape_once: escapeOnce,
  h: escape,
  newline_to_br: newlineToBr,
  raw,
});

/**
 * The most positional arguments a filter with optional parameters takes.
 * Every other filter takes exactly its required ones.
 */
export const MAX_ARGS = table<number>({});

/**
 * The filters that escape, or that leave escaping to the template's author.
 * When escaping is on, an output whose chain has one of them prints exactly
 * what its filters return, and every other output's result is escaped. These
 * filters receive a safe value as it is, and nothing ever escapes a safe
 * value.
 */
export const ESCAPING: readonly string[] = Object.freeze([
  'escape',
  'escape_once',
  'h',
  'raw',
]);
