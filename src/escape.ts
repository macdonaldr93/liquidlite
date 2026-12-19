import { LiquidLimitError } from './errors.ts';
import { isTooLong, limits, position } from './limits.ts';
import { toText } from './values.ts';

// The test() regexes have no g flag, because a global regex carries
// lastIndex from one test() call to the next.
const SPECIAL = /[&<>"']/;
const SPECIAL_ALL = /[&<>"']/g;
const UNESCAPED = /["'<>]|&(?![a-zA-Z]+;|#\d+;)/;
const UNESCAPED_ALL = /["'<>]|&(?![a-zA-Z]+;|#\d+;)/g;
const ENTITIES = ['&amp;', '&lt;', '&gt;', '&quot;', '&#39;'];
function entity(c: string) {
  return ENTITIES['&<>"\''.indexOf(c)];
}

/**
 * HTML that prints as it is. Only safe() makes one, so a plain object from
 * data can never pass for safe.
 */
class SafeHtml {
  // A private member makes the type nominal: only this class satisfies it.
  // Declared only, so it costs nothing at run time.
  declare private readonly brand: never;
  declare readonly html: string;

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

/**
 * A browser Trusted Types HTML value. TypeScript's DOM types don't include
 * it, so it's described by the method it has that plain text doesn't.
 */
interface TrustedHTML {
  toJSON(): string;
  toString(): string;
}

interface TrustedTypes {
  isHTML?(value: unknown): boolean;
}

/**
 * Whether `value` is a TrustedHTML, asking the browser rather than the DOM.
 * Browsers define trustedTypes on the global object itself, so one found
 * only on a prototype was planted by polluting it.
 */
function isTrustedHtml(value: unknown): value is TrustedHTML {
  return (
    Object.hasOwn(globalThis, 'trustedTypes') &&
    (globalThis as { trustedTypes?: TrustedTypes }).trustedTypes?.isHTML?.(
      value
    ) === true
  );
}

/**
 * Marks `html`, a string or a browser TrustedHTML, as safe to print
 * unescaped, as a variable or as a custom filter's result. Throws TypeError
 * for anything else.
 * @example
 * render('{{ x }}', { x: safe('<b>Hi</b>') }); // '<b>Hi</b>'
 */
export function safe(html: string | TrustedHTML): SafeHtml {
  let text: string;
  if (typeof html === 'string') text = html;
  else if (isTrustedHtml(html)) text = String(html);
  else throw new TypeError('Value must be a string or TrustedHTML');
  const value = new SafeHtml(text);
  // Frozen, so no filter given one can change the HTML it vouches for.
  made.add(Object.freeze(value));
  return value;
}

/** Whether `value` came from safe(). */
export function isSafe(value: unknown): value is SafeHtml {
  return made.has(value as object);
}

/** The text of a safe value; any other value as it is. */
export function plain(value: unknown): unknown {
  return isSafe(value) ? value.html : value;
}

/** Escapes & < > " and ', returning `text` itself when none is present. */
export function escapeHtml(text: string): string {
  if (isTooLong(text)) {
    throw new LiquidLimitError('length', limits.length, position);
  }
  return SPECIAL.test(text) ? text.replace(SPECIAL_ALL, entity) : text;
}

/** The escape filter: nil stays nil, and a safe value is returned as it is. */
export function escape(input: unknown): unknown {
  return input == null || isSafe(input) ? input : escapeHtml(toText(input));
}

/**
 * The escape_once filter: as escape, but entities already present stay, and
 * nil becomes ''.
 */
export function escapeOnce(input: unknown): unknown {
  if (isSafe(input)) return input;
  const text = toText(input);
  if (isTooLong(text)) {
    throw new LiquidLimitError('length', limits.length, position);
  }
  return UNESCAPED.test(text) ? text.replace(UNESCAPED_ALL, entity) : text;
}

/** The raw filter: its input, which the output then prints unescaped. */
export function raw(input: unknown): unknown {
  return input;
}
