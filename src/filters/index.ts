// The built-in filters, keyed by the name templates use. The tables have no
// prototype, so no filter name can reach one.
import { escape, escapeOnce, raw } from '../escape.ts';
import {
  abs,
  atLeast,
  atMost,
  ceil,
  dividedBy,
  floor,
  minus,
  modulo,
  plus,
  round,
  times,
} from './number.ts';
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
  abs,
  append,
  at_least: atLeast,
  at_most: atMost,
  ceil,
  divided_by: dividedBy,
  escape,
  escape_once: escapeOnce,
  floor,
  h: escape,
  minus,
  modulo,
  newline_to_br: newlineToBr,
  plus,
  raw,
  round,
  times,
});

/**
 * The most positional arguments a filter with optional parameters takes.
 * Every other filter takes exactly its required ones.
 */
export const MAX_ARGS = table<number>({ round: 1 });

/**
 * The filters that escape, or that leave escaping to the template's author.
 * With escaping on, an output whose chain has one of them prints exactly what
 * its filters return, and every other output's result is escaped.
 *
 * A safe value is HTML that is already escaped, or trusted, so it prints as it
 * is. These filters receive it as it is and never escape it again. A capture
 * stores a safe value because its body was escaped as it printed, and an
 * assign whose chain has one of these filters stores one because the author
 * took charge of escaping. Storing either as plain text would escape it a
 * second time when printed.
 *
 * Any other filter receives a safe value's HTML, and its string result stays
 * safe, so a chain such as `title | strip` doesn't escape twice. To keep the
 * input and arguments the same kind of text, string arguments are escaped
 * first. An argument holding an array or hash could carry text that wasn't
 * escaped, so then the result is not safe and is escaped when printed. With
 * escaping off nothing is made safe, so filters behave as in Shopify.
 */
export const ESCAPING: readonly string[] = Object.freeze([
  'escape',
  'escape_once',
  'h',
  'raw',
]);
