// Renders the node tree by walking it. Each block recurses, which is safe
// because parsing caps how deeply blocks nest.
import {
  describeSource,
  LiquidLimitError,
  LiquidRenderError,
} from './errors.ts';
import { escapeHtml, isSafe } from './escape.ts';
import type { Expr } from './expression.ts';
import { limits } from './limits.ts';
import type { Call, IfNode, Node, OutputNode } from './parse.ts';
import {
  compare,
  renderError,
  lookupPath,
  isBlank,
  isEmpty,
  position,
  toOutput,
  truthy,
} from './values.ts';

type Special = Extract<Expr, { kind: 'special' }>;

const matches = (special: Special, value: unknown): boolean =>
  special.name === 'empty' ? isEmpty(value) : isBlank(value);

function at(node: { line: number; column: number }): void {
  position.line = node.line;
  position.column = node.column;
}

function evaluate(expr: Expr, scope: object): unknown {
  switch (expr.kind) {
    case 'literal':
      return expr.value;
    case 'special':
      // Alone, empty and blank are true; comparisons handle them below.
      return expr;
    case 'path':
      return lookupPath(scope, expr.root, expr.keys, evaluate);
    case 'range':
      throw new LiquidRenderError(
        'Ranges are only supported in for loops',
        position.line,
        position.column
      );
    case 'compare': {
      const { op, left, right } = expr;
      const a = evaluate(left, scope);
      const b = evaluate(right, scope);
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
        const result = truthy(evaluate(node.left, scope));
        if (result === (node.op === 'or')) return result;
        node = node.right;
      }
      return evaluate(node, scope);
    }
  }
}

/** Escapes what an output prints, item by item, except safe items. */
const escapeItem = (item: unknown, text: string): string =>
  isSafe(item) ? text : escapeHtml(text);

function filter(call: Call, input: unknown, scope: object): unknown {
  const value = call.safe || !isSafe(input) ? input : input.html;
  const { fn, args, keywords } = call;
  try {
    // Most calls pass one argument or none, and skip building an array.
    if (!keywords && args.length < 2) {
      return fn(value, args.length > 0 ? evaluate(args[0], scope) : undefined);
    }
    const values: unknown[] = [];
    for (const arg of args) values.push(evaluate(arg, scope));
    if (keywords) {
      const options = Object.create(null) as Record<string, unknown>;
      for (const [name, expr] of keywords) {
        options[name] = evaluate(expr, scope);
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

/** `length` is how much output the enclosing blocks have produced. */
function renderNodes(nodes: Node[], scope: object, length: number): string {
  let out = '';
  for (const node of nodes) {
    if (typeof node === 'string') out += node;
    else if (node.type === 'output')
      out += renderOutput(node, scope, length + out.length);
    else out += renderIf(node, scope, length + out.length);
  }
  return out;
}

/** `length` is how much output precedes this one. */
function renderOutput(node: OutputNode, scope: object, length: number): string {
  at(node);
  let value = evaluate(node.expr, scope);
  for (const call of node.filters) value = filter(call, value, scope);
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
  if (length + text.length > limits.length) {
    throw new LiquidLimitError('length', limits.length, node.line, node.column);
  }
  return text;
}

function renderIf(node: IfNode, scope: object, length: number): string {
  for (const branch of node.branches) {
    if (branch.test) {
      at(branch);
      if (truthy(evaluate(branch.test, scope)) === branch.negate) continue;
    }
    return renderNodes(branch.body, scope, length);
  }
  return '';
}

/**
 * Renders `nodes` with the variables in `scope`. Throws LiquidRenderError,
 * or LiquidLimitError when data nests too deeply or output grows too long,
 * positioned at the output or branch being evaluated.
 */
export function render(nodes: Node[], scope: object): string {
  // A getter or function can render another template while this one is
  // evaluating, so the position is put back however this render ends.
  const { line, column } = position;
  try {
    return renderNodes(nodes, scope, 0);
  } finally {
    position.line = line;
    position.column = column;
  }
}
