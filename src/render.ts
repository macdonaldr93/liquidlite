// Renders the node tree by walking it. Each block recurses, which is safe
// because parsing caps how deeply blocks nest.
import { describeSource } from './errors.ts';
import { escapeHtml, isSafe } from './escape.ts';
import type { Expr } from './expression.ts';
import { limits } from './limits.ts';
import { add, leadingInteger, toInteger } from './numbers.ts';
import type {
  Call,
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

type Special = Extract<Expr, { kind: 'special' }>;
type RangeExpr = Extract<Expr, { kind: 'range' }>;

const matches = (special: Special, value: unknown): boolean =>
  special.name === 'empty' ? isEmpty(value) : isBlank(value);

function at(node: { line: number; column: number }): void {
  position.line = node.line;
  position.column = node.column;
}

function evaluate(expr: Expr, context: Context): unknown {
  switch (expr.kind) {
    case 'literal':
      return expr.value;
    case 'special':
      // Alone, empty and blank are true; comparisons handle them below.
      return expr;
    case 'local':
    case 'path': {
      const { root } = expr;
      const name = typeof root === 'string' ? root : evaluate(root, context);
      const { locals } = context;
      // A computed name may name a loop variable.
      const local =
        expr.kind === 'local' ||
        (typeof root !== 'string' &&
          typeof name === 'string' &&
          name in locals);
      return lookupPath(
        local ? locals : context.variables,
        name,
        expr.keys,
        evaluate,
        context
      );
    }
    case 'range':
      return range(expr, context);
    case 'compare': {
      const { op, left, right } = expr;
      const a = evaluate(left, context);
      const b = evaluate(right, context);
      const special =
        left.kind === 'special'
          ? left
          : right.kind === 'special'
            ? right
            : undefined;
      if (special === undefined) return compare(op, a, b);
      // A string contains the empty text that empty and blank stand for.
      if (op === 'contains') return special === right && typeof a === 'string';
      if (op !== '==' && op !== '!=') return false;
      // Neither empty nor blank matches the other.
      const matched =
        left.kind !== right.kind && matches(special, special === left ? b : a);
      return matched === (op === '==');
    }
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
  const value = evaluate(expr, context);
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

function filter(call: Call, input: unknown, context: Context): unknown {
  const value = call.safe || !isSafe(input) ? input : input.html;
  const { fn, args, keywords } = call;
  try {
    // Most calls pass one argument or none, and skip building an array.
    if (!keywords && args.length < 2) {
      return fn(
        value,
        args.length > 0 ? evaluate(args[0], context) : undefined
      );
    }
    const values: unknown[] = [];
    for (const arg of args) values.push(evaluate(arg, context));
    if (keywords) {
      const options = Object.create(null) as Record<string, unknown>;
      for (const [name, expr] of keywords) {
        options[name] = evaluate(expr, context);
      }
      values.push(options);
    }
    return fn(value, ...values);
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
      if (node.type === 'if') out += renderIf(node, context);
      else if (node.type === 'for') out += renderFor(node, context);
      else context.interrupt = node.type;
      if (context.interrupt !== undefined) break;
    }
  }
  return out;
}

function renderOutput(node: OutputNode, context: Context): string {
  at(node);
  let value = evaluate(node.expr, context);
  for (const call of node.filters) value = filter(call, value, context);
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

function renderIf(node: IfNode, context: Context): string {
  for (const branch of node.branches) {
    if (branch.test) {
      at(branch);
      if (truthy(evaluate(branch.test, context)) === branch.negate) continue;
    }
    return renderNodes(branch.body, context);
  }
  return '';
}

/** A limit or offset: undefined for nil, else an integer. */
function loopAttribute(
  expr: Expr | undefined,
  name: string,
  context: Context
): number | bigint | undefined {
  if (expr === undefined) return undefined;
  const value = evaluate(expr, context);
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
  const collection = evaluate(node.collection, context);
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
