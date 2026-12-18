// Renders the node tree by walking it. Each block recurses, which is safe
// because parsing caps how deeply blocks nest.
import { LiquidLimitError, LiquidRenderError } from './errors.ts';
import type { Expr } from './expression.ts';
import { limits } from './limits.ts';
import type { Node } from './parse.ts';
import {
  compare,
  isBlank,
  isEmpty,
  lookup,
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
    case 'path': {
      const { root } = expr;
      let value = lookup(
        scope,
        typeof root === 'string' ? root : evaluate(root, scope)
      );
      for (const key of expr.keys) {
        value =
          typeof key !== 'object'
            ? lookup(value, key)
            : 'command' in key
              ? lookup(value, key.command, true)
              : lookup(value, evaluate(key, scope));
      }
      return value;
    }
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

/** `length` is how much output the enclosing blocks have produced. */
function walk(nodes: Node[], scope: object, length: number): string {
  let out = '';
  for (const node of nodes) {
    if (typeof node === 'string') {
      out += node;
    } else if (node.type === 'output') {
      at(node);
      const text = toOutput(evaluate(node.output.expr, scope));
      // Checked before appending, which could otherwise pass the longest
      // string the engine can hold.
      if (length + out.length + text.length > limits.length) {
        throw new LiquidLimitError(
          'length',
          limits.length,
          node.line,
          node.column
        );
      }
      out += text;
    } else {
      for (const branch of node.branches) {
        if (branch.test) {
          at(branch);
          if (truthy(evaluate(branch.test, scope)) === branch.negate) continue;
        }
        out += walk(branch.body, scope, length + out.length);
        break;
      }
    }
  }
  return out;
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
    return walk(nodes, scope, 0);
  } finally {
    position.line = line;
    position.column = column;
  }
}
