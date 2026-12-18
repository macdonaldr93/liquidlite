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
  type FilterCall,
  type Output,
} from './expression.ts';
import { ESCAPING, filters, MAX_ARGS, type Filter } from './filters/index.ts';
import { limits } from './limits.ts';
import { isSpace, tokenize } from './tokenize.ts';
import { renderError } from './values.ts';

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

/** A filter call, bound to the function that runs it. */
export interface Call {
  name: string;
  fn: Filter;
  args: Expr[];
  /** In source order; absent when there are none. */
  keywords?: [string, Expr][];
  /** Whether it receives a safe value as it is, rather than its text. */
  safe: boolean;
}

/**
 * A node of the template. Outputs are positioned at their `{{` and branches
 * at their tag name. A block whose branches hold only whitespace prints
 * nothing, so its whitespace-only text is dropped. `escape` marks an output
 * whose result is escaped as it prints.
 */
export type Node =
  | string
  | {
      type: 'output';
      expr: Expr;
      filters: Call[];
      escape: boolean;
      line: number;
      column: number;
    }
  | { type: 'if'; branches: Branch[] };

interface OpenBlock {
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

function isBlankText(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    if (!isSpace(text.charCodeAt(i))) return false;
  }
  return true;
}

/**
 * The error for a call to `name` with `given` positional arguments, or
 * undefined when it takes from `min` to `max` of them.
 */
export function wrongArguments(
  name: string,
  given: number,
  min: number,
  max: number
): string | undefined {
  if (given >= min && given <= max) return undefined;
  const expected = min === max ? `${min}` : `${min}..${max}`;
  return `Wrong number of arguments for filter ${describeSource(name)} (given ${given}, expected ${expected})`;
}

/**
 * Binds an output's filters, calling `unknown` for one that doesn't exist,
 * and decides whether its result is escaped: see ESCAPING.
 */
function bindFilters(
  output: Output,
  escape: boolean,
  unknown: (call: FilterCall) => LiquidSyntaxError
): { filters: Call[]; escape: boolean } {
  const calls = output.filters.map((call): Call => {
    const { name, args, keywords } = call;
    let fn = filters[name];
    if (!fn) throw unknown(call);
    const min = fn.length - 1;
    const message = wrongArguments(
      name,
      args.length + (keywords ? 1 : 0),
      min,
      MAX_ARGS[name] ?? min
    );
    // Bound as a failing filter, so the error comes only if the output
    // renders.
    if (message !== undefined) {
      fn = () => {
        throw renderError(message);
      };
    }
    return { name, fn, args, keywords, safe: ESCAPING.includes(name) };
  });
  return {
    filters: calls,
    escape: escape && !calls.some(({ safe }) => safe),
  };
}

/**
 * Parses `template` into nodes. Throws LiquidSyntaxError for a template that
 * isn't valid, and LiquidLimitError when blocks nest too deeply. With
 * `escape`, each output escapes HTML unless its filter chain takes charge.
 */
export function parse(
  template: string,
  { escape = true }: { escape?: boolean } = {}
): Node[] {
  const root: Node[] = [];
  const stack: OpenBlock[] = [];
  let body = root;
  // Tokens arrive in order, so the line of each is found by moving forward
  // from the last.
  let line = 1;
  let lineStart = 0;
  let newline = template.indexOf('\n');
  let column = 1;

  /**
   * Moves `line` and `column` to `offset`, which must not be before the last
   * one.
   */
  function locate(offset: number): void {
    while (newline !== -1 && newline < offset) {
      line++;
      lineStart = newline + 1;
      newline = template.indexOf('\n', lineStart);
    }
    column = offset - lineStart + 1;
  }

  const syntaxError = (at: At, message: string) =>
    new LiquidSyntaxError(message, at.line, at.column);

  for (const token of tokenize(template)) {
    const open = stack.at(-1);
    if (token.type === 'text') {
      body.push(token.value);
      if (open?.blank === true && (token.raw || !isBlankText(token.value))) {
        open.blank = false;
      }
      continue;
    }
    locate(token.start);
    if (token.type === 'output') {
      const output = parseOutput(template, token.offset, token.end);
      body.push({
        type: 'output',
        expr: output.expr,
        ...bindFilters(output, escape, ({ name, start }) => {
          locate(start);
          return syntaxError(
            { line, column },
            `Unknown filter ${describeSource(name)}`
          );
        }),
        line,
        column,
      });
      if (open) open.blank = false;
      continue;
    }
    const { name, offset, end } = token;
    if (name === 'if' || name === 'unless') {
      if (stack.length >= limits.depth) {
        throw new LiquidLimitError('depth', limits.depth, line, column);
      }
      const branch: Branch = {
        test: parseCondition(template, offset, end),
        negate: name === 'unless',
        body: [],
        line,
        column,
      };
      const branches = [branch];
      body.push({ type: 'if', branches });
      stack.push({ name, branches, blank: true });
      body = branch.body;
    } else if (open && MIDDLE[open.name]?.includes(name) === true) {
      // Branches after an else are parsed but never reached. Every branch
      // has the same keys in the same order, so the renderer sees one shape.
      const branch: Branch = {
        test:
          name === 'elsif' ? parseCondition(template, offset, end) : undefined,
        negate: false,
        body: [],
        line,
        column,
      };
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
      throw syntaxError(
        { line, column },
        `Tag ${describeSource(name)} is not supported`
      );
    } else if (name === 'else' || name === 'elsif' || name.startsWith('end')) {
      throw syntaxError(
        { line, column },
        `Unexpected tag ${describeSource(name)}, ${open ? `expected {% end${open.name} %}` : 'no block is open'}`
      );
    } else {
      throw syntaxError(
        { line, column },
        `Unknown tag ${describeSource(name)}`
      );
    }
  }
  const open = stack.at(-1);
  if (open) {
    throw syntaxError(
      open.branches[0],
      `Tag "${open.name}" was never closed with {% end${open.name} %}`
    );
  }
  return root;
}
