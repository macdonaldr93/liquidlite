// Parses the expressions inside outputs and tags: literals, variable paths,
// ranges, filter chains and conditions. It follows Shopify's strict parser
// (lexer.rb and parser.rb) with a lexer that reads one token at a time with
// charCodeAt and indexOf, so hostile input stays linear. Parser state lives in
// module variables: parsing is synchronous and never re-enters itself, and
// plain functions minify far smaller than methods.
import { describeSource, LiquidSyntaxError } from './errors.ts';
import { isSpace, isWord, lineColumn } from './tokenize.ts';

export type Expr =
  | {
      kind: 'literal';
      /** null, boolean, string or number. */
      value: unknown;
      /**
       * Set on number literals only: it marks a float, which must print as
       * one (`1.0`), and holds the digits of an integer past
       * Number.MAX_SAFE_INTEGER. Otherwise printing uses `value`.
       */
      source?: string;
    }
  // empty and blank as whole operands of a condition (condition.rb).
  | { kind: 'special'; name: 'empty' | 'blank' }
  | { kind: 'range'; from: Expr; to: Expr }
  // A bracketed root such as `[name]` is an Expr unless it is a string
  // literal.
  | { kind: 'path'; root: string | Expr; keys: Key[] }
  | { kind: 'compare'; op: CompareOp; left: Expr; right: Expr }
  // Folded from the right without precedence: `a and b or c` is
  // `a and (b or c)`.
  | { kind: 'logic'; op: 'and' | 'or'; left: Expr; right: Expr };

export type CompareOp = '==' | '!=' | '<' | '>' | '<=' | '>=' | 'contains';

/**
 * size, first or last after a dot, which apply when no key has the name
 * (variable_lookup.rb).
 */
export interface Command {
  command: 'size' | 'first' | 'last';
}

/** A name or string, an integer, a computed key, or a command. */
export type Key = string | number | Expr | Command;

/** `start` is the template offset of the filter's name. */
export interface FilterCall {
  name: string;
  args: Expr[];
  /** In source order, repeats included; absent when there are none. */
  keywords?: [string, Expr][];
  start: number;
}

export interface Output {
  /** A nil literal for an empty output. */
  expr: Expr;
  filters: FilterCall[];
}

// Token types are negative, so no character code can be mistaken for one;
// punctuation tokens use their character code. Constants are written inline
// with a comment because esbuild keeps top-level consts as variables.
// -1 end, -2 name, -3 number, -4 string, -5 comparison, -6 `..`.

const literal = (value: unknown): Expr => ({ kind: 'literal', value });
// Shared nodes are frozen so no later stage can change them for every
// template.
const frozen = (value: unknown) => Object.freeze(literal(value));
const NIL = frozen(null);
// Two objects, so a condition can tell which keyword it read.
const EMPTY = frozen('');
const BLANK = frozen('');
const KEYWORDS = new Map([
  ['nil', NIL],
  ['null', NIL],
  ['true', frozen(true)],
  ['false', frozen(false)],
  ['empty', EMPTY],
  ['blank', BLANK],
]);
const COMMANDS = new Map<string, Command>(
  (['size', 'first', 'last'] as const).map((command) => [
    command,
    Object.freeze({ command }),
  ])
);

let source = '';
let template = '';
let base = 0;
// The current token: its type and [start, pos) in source.
let type = -1; // end
let start = 0;
let pos = 0;
// Where the token before the current one ended.
let last = 0;
// Brackets and parentheses open around the current token.
let depth = 0;

const isDigit = (code: number) => code >= 0x30 && code <= 0x39;
const text = () => source.slice(start, pos);

function fail(at: number, message: string): never {
  const { line, column } = lineColumn(template, base + at);
  throw new LiquidSyntaxError(
    `${message} in ${describeSource(source)}`,
    line,
    column
  );
}

function found(): string {
  return type === -1 /* end */ ? 'the end' : describeSource(text());
}

function unexpected(): never {
  fail(start, `Unexpected ${found()}`);
}

function expected(what: string): never {
  fail(start, `Expected ${what} but found ${found()}`);
}

/**
 * Moves to the next token, as one step of lexer.rb's loop, and returns its
 * type.
 */
function lex(): number {
  const previous = type;
  last = pos;
  while (isSpace(source.charCodeAt(pos))) pos++;
  start = pos;
  if (pos >= source.length) return (type = -1 /* end */);
  const code = source.charCodeAt(pos++);
  const next = source.charCodeAt(pos);
  type = code;
  if (isDigit(code) || (code === 0x2d /* - */ && isDigit(next))) {
    // -?\d+(\.\d+)?, so `1.` and `1..3` leave the dots for later tokens.
    while (isDigit(source.charCodeAt(pos))) pos++;
    if (
      source.charCodeAt(pos) === 0x2e /* . */ &&
      isDigit(source.charCodeAt(pos + 1))
    ) {
      pos++;
      while (isDigit(source.charCodeAt(pos))) pos++;
    }
    type = -3; /* number */
  } else if (code === 0x2e /* . */) {
    if (next === 0x2e /* . */) {
      pos++;
      type = -6; /* .. */
    }
  } else if (code === 0x3d /* = */ || code === 0x21) {
    // = and ! only start == and !=.
    if (next !== 0x3d /* = */) unexpected();
    pos++;
    type = -5; /* comparison */
  } else if (code === 0x3c /* < */ || code === 0x3e /* > */) {
    if (
      next === 0x3d /* = */ ||
      (code === 0x3c /* < */ && next === 0x3e) /* > */
    )
      pos++;
    type = -5; /* comparison */
  } else if (code === 0x22 || code === 0x27) {
    // Liquid strings have no escapes: the next matching quote ends them.
    const close = source.indexOf(source[start], pos);
    if (close === -1) {
      fail(
        start,
        `String ${describeSource(source.slice(start))} was not closed`
      );
    }
    pos = close + 1;
    type = -4; /* string */
  } else if (
    ((code | 0x20) >= 0x61 && (code | 0x20) <= 0x7a) ||
    code === 0x5f
  ) {
    // [a-zA-Z_][\w-]*\?
    while (
      isWord(source.charCodeAt(pos)) ||
      source.charCodeAt(pos) === 0x2d /* - */
    ) {
      pos++;
    }
    if (source.charCodeAt(pos) === 0x3f /* ? */) pos++;
    // lexer.rb: contains is an operator unless it follows a dot.
    type =
      previous !== 0x2e /* . */ && text() === 'contains'
        ? -5 /* comparison */
        : -2; /* name */
    // lexer.rb's SPECIAL_TABLE also lexes a lone ? and -, which no rule
    // accepts.
  } else if (!'|:,[]()?-'.includes(source[start])) {
    // Quote a whole surrogate pair.
    if (code >= 0xd800 && code < 0xdc00) pos++;
    unexpected();
  }
  return type;
}

function begin(markup: string, offset: number, within: string): void {
  source = markup;
  base = offset;
  template = within;
  pos = depth = 0;
  type = -1; /* end */
  lex();
}

function consume(token: number, what: string): void {
  if (type !== token) expected(what);
  lex();
}

/** A bracket key: strings and integers as themselves, else the expression. */
function key(expr: Expr): Key {
  return expr.kind === 'literal' &&
    expr.source === undefined &&
    (typeof expr.value === 'string' || typeof expr.value === 'number')
    ? expr.value
    : expr;
}

/** Whether the range bound needs a variable, so it can't be checked yet. */
function dynamic(expr: Expr): boolean {
  return (
    expr.kind === 'path' ||
    (expr.kind === 'range' && (dynamic(expr.from) || dynamic(expr.to)))
  );
}

function badBound(at: number, end: number): never {
  fail(
    at,
    `Range bound ${describeSource(source.slice(at, end))} is not a number`
  );
}

/**
 * Moves past the bracket or parenthesis at `start` into a nested expression.
 * parser.rb recurses without a limit; here that would overflow the stack
 * with a RangeError, so nesting is capped.
 */
function enter(): void {
  if (++depth > 100) fail(start, 'Expression is nested too deeply');
  lex();
}

/** `[expression]`, from the current `[`. */
function bracketed(): Expr {
  enter();
  const inner = expression();
  consume(0x5d /* ] */, '"]"');
  depth--;
  return inner;
}

/** One expression, as parser.rb's `expression`. */
function expression(): Expr {
  const token = type;
  const value = text();
  if (token === -2 /* name */ || token === 0x5b /* [ */) {
    let root: string | Expr = value;
    if (token === 0x5b /* [ */) {
      const inner = bracketed();
      // variable_lookup.rb parses a bracketed root as an expression and
      // looks up its value; a string names the variable directly.
      root =
        inner.kind === 'literal' && typeof inner.value === 'string'
          ? inner.value
          : inner;
    } else if (lex() !== 0x2e /* . */ && type !== 0x5b /* [ */) {
      // expression.rb matches keywords against the whole markup, so
      // `true.x` is a variable named true.
      const keyword = KEYWORDS.get(value);
      if (keyword) return keyword;
    }
    const keys: Key[] = [];
    for (;;) {
      if (type === 0x2e /* . */) {
        if (lex() !== -2 /* name */) expected('a name');
        const name = text();
        keys.push(COMMANDS.get(name) ?? name);
        lex();
      } else if (type === 0x5b /* [ */) {
        keys.push(key(bracketed()));
      } else {
        return { kind: 'path', root, keys };
      }
    }
  }
  if (token === -4 /* string */) {
    lex();
    return literal(value.slice(1, -1));
  }
  if (token === -3 /* number */) {
    lex();
    const number = Number(value);
    // + 0 turns -0 into 0, as Ruby's Integer does.
    return value.includes('.') || !Number.isSafeInteger(number)
      ? { kind: 'literal', value: number, source: value }
      : literal(number + 0);
  }
  if (token === 0x28 /* ( */) {
    enter();
    const fromAt = start;
    const from = expression();
    const fromEnd = last;
    consume(-6 /* .. */, '".."');
    const toAt = start;
    const to = expression();
    const toEnd = last;
    consume(0x29 /* ) */, '")"');
    depth--;
    // range_lookup.rb converts constant bounds with to_i while parsing,
    // which booleans and ranges lack.
    if (!dynamic(from) && !dynamic(to)) {
      if (from.kind !== 'literal' || typeof from.value === 'boolean') {
        badBound(fromAt, fromEnd);
      }
      if (to.kind !== 'literal' || typeof to.value === 'boolean') {
        badBound(toAt, toEnd);
      }
    }
    return { kind: 'range', from, to };
  }
  expected('an expression');
}

/**
 * A filter chain. variable.rb's strict parser sorts each argument by its
 * shape, so positional arguments may follow keywords.
 */
function filters(): FilterCall[] {
  const calls: FilterCall[] = [];
  while (type === 0x7c /* | */) {
    if (lex() !== -2 /* name */) expected('a filter name');
    const call: FilterCall = { name: text(), args: [], start: base + start };
    calls.push(call);
    if (lex() !== 0x3a /* : */) continue;
    do {
      const token = lex();
      // parser.rb's `argument`: a name followed by a colon is a keyword.
      let at = pos;
      while (isSpace(source.charCodeAt(at))) at++;
      if (token === -2 /* name */ && source.charCodeAt(at) === 0x3a /* : */) {
        const name = text();
        lex();
        lex();
        (call.keywords ??= []).push([name, expression()]);
      } else {
        call.args.push(expression());
      }
      // expression() moved on, which TypeScript can't see.
    } while ((type as number) === 0x2c /* , */);
  }
  return calls;
}

function end(): void {
  if (type !== -1 /* end */) unexpected();
}

/**
 * Parses the source of an output, `markup`, which starts at `offset` in
 * `within`, the whole template. Throws LiquidSyntaxError, positioned in
 * `within`.
 */
export function parseOutput(
  markup: string,
  offset: number,
  within: string
): Output {
  begin(markup, offset, within);
  // variable.rb: an empty output renders nil.
  const expr = type === -1 /* end */ ? NIL : expression();
  const chain = filters();
  end();
  return { expr, filters: chain };
}

function operand(): Expr {
  const expr = expression();
  // condition.rb compares against empty and blank by method, not value.
  if (expr === EMPTY) return { kind: 'special', name: 'empty' };
  if (expr === BLANK) return { kind: 'special', name: 'blank' };
  return expr;
}

function comparison(): Expr {
  const left = operand();
  if (type !== -5 /* comparison */) return left;
  const op = text();
  lex();
  return {
    kind: 'compare',
    // condition.rb gives <> the same meaning as !=.
    op: (op === '<>' ? '!=' : op) as CompareOp,
    left,
    right: operand(),
  };
}

/**
 * Parses an if condition, as if.rb's strict parser does: comparisons joined
 * by and/or, folded from the right without recursion. Same arguments as
 * parseOutput.
 */
export function parseCondition(
  markup: string,
  offset: number,
  within: string
): Expr {
  begin(markup, offset, within);
  const operands = [comparison()];
  const ops: ('and' | 'or')[] = [];
  for (;;) {
    const word = text();
    if (type !== -2 /* name */ || (word !== 'and' && word !== 'or')) break;
    ops.push(word);
    lex();
    operands.push(comparison());
  }
  end();
  let node = operands[ops.length];
  for (let i = ops.length; i-- > 0;) {
    node = { kind: 'logic', op: ops[i], left: operands[i], right: node };
  }
  return node;
}
