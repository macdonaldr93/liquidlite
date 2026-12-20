import type { Limits } from './limits.ts';

// A WeakSet rather than instanceof, which a Proxy or Object.create can fool.
const made = new WeakSet<object>();

/**
 * Base class for every error this library throws about a template: its
 * syntax, a failure while rendering it, or a limit it exceeds. Programming
 * mistakes throw native errors instead:
 * - TypeError: a template that isn't a string, variables that aren't an
 *   object, a filter that isn't a function or has a name no template can
 *   call, overriding escape, escape_once, h or raw, a built-in filter from
 *   another copy of this library, an unknown or mistyped option, such as
 *   variables passed to compile(), or passing safe() something other than
 *   a string or TrustedHTML.
 * - RangeError: a limit out of range.
 */
export class LiquidError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'LiquidError';
    made.add(this);
  }
}

// LiquidErrors that have left the compile or render that raised them.
const reported = new WeakSet<object>();

/**
 * Whether `value` is a LiquidError the running render raised itself, which
 * passes through as it is. Any other error is wrapped where it is caught,
 * at the position the running render is at.
 * @internal
 */
export function isOwnError(value: unknown): boolean {
  return made.has(value as object) && !reported.has(value as object);
}

/**
 * Whether `value` is a LiquidLimitError, which passes through every render
 * it leaves, so that `limit` and `max` name the limit that stopped it.
 * @internal
 */
export function isLimitError(value: unknown): boolean {
  return made.has(value as object) && value instanceof LiquidLimitError;
}

/**
 * Marks `error` as having left the compile or render that raised it. A
 * render it reaches next, through a filter, getter or toLiquid that compiled
 * or rendered a template, wraps it as its own failure, since its position
 * points into a template the outer one's author can't see.
 * @internal
 */
export function markReported(error: unknown): void {
  if (made.has(error as object) && !isLimitError(error)) {
    reported.add(error as object);
  }
}

/** Thrown when a template can't be parsed, at `line` and `column`. */
export class LiquidSyntaxError extends LiquidError {
  // Fields here and below are declared only: each constructor sets them, and
  // a class field would be emitted as code too.
  /** 1-based; `\r\n` counts as one line break. */
  declare readonly line: number;
  /** 1-based; counts UTF-16 code units, as editors do. */
  declare readonly column: number;

  constructor(message: string, at: { line: number; column: number }) {
    super(`${message} at line ${at.line}, column ${at.column}`);
    this.name = 'LiquidSyntaxError';
    this.line = at.line;
    this.column = at.column;
  }
}

/**
 * Rendering failed at `line` and `column`: a filter, getter, function,
 * toLiquid or toJSON threw (it becomes `cause`), even a LiquidError from a
 * template it compiled or rendered, though a LiquidLimitError passes
 * through as it is; or Liquid itself raises, as when comparing a number
 * with a string or dividing by zero. An error raised in a filter names the
 * filter and points at its name, as in `Filter "divided_by": Divided by 0`.
 */
export class LiquidRenderError extends LiquidError {
  declare readonly line: number;
  declare readonly column: number;

  constructor(
    message: string,
    at: { line: number; column: number },
    options?: { cause?: unknown }
  ) {
    super(`${message} at line ${at.line}, column ${at.column}`, options);
    this.name = 'LiquidRenderError';
    this.line = at.line;
    this.column = at.column;
  }
}

/**
 * The template exceeded `limit`, whose value was `max`, at `line` and
 * `column`.
 */
export class LiquidLimitError extends LiquidError {
  declare readonly limit: keyof Limits;
  declare readonly max: number;
  declare readonly line: number;
  declare readonly column: number;

  constructor(
    limit: keyof Limits,
    max: number,
    at: { line: number; column: number }
  ) {
    super(
      `${limit[0].toUpperCase() + limit.slice(1)} exceeded ${max} at line ${at.line}, column ${at.column}`
    );
    this.name = 'LiquidLimitError';
    this.limit = limit;
    this.max = max;
    this.line = at.line;
    this.column = at.column;
  }
}

const MAX_DESCRIPTION = 64;
/**
 * Characters JSON.stringify leaves alone that can still hide or reorder what
 * a log or terminal shows: DEL, C1 controls, zero-width and bidi controls,
 * line separators and BOM. Escaping them keeps template text in a message
 * from disguising itself, so don't drop any to save bytes.
 */
const UNSAFE =
  /[\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff\ufff9-\ufffb]/g;

/**
 * Quotes template text for an error message: at most 64 characters of it,
 * ending in … when cut, with control characters escaped.
 * @internal
 */
export function describeSource(text: string): string {
  const cut =
    text.length > MAX_DESCRIPTION
      ? `${text.slice(0, MAX_DESCRIPTION - 1)}…`
      : text;
  return JSON.stringify(cut).replace(
    UNSAFE,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`
  );
}
