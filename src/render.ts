// Renders the node tree by walking it. Each block recurses, which is safe
// because parsing caps how deeply blocks nest.
import { describeSource } from './errors.ts';
import { escapeHtml, isSafe, plain, safe } from './escape.ts';
import type { Expr } from './expression.ts';
import { limits } from './limits.ts';
import { add, leadingInteger, toInteger } from './numbers.ts';
import type {
  AssignNode,
  Call,
  CaptureNode,
  CaseNode,
  ForNode,
  IfNode,
  InterruptNode,
  Node,
  OutputNode,
} from './parse.ts';
import {
  compare,
  renderError,
  lookupPath,
  isBlank,
  isEmpty,
  isTooLong,
  limitError,
  position,
  loopItems,
  Range,
  type Items,
  toOutput,
  truthy,
} from './values.ts';

/** What a render reads and changes as it walks the tree. */
interface Context {
  variables: object;
  /**
   * Loop variables and forloop, looked up before `variables`. Null-prototype,
   * so `in` sees only what loops set.
   */
  locals: Record<string, unknown>;
  /**
   * What assign and capture set, looked up after `locals` and before
   * `variables`. A Map, so no name reaches a prototype, and made by the first
   * assign or capture, so lookups in templates without one skip it.
   */
  assigns: Map<string, unknown> | undefined;
  usage: Usage;
  /** The innermost loop's forloop, which a nested loop's parentloop is. */
  forloop: Forloop | undefined;
  /** A break or continue on its way to the innermost loop. */
  interrupt: InterruptNode['type'] | undefined;
  /** By loop name, where `offset: continue` resumes. */
  resumeAt: Record<string, number | bigint>;
}

/** Counters checked against the limits. */
interface Usage {
  /** Loop passes so far. */
  iterations: number;
  /** Characters of output so far. */
  length: number;
}

interface Forloop {
  first: boolean;
  index: number;
  index0: number;
  last: boolean;
  length: number;
  name: string;
  parentloop: Forloop | undefined;
  rindex: number;
  rindex0: number;
}

type Predicate = Extract<Expr, { kind: 'predicate' }>;
type RangeExpr = Extract<Expr, { kind: 'range' }>;
type CompareExpr = Extract<Expr, { kind: 'compare' }>;

const matches = (predicate: Predicate, value: unknown): boolean =>
  predicate.name === 'empty' ? isEmpty(value) : isBlank(value);

function at(node: { line: number; column: number }): void {
  position.line = node.line;
  position.column = node.column;
}

/**
 * Where a path's root is looked up. Loop variables are known while parsing,
 * and always set inside their loop. Anything else, or a computed name, may
 * have been assigned.
 */
function scopeOf(
  kind: 'local' | 'path',
  named: boolean,
  name: unknown,
  context: Context
): object {
  const { locals, assigns, variables } = context;
  if (kind === 'local') return locals;
  if (typeof name !== 'string') return variables;
  if (!named && name in locals) return locals;
  return assigns?.has(name) === true ? assigns : variables;
}

function evaluate(expr: Expr, context: Context): unknown {
  switch (expr.kind) {
    case 'literal':
      return expr.value;
    case 'predicate':
      // Alone, empty and blank are true; comparisons handle them below.
      return expr;
    case 'local':
    case 'path': {
      const { root } = expr;
      const name =
        typeof root === 'string' ? root : evaluatePlain(root, context);
      const scope = scopeOf(expr.kind, typeof root === 'string', name, context);
      return lookupPath(scope, name, expr.keys, evaluatePlain, context);
    }
    case 'range':
      return range(expr, context);
    case 'compare':
      return evaluateCompare(expr, context);
    case 'logic': {
      // A loop rather than recursion: chains can be as long as the template.
      let node: Expr = expr;
      while (node.kind === 'logic') {
        const result = truthy(evaluate(node.left, context));
        if (result === (node.op === 'or')) return result;
        node = node.right;
      }
      return evaluate(node, context);
    }
  }
}

function evaluateCompare(
  { op, left, right }: CompareExpr,
  context: Context
): boolean {
  const a = evaluatePlain(left, context);
  const b = evaluatePlain(right, context);
  const predicate =
    left.kind === 'predicate'
      ? left
      : right.kind === 'predicate'
        ? right
        : undefined;
  if (predicate === undefined) return compare(op, a, b);
  // A string contains the empty text that empty and blank stand for.
  if (op === 'contains') return predicate === right && typeof a === 'string';
  if (op !== '==' && op !== '!=') return false;
  // Neither empty nor blank matches the other.
  const matched =
    left.kind !== right.kind && matches(predicate, predicate === left ? b : a);
  return matched === (op === '==');
}

const evaluatePlain = (expr: Expr, context: Context): unknown =>
  plain(evaluate(expr, context));

/**
 * The integer `value`, which `expr` gave, stands for, or undefined when it
 * isn't one. Number literals are read from their digits, so a float literal
 * such as 2.0 isn't an integer.
 */
const integerOf = (expr: Expr, value: unknown): number | bigint | undefined =>
  toInteger(
    expr.kind === 'literal' && expr.source !== undefined ? expr.source : value
  );

/**
 * A range bound. When both bounds are literals, each is cut to the integer
 * it starts with, as `1.5` is 1. A variable's bound must be an integer, a
 * string, which is cut the same way, or nil, which is 0.
 */
function rangeBound(
  expr: Expr,
  literal: boolean,
  context: Context
): number | bigint | undefined {
  if (literal && expr.kind === 'literal' && expr.source !== undefined) {
    return leadingInteger(expr.source);
  }
  const value = evaluatePlain(expr, context);
  return value == null || typeof value === 'string'
    ? leadingInteger(value ?? '')
    : integerOf(expr, value);
}

function range({ from, to }: RangeExpr, context: Context): Range {
  const literal = from.kind === 'literal' && to.kind === 'literal';
  const start = rangeBound(from, literal, context);
  const end = rangeBound(to, literal, context);
  if (start === undefined || end === undefined) {
    throw renderError('Range bounds must be integers');
  }
  return new Range(start, end);
}

/** Escapes what an output prints, item by item, except safe items. */
const escapeItem = (item: unknown, text: string): string =>
  isSafe(item) ? text : escapeHtml(text);

type Argument = (expr: Expr, context: Context) => unknown;

const keepSafe = (value: unknown): unknown =>
  typeof value === 'string'
    ? safe(value)
    : Array.isArray(value)
      ? value.map((item: unknown) =>
          typeof item === 'string' ? safe(item) : item
        )
      : value;

/**
 * Checks the length of every string result here, so no filter, built-in or
 * custom, can build one past what the engine can hold.
 */
function filter(call: Call, input: unknown, context: Context): unknown {
  const result = !isSafe(input)
    ? apply(call, input, evaluatePlain, context)
    : call.keepsSafe
      ? filterSafe(call, input.html, context)
      : apply(call, call.escapes ? input : input.html, evaluatePlain, context);
  const text = plain(result);
  if (typeof text === 'string' && isTooLong(text)) throw limitError('length');
  return result;
}

/** See ESCAPING. */
function filterSafe(call: Call, html: string, context: Context): unknown {
  // Arrays and hashes may hold strings that weren't escaped.
  let data = 0;
  const result = apply(
    call,
    html,
    (expr) => {
      const value = evaluate(expr, context);
      if (isSafe(value)) return value.html;
      if (typeof value === 'string') return escapeHtml(value);
      if (typeof value === 'object' && value !== null) data++;
      return value;
    },
    context
  );
  return data === 0 ? keepSafe(result) : result;
}

function apply(
  call: Call,
  input: unknown,
  argument: Argument,
  context: Context
): unknown {
  const { fn, args, keywords } = call;
  try {
    // Most calls pass one argument or none, and skip building an array.
    if (!keywords && args.length < 2) {
      return fn(
        input,
        args.length > 0 ? argument(args[0], context) : undefined
      );
    }
    const values: unknown[] = [];
    for (const arg of args) values.push(argument(arg, context));
    if (keywords) {
      const options = Object.create(null) as Record<string, unknown>;
      for (const [name, expr] of keywords) {
        options[name] = argument(expr, context);
      }
      values.push(options);
    }
    return fn(input, ...values);
  } catch (cause) {
    throw renderError(
      `Filter ${describeSource(call.name)} threw an error`,
      cause
    );
  }
}

/**
 * Stops at a break or continue, leaving it for the loop to take. A break or
 * continue outside a loop stops the rest of the template.
 */
function renderNodes(nodes: Node[], context: Context): string {
  let out = '';
  for (const node of nodes) {
    if (typeof node === 'string') {
      // Counted before appending, like outputs, so text repeated by loops
      // can't build a string longer than the engine can hold.
      if ((context.usage.length += node.length) > limits.length) {
        throw limitError('length');
      }
      out += node;
    } else if (node.type === 'output') {
      out += renderOutput(node, context);
    } else {
      if (node.type === 'if' || node.type === 'case')
        out += renderIf(node, context);
      else if (node.type === 'for') out += renderFor(node, context);
      else if (node.type === 'assign')
        store(node, filtered(node, context), context);
      else if (node.type === 'capture')
        store(node, renderNodes(node.body, context), context);
      else context.interrupt = node.type;
      if (context.interrupt !== undefined) break;
    }
  }
  return out;
}

/** The value of an output or assign: its expression through its filters. */
function filtered(node: OutputNode | AssignNode, context: Context): unknown {
  at(node);
  let value = evaluate(node.expr, context);
  for (const call of node.filters) value = filter(call, value, context);
  return value;
}

function renderOutput(node: OutputNode, context: Context): string {
  const value = filtered(node, context);
  let text: string;
  if (typeof value === 'string') {
    text = node.escape ? escapeHtml(value) : value;
  } else if (node.escape && typeof value !== 'number') {
    text = toOutput(value, escapeItem);
  } else {
    text = toOutput(value);
  }
  // Checked before appending, which could otherwise pass the longest string
  // the engine can hold. Escaping checks its input the same way.
  if ((context.usage.length += text.length) > limits.length) {
    throw limitError('length');
  }
  return text;
}

/**
 * An if renders its first passing branch. A case renders every passing
 * branch, and an else when none passed before it, stopping at a break or
 * continue, which the enclosing loop then takes.
 */
function renderIf(node: IfNode | CaseNode, context: Context): string {
  let out = '';
  let matched = false;
  for (const branch of node.branches) {
    if (branch.test) {
      at(branch);
      if (truthy(evaluate(branch.test, context)) === branch.negate) continue;
      matched = true;
    } else if (matched) {
      continue;
    }
    out += renderNodes(branch.body, context);
    if (node.type === 'if' || context.interrupt !== undefined) break;
  }
  return out;
}

/** Checks length too: a value doubled by assigns in a loop prints nothing. */
function store(
  node: AssignNode | CaptureNode,
  value: unknown,
  context: Context
): void {
  const text = plain(value);
  if (typeof text === 'string' && isTooLong(text)) throw limitError('length');
  (context.assigns ??= new Map()).set(
    node.name,
    node.safe && typeof value === 'string' ? safe(value) : value
  );
}

/** A limit or offset: undefined for nil, else an integer. */
function loopAttribute(
  expr: Expr | undefined,
  name: string,
  context: Context
): number | bigint | undefined {
  if (expr === undefined) return undefined;
  const value = evaluatePlain(expr, context);
  if (value == null) return undefined;
  const whole = integerOf(expr, value);
  if (whole === undefined) throw renderError(`${name} must be an integer`);
  return whole;
}

/** Where a loop starts: its offset, or where the last loop of its name ended. */
const loopOffset = (node: ForNode, context: Context): number | bigint =>
  node.offset === 'continue'
    ? (context.resumeAt[node.name] ?? 0)
    : (loopAttribute(node.offset, 'Offset', context) ?? 0);

/** Puts back what `key` held in `locals` before a loop set it. */
function restore(
  locals: Record<string, unknown>,
  key: string,
  had: boolean,
  value: unknown
): void {
  if (had) locals[key] = value;
  // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- locals is a null-prototype map
  else delete locals[key];
}

function renderFor(node: ForNode, context: Context): string {
  at(node);
  const from = loopOffset(node, context);
  const collection = evaluatePlain(node.collection, context);
  const limit = loopAttribute(node.limit, 'Limit', context);
  // One more item than passes remain, so the pass past the limit throws.
  const items = loopItems(
    collection,
    from > 0 ? Number(from) : 0,
    limit === undefined ? Infinity : Math.max(Number(add(from, limit)), 0),
    node.reversed,
    limits.iterations - context.usage.iterations + 1
  );
  context.resumeAt[node.name] = add(from, items.length);
  if (items.length > 0) return renderPasses(node, items, context);
  return node.else ? renderNodes(node.else, context) : '';
}

/** Renders the body once per item, until a break. */
function renderPasses(node: ForNode, items: Items, context: Context): string {
  const { name, variable } = node;
  const { length } = items;
  const { locals, usage, forloop: parentloop } = context;
  const hadVariable = variable in locals;
  const outerVariable = locals[variable];
  const hadForloop = 'forloop' in locals;
  const outerForloop = locals.forloop;
  let out = '';
  for (let i = 0; i < length; i++) {
    if (++usage.iterations > limits.iterations) {
      at(node);
      throw limitError('iterations');
    }
    // A pass gets its own forloop, which nested loops keep as parentloop.
    context.forloop = locals.forloop = {
      first: i === 0,
      index: i + 1,
      index0: i,
      last: i === length - 1,
      length,
      name,
      parentloop,
      rindex: length - i,
      rindex0: length - i - 1,
    };
    locals[variable] = items.at(i);
    out += renderNodes(node.body, context);
    const { interrupt } = context;
    context.interrupt = undefined;
    if (interrupt === 'break') break;
  }
  context.forloop = parentloop;
  restore(locals, 'forloop', hadForloop, outerForloop);
  restore(locals, variable, hadVariable, outerVariable);
  return out;
}

/**
 * Renders `nodes` with `variables`. Throws LiquidRenderError, or
 * LiquidLimitError when data nests too deeply, output grows too long or
 * loops pass too often, positioned at the output, branch or loop being
 * evaluated.
 */
export function render(nodes: Node[], variables: object): string {
  // A getter or function can render another template while this one is
  // evaluating, so the position is put back however this render ends.
  const { line, column } = position;
  try {
    return renderNodes(nodes, {
      variables,
      locals: Object.create(null) as Record<string, unknown>,
      assigns: undefined,
      usage: { iterations: 0, length: 0 },
      forloop: undefined,
      interrupt: undefined,
      resumeAt: Object.create(null) as Record<string, number | bigint>,
    });
  } finally {
    position.line = line;
    position.column = column;
  }
}
