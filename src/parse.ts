// Builds the node tree from tokens. Open blocks live on an explicit stack
// rather than the call stack, so parsing never recurses.
import {
  describeSource,
  LiquidLimitError,
  LiquidSyntaxError,
} from './errors.ts';
import {
  parseCondition,
  parseOutput,
  type Expr,
  type Output,
} from './expression.ts';
import { limits } from './limits.ts';
import { tokenize } from './tokenize.ts';

/** A position in the template, for errors raised while rendering. */
interface At {
  line: number;
  column: number;
}

/** One if, elsif or else of an if or unless. */
export interface Branch extends At {
  /** Absent for else, which always matches. */
  test?: Expr;
  /** True for the first branch of an unless. */
  negate: boolean;
  body: Node[];
}

/**
 * A node of the template. Outputs are positioned at their `{{` and branches
 * at their tag name. A block whose branches hold only whitespace prints
 * nothing, so its whitespace-only text is dropped.
 */
export type Node =
  | string
  | { type: 'output'; output: Output; line: number; column: number }
  | { type: 'if'; branches: Branch[] };

interface Block {
  name: string;
  branches: Branch[];
  blank: boolean;
}

const BRANCHES = ['elsif', 'else'];
/** The tags each block allows between its opening and end tags. */
const MIDDLE: Partial<Record<string, string[]>> = {
  if: BRANCHES,
  unless: BRANCHES,
};

const UNSUPPORTED = [
  'render',
  'include',
  'layout',
  'section',
  'liquid',
  'echo',
  'cycle',
  'tablerow',
  'increment',
  'decrement',
  'ifchanged',
  'doc',
];

/**
 * Parses `template` into nodes. Throws LiquidSyntaxError for a template that
 * isn't valid, and LiquidLimitError when blocks nest too deeply.
 */
export function parse(template: string): Node[] {
  const root: Node[] = [];
  const stack: Block[] = [];
  let body = root;
  // Tokens arrive in order, so the line of each is found by moving forward
  // from the last.
  let line = 1;
  let lineStart = 0;
  let newline = template.indexOf('\n');

  /** The position of `offset`, which must not be before the last one. */
  function locate(offset: number): At {
    while (newline !== -1 && newline < offset) {
      line++;
      lineStart = newline + 1;
      newline = template.indexOf('\n', lineStart);
    }
    return { line, column: offset - lineStart + 1 };
  }

  function fail(at: At, message: string): never {
    throw new LiquidSyntaxError(message, at.line, at.column);
  }

  for (const token of tokenize(template)) {
    const open = stack.at(-1);
    if (token.type === 'text') {
      body.push(token.value);
      if (open && (token.raw || /[^\t-\r ]/.test(token.value))) {
        open.blank = false;
      }
      continue;
    }
    const at = locate(token.start);
    if (token.type === 'output') {
      const output = parseOutput(token.source, token.offset, template);
      const call = output.filters.at(0);
      if (call) {
        fail(locate(call.start), `Unknown filter ${describeSource(call.name)}`);
      }
      body.push({ type: 'output', output, line: at.line, column: at.column });
      if (open) open.blank = false;
      continue;
    }
    const { name, args, offset } = token;
    if (name === 'if' || name === 'unless') {
      if (stack.length >= limits.depth) {
        throw new LiquidLimitError('depth', limits.depth, at.line, at.column);
      }
      const branch: Branch = {
        test: parseCondition(args, offset, template),
        negate: name === 'unless',
        body: [],
        line: at.line,
        column: at.column,
      };
      const branches = [branch];
      body.push({ type: 'if', branches });
      stack.push({ name, branches, blank: true });
      body = branch.body;
    } else if (open && MIDDLE[open.name]?.includes(name) === true) {
      // Branches after an else are parsed but never reached.
      const branch: Branch = {
        negate: false,
        body: [],
        line: at.line,
        column: at.column,
      };
      if (name === 'elsif')
        branch.test = parseCondition(args, offset, template);
      open.branches.push(branch);
      body = branch.body;
    } else if (open && name === `end${open.name}`) {
      stack.pop();
      // A block that prints only whitespace prints nothing at all.
      if (open.blank) {
        for (const branch of open.branches) {
          branch.body = branch.body.filter((node) => typeof node !== 'string');
        }
      }
      const parent = stack.at(-1);
      if (parent) {
        parent.blank &&= open.blank;
        body = parent.branches[parent.branches.length - 1].body;
      } else {
        body = root;
      }
    } else if (UNSUPPORTED.includes(name)) {
      fail(at, `Tag ${describeSource(name)} is not supported`);
    } else if (name === 'else' || name === 'elsif' || name.startsWith('end')) {
      fail(
        at,
        `Unexpected tag ${describeSource(name)}, ${open ? `expected {% end${open.name} %}` : 'no block is open'}`
      );
    } else {
      fail(at, `Unknown tag ${describeSource(name)}`);
    }
  }
  const open = stack.at(-1);
  if (open) {
    fail(
      open.branches[0],
      `Tag "${open.name}" was never closed with {% end${open.name} %}`
    );
  }
  return root;
}
