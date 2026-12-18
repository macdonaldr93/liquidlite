// HTML escaping and safe values. Each test regex has no g flag, because a
// global regex carries lastIndex from one test() call to the next.
import { LiquidLimitError } from './errors.ts';
import { limits } from './limits.ts';
import { position, toText } from './values.ts';

const SPECIAL = /[&<>"']/;
const SPECIAL_ALL = /[&<>"']/g;
const UNESCAPED = /["'<>]|&(?![a-zA-Z]+;|#\d+;)/;
const UNESCAPED_ALL = /["'<>]|&(?![a-zA-Z]+;|#\d+;)/g;
const ENTITIES = ['&amp;', '&lt;', '&gt;', '&quot;', '&#39;'];
const entity = (c: string) => ENTITIES['&<>"\''.indexOf(c)];

/**
 * HTML that prints as it is. Only safe() makes one, so a plain object from
 * data can never pass for safe.
 */
class SafeHtml {
  readonly html: string;

  constructor(html: string) {
    this.html = html;
  }

  toString(): string {
    return this.html;
  }
}

export type { SafeHtml };

// A WeakSet rather than instanceof, which runs a Proxy's getPrototypeOf trap
// and accepts objects made from the class's prototype.
const made = new WeakSet<object>();

/** Marks `html` as safe to print without escaping. */
export function safe(html: string): SafeHtml {
  if (typeof html !== 'string') {
    throw new TypeError('safe() takes a string');
  }
  const value = new SafeHtml(html);
  made.add(value);
  return value;
}

/** Whether `value` came from safe(). */
export const isSafe = (value: unknown): value is SafeHtml =>
  made.has(value as object);

/**
 * Rejects text past the length limit. Escaping can grow text sixfold, and
 * growing a long enough string aborts the engine rather than throwing.
 */
function checkLength(text: string): string {
  if (text.length > limits.length) {
    throw new LiquidLimitError(
      'length',
      limits.length,
      position.line,
      position.column
    );
  }
  return text;
}

/** Escapes & < > " and ', returning `text` itself when none is present. */
export const escapeHtml = (text: string): string =>
  SPECIAL.test(checkLength(text)) ? text.replace(SPECIAL_ALL, entity) : text;

/** The escape filter: nil stays nil, and a safe value is returned as it is. */
export const escape = (input: unknown): unknown =>
  input == null || isSafe(input) ? input : escapeHtml(toText(input));

/**
 * The escape_once filter: as escape, but entities already present stay, and
 * nil becomes ''.
 */
export function escapeOnce(input: unknown): unknown {
  if (isSafe(input)) return input;
  const text = checkLength(toText(input));
  return UNESCAPED.test(text) ? text.replace(UNESCAPED_ALL, entity) : text;
}

/** The raw filter: its input, which the output then prints unescaped. */
export const raw = (input: unknown): unknown => input;
