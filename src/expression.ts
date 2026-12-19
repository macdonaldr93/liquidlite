import { describeSource, LiquidSyntaxError } from './errors.ts';
import { toFloat } from './numbers.ts';
import { isWord, lineColumn, skipSpace } from './text.ts';

export type Expr =
  | {
      kind: 'literal';
      /** null, a boolean, a string, or a number as numbers.ts reads them. */
      value: unknown;
      /**
       * The digits of a float or of an integer past Number.MAX_SAFE_INTEGER,
       * which range bounds cut to the integer they start with.
       */
      source?: string;
    }
  // empty and blank as whole operands of a condition, where they match a
  // kind of value rather than compare equal to one.
  | { kind: 'predicate'; name: 'empty' | 'blank' }
  | { kind: 'range'; from: Expr; to: Expr }
  // A bracketed root such as `[name]` is an Expr unless it is a string
  // literal. It keeps the names of the loop slots in scope, as the name it
  // gives may be one.
  | {
      kind: 'path';
      root: string | Expr;
      keys: Key[];
      names?: readonly string[];
    }
  // A path whose root is a loop variable or forloop of an enclosing loop,
  // read from slot `slot` of the loops' values. `names` names every slot.
  | {
      kind: 'local';
      root: string;
      slot: number;
      names: readonly string[];
      keys: Key[];
    }
  | { kind: 'compare'; op: CompareOp; left: Expr; right: Expr }
  // Folded from the right without precedence: `a and b or c` is
  // `a and (b or c)`.
  | { kind: 'logic'; op: 'and' | 'or'; left: Expr; right: Expr };

type Logic = Extract<Expr, { kind: 'logic' }>;

export type CompareOp = '==' | '!=' | '<' | '>' | '<=' | '>=' | 'contains';

/** size, first or last after a dot, which apply when no key has the name. */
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

function literal(value: unknown): Expr {
  return { kind: 'literal', value };
}
// Shared nodes are frozen so no later stage can change them for every
// template.
function frozen(value: unknown) {
  return Object.freeze(literal(value));
}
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

// Parser state lives in module variables: parsing is synchronous and never
// re-enters itself, and plain functions minify far smaller than methods. The
// markup being parsed is [offset, markupEnd) in template, and every position
// is an offset into template.
let template = '';
let offset = 0;
let markupEnd = 0;
// The current token: its type and [start, pos).
let type = -1; // end
let start = 0;
let pos = 0;
let previousEnd = 0;
// Brackets and parentheses open around the current token.
let depth = 0;
// The names of the loop slots in scope at this markup: each enclosing loop's
// forloop, then its variable.
let locals: readonly string[] = [];

function isDigit(code: number) {
  return code >= 0x30 && code <= 0x39;
}
function text() {
  return template.slice(start, pos);
}
/**
 * The code at `at`, or -1 past the markup, which no character test matches.
 * -1 rather than NaN keeps every code a small integer, which compares faster.
 */
function char(at: number) {
  return at < markupEnd ? template.charCodeAt(at) : -1;
}

/** Ends every message, so an error quotes the markup it is about. */
function inMarkup() {
  return ` in ${describeSource(template.slice(offset, markupEnd))}`;
}

function found(): string {
  return type === -1 /* end */ ? 'the end' : describeSource(text());
}

function unexpected() {
  return `Unexpected ${found()}${inMarkup()}`;
}

function expected(what: string) {
  return `Expected ${what} but found ${found()}${inMarkup()}`;
}

/** Moves to the next token and returns its type. */
function lex(): number {
  const previous = type;
  previousEnd = pos;
  pos = skipSpace(template, pos, markupEnd);
  start = pos;
  if (pos >= markupEnd) return (type = -1 /* end */);
  const code = char(pos++);
  // Errors quote the token, which needs a type other than end.
  type = code;
  // Names are the most common token, so they're tested first.
  if (isNameStart(code)) {
    type = lexWord(previous);
  } else if (isDigit(code) || (code === 0x2d /* - */ && isDigit(char(pos)))) {
    type = lexNumber();
  } else if (code === 0x22 || code === 0x27) {
    type = lexString();
  } else if (code === 0x2e /* . */) {
    type = lexDot();
  } else if (code === 0x3d || code === 0x21 || code === 0x3c || code === 0x3e) {
    // = ! < >
    type = lexComparison(code);
  } else {
    type = lexPunctuation(code);
  }
  return type;
}

function skipDigits(): void {
  while (isDigit(char(pos))) pos++;
}

/** -?\d+(\.\d+)?, so `1.` and `1..3` leave the dots for later tokens. */
function lexNumber(): number {
  skipDigits();
  if (char(pos) === 0x2e /* . */ && isDigit(char(pos + 1))) {
    pos++;
    skipDigits();
  }
  return -3; /* number */
}

/** Liquid strings have no escapes: the next matching quote ends them. */
function lexString(): number {
  const close = template.indexOf(template[start], pos);
  if (close === -1 || close >= markupEnd) {
    throw new LiquidSyntaxError(
      `String ${describeSource(template.slice(start, markupEnd))} was not closed${inMarkup()}`,
      lineColumn(template, start)
    );
  }
  pos = close + 1;
  return -4; /* string */
}

function isNameStart(code: number) {
  return ((code | 0x20) >= 0x61 && (code | 0x20) <= 0x7a) || code === 0x5f;
}

/** [a-zA-Z_][\w-]*\?, where contains is an operator unless it follows a dot. */
function lexWord(previous: number): number {
  while (isWord(char(pos)) || char(pos) === 0x2d /* - */) pos++;
  if (char(pos) === 0x3f /* ? */) pos++;
  return previous !== 0x2e /* . */ && pos - start === 8 && text() === 'contains'
    ? -5 /* comparison */
    : -2; /* name */
}

/** A dot, or the `..` of a range. */
function lexDot(): number {
  if (char(pos) !== 0x2e /* . */) return 0x2e;
  pos++;
  return -6; /* .. */
}

/** == and !=, as = and ! start nothing else, or <, >, <=, >= and <>. */
function lexComparison(code: number): number {
  const next = char(pos);
  if (code === 0x3d /* = */ || code === 0x21 /* ! */) {
    if (next !== 0x3d /* = */) {
      throw new LiquidSyntaxError(unexpected(), lineColumn(template, start));
    }
    pos++;
  } else if (next === 0x3d /* = */ || (code === 0x3c && next === 0x3e)) {
    // <=, >= or <>.
    pos++;
  }
  return -5; /* comparison */
}

/** A lone ? or - lexes as punctuation that no rule accepts. */
function lexPunctuation(code: number): number {
  if ('|:,[]()?-'.includes(template[start])) return code;
  // Quote a whole surrogate pair.
  if (code >= 0xd800 && code < 0xdc00 && pos < markupEnd) pos++;
  throw new LiquidSyntaxError(unexpected(), lineColumn(template, start));
}

function begin(
  within: string,
  from: number,
  to: number,
  names: readonly string[]
): void {
  template = within;
  locals = names;
  pos = offset = from;
  markupEnd = to;
  depth = 0;
  type = -1; /* end */
  lex();
}

function consume(token: number, what: string): void {
  if (type !== token) {
    throw new LiquidSyntaxError(expected(what), lineColumn(template, start));
  }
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
    expr.kind === 'local' ||
    (expr.kind === 'range' && (dynamic(expr.from) || dynamic(expr.to)))
  );
}

/**
 * Moves past the bracket or parenthesis at `start` into a nested expression.
 * Nesting is capped, as the parser recurses and would otherwise overflow the
 * stack with a RangeError.
 */
function enter(): void {
  if (++depth > 100) {
    throw new LiquidSyntaxError(
      `Expression is nested too deeply${inMarkup()}`,
      lineColumn(template, start)
    );
  }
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

/** One expression: a path, literal or range. */
function expression(): Expr {
  switch (type) {
    case -2 /* name */:
    case 0x5b /* [ */:
      return path();
    case -4 /* string */:
      return stringLiteral();
    case -3 /* number */:
      return numberLiteral();
    case 0x28 /* ( */:
      return range();
    default:
      break;
  }
  throw new LiquidSyntaxError(
    expected('an expression'),
    lineColumn(template, start)
  );
}

function path(): Expr {
  const name = text();
  let root: string | Expr = name;
  if (type === 0x5b /* [ */) {
    root = bracketRoot();
  } else if (lex() !== 0x2e /* . */ && type !== 0x5b /* [ */) {
    // Keywords match only a whole expression, so `true.x` is a variable
    // named true.
    const keyword = KEYWORDS.get(name);
    if (keyword) return keyword;
  }
  // The first key makes the array from a literal, sized to fit, where a
  // push would reserve room for many: most paths have one key.
  let keys: Key[] = [];
  for (;;) {
    let next: Key;
    if (type === 0x2e /* . */) next = dotKey();
    else if (type === 0x5b /* [ */) next = key(bracketed());
    else break;
    if (keys.length === 0) keys = [next];
    else keys.push(next);
  }
  if (typeof root !== 'string')
    return { kind: 'path', root, keys, names: locals };
  // The last slot of a name is the innermost loop's.
  const slot = locals.lastIndexOf(root);
  return slot === -1
    ? { kind: 'path', root, keys }
    : { kind: 'local', root, slot, names: locals, keys };
}

/**
 * A bracketed root is an expression whose value names the variable; a string
 * names it directly.
 */
function bracketRoot(): string | Expr {
  const inner = bracketed();
  return inner.kind === 'literal' && typeof inner.value === 'string'
    ? inner.value
    : inner;
}

/** The name after a dot, or the command it spells. */
function dotKey(): Key {
  if (lex() !== -2 /* name */) {
    throw new LiquidSyntaxError(
      expected('a name'),
      lineColumn(template, start)
    );
  }
  const name = text();
  lex();
  return (name.length < 6 ? COMMANDS.get(name) : undefined) ?? name;
}

function stringLiteral(): Expr {
  const quoted = text();
  lex();
  return literal(quoted.slice(1, -1));
}

function numberLiteral(): Expr {
  const digits = text();
  lex();
  const number = Number(digits);
  const float = digits.includes('.');
  // + 0 turns -0 into 0: integers have no negative zero.
  if (!float && Number.isSafeInteger(number)) return literal(number + 0);
  return {
    kind: 'literal',
    value: float ? toFloat(number) : BigInt(digits),
    source: digits,
  };
}

/**
 * `(from..to)`. Constant bounds are checked while parsing, as booleans and
 * ranges have no integer form.
 */
function range(): Expr {
  enter();
  const fromAt = start;
  const from = expression();
  const fromEnd = previousEnd;
  consume(-6 /* .. */, '".."');
  const toAt = start;
  const to = expression();
  const toEnd = previousEnd;
  consume(0x29 /* ) */, '")"');
  depth--;
  if (
    !dynamic(from) &&
    !dynamic(to) &&
    !(isIntegerBound(from) && isIntegerBound(to))
  ) {
    // Names the first bound that isn't a number.
    const [at, end] = isIntegerBound(from) ? [toAt, toEnd] : [fromAt, fromEnd];
    throw new LiquidSyntaxError(
      `Range bound ${describeSource(template.slice(at, end))} is not a number${inMarkup()}`,
      lineColumn(template, at)
    );
  }
  return { kind: 'range', from, to };
}

function isIntegerBound(expr: Expr): boolean {
  return expr.kind === 'literal' && typeof expr.value !== 'boolean';
}

function filters(): FilterCall[] {
  const calls: FilterCall[] = [];
  while (type === 0x7c /* | */) calls.push(filterCall());
  return calls;
}

/** One filter from the current `|`, with its arguments. */
function filterCall(): FilterCall {
  if (lex() !== -2 /* name */) {
    throw new LiquidSyntaxError(
      expected('a filter name'),
      lineColumn(template, start)
    );
  }
  const call: FilterCall = { name: text(), args: [], start };
  if (lex() !== 0x3a /* : */) return call;
  do {
    lex();
    filterArgument(call);
  } while (type === 0x2c /* , */);
  return call;
}

/**
 * Each argument is sorted by its shape, so positional arguments may follow
 * keywords. A name followed by a colon is a keyword.
 */
function filterArgument(call: FilterCall): void {
  if (
    type === -2 /* name */ &&
    char(skipSpace(template, pos, markupEnd)) === 0x3a /* : */
  ) {
    const name = text();
    lex();
    lex();
    (call.keywords ??= []).push([name, expression()]);
  } else {
    call.args.push(expression());
  }
}

/** Parses markup, as parseOutput does. */
type Parser<T> = (
  within: string,
  from: number,
  to: number,
  names?: readonly string[]
) => T;

/** A parser of markup that `read` reads to its end. */
function parser<T>(read: () => T): Parser<T> {
  return (within, from, to, names = []) => {
    begin(within, from, to, names);
    const result = read();
    if (type !== -1 /* end */) {
      throw new LiquidSyntaxError(unexpected(), lineColumn(template, start));
    }
    return result;
  };
}

function output(): Output {
  const expr = type === -1 /* end */ ? NIL : expression();
  return { expr, filters: filters() };
}

/**
 * Parses the markup of an output, [`from`, `to`) in `within`, the whole
 * template. Throws LiquidSyntaxError, positioned in `within`. `names` are the
 * variables enclosing loops set, whose paths become locals.
 */
export const parseOutput = /* @__PURE__ */ parser(output);

/** The name an assign or capture sets. */
function target(): string {
  const name = text();
  if (type !== -2 /* name */ || name.endsWith('?')) {
    throw new LiquidSyntaxError(
      expected('a variable name'),
      lineColumn(template, start)
    );
  }
  return name;
}

/** The markup of an assign: `name = value | filters`. */
export interface AssignMarkup extends Output {
  name: string;
}

/** Parses the markup of an assign tag. Same arguments as parseOutput. */
export const parseAssign = /* @__PURE__ */ parser((): AssignMarkup => {
  const name = target();
  // A lone = isn't a token, so it's read here rather than lexed.
  pos = skipSpace(template, pos, markupEnd);
  if (char(pos) !== 0x3d /* = */) {
    lex();
    throw new LiquidSyntaxError(expected('"="'), lineColumn(template, start));
  }
  pos++;
  lex();
  return { name, ...output() };
});

/** Parses the markup of a capture tag: the name it sets. */
export const parseCapture = /* @__PURE__ */ parser(() => {
  const name = target();
  lex();
  return name;
});

/**
 * Parses the markup of a case tag: one expression, where empty and blank are
 * ''. Same arguments as parseOutput.
 */
export const parseCase = /* @__PURE__ */ parser(expression);

/** Parses markup that must be empty, such as a case's else. */
export const parseNothing = /* @__PURE__ */ parser(() => undefined);

/** The markup of a for tag: `variable in collection reversed limit: n`. */
export interface ForMarkup {
  variable: string;
  collection: Expr;
  /**
   * The variable and the collection's markup, with whitespace outside quotes
   * removed, such as `item-a['b c']`: loops with the same name share where
   * `offset: continue` resumes.
   */
  name: string;
  reversed: boolean;
  limit: Expr | undefined;
  offset: Expr | 'continue' | undefined;
}

/**
 * Reads the limit and offset attributes into `result`. A comma before one is
 * optional, and the last of each wins.
 */
function loopAttributes(result: ForMarkup): void {
  for (;;) {
    if (type === 0x2c /* , */) lex();
    else if (type !== -2 /* name */) return;
    const attribute = text();
    // lex() moved on, which TypeScript can't see.
    if (
      (type as number) !== -2 /* name */ ||
      (attribute !== 'limit' && attribute !== 'offset')
    ) {
      throw new LiquidSyntaxError(
        expected('"limit" or "offset"'),
        lineColumn(template, start)
      );
    }
    lex();
    consume(0x3a /* : */, '":"');
    if (attribute === 'limit') result.limit = expression();
    else result.offset = offsetValue();
  }
}

/** `continue` resumes where the last loop of the same name stopped. */
function offsetValue(): Expr | 'continue' {
  const at = start;
  const value = expression();
  return template.slice(at, previousEnd) === 'continue' ? 'continue' : value;
}

/** Parses the markup of a for tag. Same arguments as parseOutput. */
export const parseFor = /* @__PURE__ */ parser((): ForMarkup => {
  if (type !== -2 /* name */) {
    throw new LiquidSyntaxError(
      expected('a variable name'),
      lineColumn(template, start)
    );
  }
  const variable = text();
  if (lex() !== -2 /* name */ || text() !== 'in') {
    throw new LiquidSyntaxError(expected('"in"'), lineColumn(template, start));
  }
  lex();
  const at = start;
  const collection = expression();
  const name = loopName(variable, template.slice(at, previousEnd));
  // expression() moved on, which TypeScript can't see.
  const reversed = (type as number) === -2 /* name */ && text() === 'reversed';
  if (reversed) lex();
  const result: ForMarkup = {
    variable,
    collection,
    name,
    reversed,
    limit: undefined,
    offset: undefined,
  };
  loopAttributes(result);
  return result;
});

/** Spaces inside quotes are part of the collection's markup; others are not. */
function loopName(variable: string, collection: string): string {
  return `${variable}-${collection.replace(/("[^"]*"|'[^']*')|\s+/g, '$1')}`;
}

function operand(): Expr {
  const expr = expression();
  return predicate(expr) ?? expr;
}

/** empty or blank as a whole operand, which matches a kind of value. */
function predicate(expr: Expr): Expr | undefined {
  if (expr === EMPTY) return { kind: 'predicate', name: 'empty' };
  if (expr === BLANK) return { kind: 'predicate', name: 'blank' };
  return undefined;
}

function operator(): CompareOp {
  const op = text();
  lex();
  return (op === '<>' ? '!=' : op) as CompareOp;
}

function comparison(): Expr {
  const left = operand();
  if (type !== -5 /* comparison */) return left;
  const op = operator();
  return { kind: 'compare', op, left, right: operand() };
}

/**
 * Parses the markup of a when tag: values separated by commas or `or`. Same
 * arguments as parseOutput.
 */
export const parseWhen = /* @__PURE__ */ parser(() => {
  const values = [operand()];
  while (type === 0x2c /* , */ || (type === -2 /* name */ && text() === 'or')) {
    lex();
    values.push(operand());
  }
  return values;
});

/**
 * Parses an if condition: comparisons joined by and/or, folded from the right
 * without recursion. Same arguments as parseOutput.
 */
export const parseCondition = /* @__PURE__ */ parser(() => {
  let node = comparison();
  // The innermost logic node, whose right side the next operator takes over.
  let tail: Logic | undefined;
  while (type === -2 /* name */) {
    const op = text();
    if (op !== 'and' && op !== 'or') break;
    lex();
    const next: Logic = {
      kind: 'logic',
      op,
      left: tail ? tail.right : node,
      right: comparison(),
    };
    if (tail) tail.right = next;
    else node = next;
    tail = next;
  }
  return node;
});
