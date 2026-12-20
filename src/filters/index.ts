/**
 * A custom filter: called with the value before the pipe, then its
 * arguments, and with `this` undefined. Keyword arguments arrive last, as
 * one null-prototype object. Values arrive as plain JS, inside arrays and
 * hashes too: safe values as their HTML, ranges as arrays, whole floats
 * such as 2.0 as numbers, and integers past Number.MAX_SAFE_INTEGER as
 * BigInt, so arithmetic on an input that may be large must handle both.
 * Host objects arrive as they are, not copied. Its result is escaped unless
 * it comes from safe(). A filter must return its result, not a promise, as a
 * render can't wait: async functions don't type-check, and throw if called.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- so a filter can declare the types it expects, such as (input: string) => string
export type Filter = (input: any, ...args: any[]) => FilterResult;

/** Anything but a promise or another object with a then method. */
type FilterResult =
  | string
  | number
  | bigint
  | boolean
  | symbol
  | null
  | undefined
  // eslint-disable-next-line @typescript-eslint/no-invalid-void-type -- a filter that returns nothing prints nothing
  | void
  | (object & { then?: never });

/** Filters by name. Only own properties are read. */
export type FilterTable = Partial<Record<string, Filter>>;

/**
 * The entries of `parts` as one frozen record, with no prototype for a filter
 * name from a template to reach. Its parts are arguments rather than spread
 * into one, so a bundler can drop a table no one uses.
 */
export function table<T>(
  ...parts: Record<string, T>[]
): Partial<Record<string, T>> {
  return Object.freeze(
    Object.assign(Object.create(null) as object, ...parts) as Record<string, T>
  );
}

/** Each built-in filter's fewest and most positional arguments. */
const arities = new WeakMap<Filter, readonly [number, number]>();
/**
 * Every copy of the library brands its built-ins alike, so one copy can tell
 * a built-in from another copy, whose limits and escaping it can't apply,
 * from a custom filter.
 */
const BRAND = Symbol.for('@bloombug/liquidlite.builtin');
const decoders = new WeakSet<Filter>();

/** A built-in's implementation, whose results are never promises. */
type Builtin = (...args: never[]) => unknown;

/**
 * Marks `fn` as a built-in filter, which takes from `fn.length - 1` to
 * `max` positional arguments. A marked filter keeps built-in semantics under
 * any name it is given, so the mark is by function, not by name.
 */
export function builtin(fn: Builtin, max = fn.length - 1): Filter {
  const filter = fn as Filter;
  // Read now, since host code can redefine a function's length.
  arities.set(filter, [fn.length - 1, max]);
  return Object.defineProperty(filter, BRAND, { value: true });
}

/**
 * Marks `fn` as a built-in whose result is never safe, since decoding escaped
 * text can bring back the HTML that escaping took out. An escaping filter
 * before one doesn't take charge of escaping, as the decoding undoes it.
 * Marked by function, so a decoder renamed in the filters option still
 * decodes.
 */
export function decoder(fn: Builtin): Filter {
  const filter = builtin(fn);
  decoders.add(filter);
  return filter;
}

/**
 * The fewest and most positional arguments `fn` takes, or undefined for a
 * custom filter.
 */
export function arityOf(fn: Filter): readonly [number, number] | undefined {
  return arities.get(fn);
}

/** Whether `fn` is a built-in of another copy of the library. */
export function isForeign(fn: Filter): boolean {
  return BRAND in fn && !arities.has(fn);
}

/** Whether `fn` is a decoder: see decoder(). */
export function isDecoder(fn: Filter): boolean {
  return decoders.has(fn);
}

/**
 * The filters that escape, or that leave escaping to the template's author.
 * With escaping on, an output whose chain has one of them after its last
 * decoding or custom filter prints exactly what its filters return, and
 * every other output's result is escaped. This is a trap: the author who
 * writes escape owns the rest of the chain, so `{{ x | escape | append: y }}`
 * and `{{ x | escape | default: y }}` print y unescaped.
 *
 * A safe value is HTML that is already escaped, or trusted, so it prints as
 * it is. These filters receive it as it is and never escape it again. A
 * capture stores a safe value because its body was escaped as it printed,
 * and an assign whose chain takes charge this way stores one because the
 * author took charge of escaping. Storing either as plain text would escape
 * it a second time when printed.
 *
 * Any other built-in filter takes its input and arguments as one kind of
 * text. With a safe value among them, all go in as HTML, strings escaped,
 * and the string result, or each string of an array result, stays safe: so
 * `title | strip` doesn't escape twice, and `"&" | append: html` escapes
 * only the `&`. With none, all go in as plain text and the result is not
 * safe, so `2.0 | remove_first: nil | append: "&"` hands later filters `&`,
 * not `&amp;`. An array, hash or host object could carry text that wasn't
 * escaped, so with one among them all go in as plain text too, a safe value
 * as its HTML, and the result is escaped when printed. After an escaping
 * filter takes charge, the filters that follow take all as plain text, as
 * the author now owns escaping. A decoder's result is never safe.
 * With escaping off nothing is made safe.
 *
 * A custom filter gets safe values as their HTML and engine values as plain
 * JS. Its result is never kept safe: the engine can't know what it did with
 * the HTML, so only safe() can vouch for it.
 *
 * join takes an array's items as its input, so with a safe item among them,
 * such as the parts a safe value splits into, each string item is escaped
 * and the result stays safe. No other filter takes an array's items this
 * way, since printing the array in inspect form would add quotes that
 * aren't escaped.
 */
export const ESCAPING: readonly string[] = Object.freeze([
  'escape',
  'escape_once',
  'h',
  'raw',
]);
