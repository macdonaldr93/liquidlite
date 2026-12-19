// Builds the node tree from tokens. Open blocks live on an explicit stack
// rather than the call stack, so parsing never recurses.
import {
  describeSource,
  LiquidLimitError,
  LiquidSyntaxError,
} from './errors.ts';
import {
  parseCondition,
  parseFor,
  parseOutput,
  type Expr,
  type ForMarkup,
  type FilterCall,
  type Output,
} from './expression.ts';
import { ESCAPING, filters, MAX_ARGS, type Filter } from './filters/index.ts';
import { limits } from './limits.ts';
import { isSpace, tokenize, type Token } from './tokenize.ts';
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
 * A node of the template. Outputs are positioned at their `{{`, and branches
 * and loops at their tag name. A block whose bodies hold only whitespace
 * prints nothing, so its whitespace-only text is dropped. `escape` marks an
 * output whose result is escaped as it prints.
 */
export type Node = string | OutputNode | IfNode | ForNode | InterruptNode;

export interface OutputNode extends At {
  type: 'output';
  expr: Expr;
  filters: Call[];
  escape: boolean;
}

/** An if or unless: the first branch whose test passes renders. */
export interface IfNode {
  type: 'if';
  branches: Branch[];
}

/** A for loop: `body` renders once per item, or `else` when there are none. */
export interface ForNode extends ForMarkup, At {
  type: 'for';
  body: Node[];
  else: Node[] | undefined;
}

/** A break or continue, which stops the innermost loop's current pass. */
export interface InterruptNode {
  type: 'break' | 'continue';
}

type TextToken = Extract<Token, { type: 'text' }>;
type OutputToken = Extract<Token, { type: 'output' }>;
type TagToken = Extract<Token, { type: 'tag' }>;

interface OpenBlock extends At {
  name: string;
  node: IfNode | ForNode;
  /** One per clause, in order; the last is the one being parsed. */
  bodies: Node[][];
  /** The tags allowed next, before the end tag. */
  nextTags: readonly string[];
  blank: boolean;
}

const BRANCHES = ['elsif', 'else'];
/** The tags each block allows between its opening and end tags. */
const CLAUSES: Partial<Record<string, readonly string[]>> = {
  if: BRANCHES,
  unless: BRANCHES,
  for: ['else'],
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

/** Removes the text from `nodes`, keeping the array. */
function dropText(nodes: Node[]): void {
  let kept = 0;
  for (const node of nodes) {
    if (typeof node !== 'string') nodes[kept++] = node;
  }
  nodes.length = kept;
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

/** Filters by name. Only own properties are read. */
export type FilterTable = Partial<Record<string, Filter>>;

type UnknownFilter = (call: FilterCall) => LiquidSyntaxError;

/**
 * A built-in filter for `call`. A call with the wrong number of arguments is
 * bound to a failing filter, so the error comes only if the output renders.
 */
function builtIn(call: FilterCall, unknown: UnknownFilter): Filter {
  const { name, args, keywords } = call;
  const fn = filters[name];
  if (!fn) throw unknown(call);
  const min = fn.length - 1;
  const message = wrongArguments(
    name,
    args.length + (keywords ? 1 : 0),
    min,
    MAX_ARGS[name] ?? min
  );
  if (message === undefined) return fn;
  return () => {
    throw renderError(message);
  };
}

/** Binds `call` to a custom filter, or else a built-in one. */
function bindFilter(
  call: FilterCall,
  custom: FilterTable | undefined,
  unknown: UnknownFilter
): Call {
  const { name, args, keywords } = call;
  const fn =
    (custom && Object.hasOwn(custom, name) ? custom[name] : undefined) ??
    builtIn(call, unknown);
  return { name, fn, args, keywords, safe: ESCAPING.includes(name) };
}

/**
 * Binds an output's filters, calling `unknown` for one that doesn't exist,
 * and decides whether its result is escaped: see ESCAPING.
 */
function bindFilters(
  output: Output,
  escape: boolean,
  custom: FilterTable | undefined,
  unknown: UnknownFilter
): { filters: Call[]; escape: boolean } {
  const calls = output.filters.map((call) => bindFilter(call, custom, unknown));
  return {
    filters: calls,
    escape: escape && !calls.some(({ safe }) => safe),
  };
}

/**
 * Parses `template` into nodes. Throws LiquidSyntaxError for a template that
 * isn't valid, and LiquidLimitError when blocks nest too deeply. With
 * `escape`, each output escapes HTML unless its filter chain takes charge.
 * `filters` are custom filters, which take precedence over built-in ones.
 */
export function parse(
  template: string,
  {
    escape = true,
    filters: custom,
  }: { escape?: boolean; filters?: FilterTable } = {}
): Node[] {
  const root: Node[] = [];
  const stack: OpenBlock[] = [];
  /** What enclosing loop bodies set: their variables and forloop. */
  let locals: string[] = [];
  /** The innermost open block. */
  let open: OpenBlock | undefined;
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

  function appendText({ value, raw }: TextToken): void {
    body.push(value);
    if (open?.blank === true && (raw || !isBlankText(value))) {
      open.blank = false;
    }
  }

  function appendOutput({ offset, end }: OutputToken): void {
    const output = parseOutput(template, offset, end, locals);
    body.push({
      type: 'output',
      expr: output.expr,
      ...bindFilters(output, escape, custom, ({ name, start }) => {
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
  }

  function parseTag(tag: TagToken): void {
    const { name } = tag;
    if (name === 'if' || name === 'unless') {
      openIf(tag);
    } else if (name === 'for') {
      openFor(tag);
    } else if (open?.nextTags.includes(name) === true) {
      continueBlock(open, tag);
    } else if (open && name === `end${open.name}`) {
      closeBlock(open);
    } else if (name === 'break' || name === 'continue') {
      appendInterrupt(name);
    } else {
      throw tagError(name);
    }
  }

  function checkDepth(): void {
    if (stack.length >= limits.depth) {
      throw new LiquidLimitError('depth', limits.depth, line, column);
    }
  }

  function openBlock(
    name: string,
    node: IfNode | ForNode,
    first: Node[]
  ): void {
    body.push(node);
    open = {
      name,
      node,
      bodies: [first],
      nextTags: CLAUSES[name] ?? [],
      blank: true,
      line,
      column,
    };
    stack.push(open);
    body = first;
  }

  function openIf({ name, offset, end }: TagToken): void {
    checkDepth();
    const branch: Branch = {
      test: parseCondition(template, offset, end, locals),
      negate: name === 'unless',
      body: [],
      line,
      column,
    };
    openBlock(name, { type: 'if', branches: [branch] }, branch.body);
  }

  function openFor({ offset, end }: TagToken): void {
    checkDepth();
    const node: ForNode = {
      type: 'for',
      // Parsed before the loop opens, so its collection can't see its own
      // variable.
      ...parseFor(template, offset, end, locals),
      body: [],
      else: undefined,
      line,
      column,
    };
    openBlock('for', node, node.body);
    updateLocals();
  }

  /** Collects the names set inside the open loop bodies. */
  function updateLocals(): void {
    locals = [];
    for (const { node, bodies } of stack) {
      if (node.type === 'for' && bodies.length === 1) {
        locals.push(node.variable, 'forloop');
      }
    }
  }

  /** Starts the next clause of `open`, such as an elsif or else. */
  function continueBlock(
    open: OpenBlock,
    { name, offset, end }: TagToken
  ): void {
    const { node } = open;
    if (node.type === 'for') {
      body = node.else = [];
      // A loop takes one else.
      open.nextTags = [];
    } else {
      // Branches after an else are parsed but never reached. Every branch
      // has the same keys in the same order, so the renderer sees one shape.
      const branch: Branch = {
        test:
          name === 'elsif'
            ? parseCondition(template, offset, end, locals)
            : undefined,
        negate: false,
        body: [],
        line,
        column,
      };
      node.branches.push(branch);
      body = branch.body;
    }
    open.bodies.push(body);
    // A loop's else is outside its scope.
    if (node.type === 'for') updateLocals();
  }

  function closeBlock(closed: OpenBlock): void {
    stack.pop();
    if (closed.node.type === 'for') updateLocals();
    // A block that prints only whitespace prints nothing at all.
    if (closed.blank) closed.bodies.forEach(dropText);
    open = stack.at(-1);
    if (open) {
      open.blank &&= closed.blank;
      body = open.bodies[open.bodies.length - 1];
    } else {
      body = root;
    }
  }

  function appendInterrupt(type: InterruptNode['type']): void {
    body.push({ type });
    if (open) open.blank = false;
  }

  function tagError(name: string): LiquidSyntaxError {
    const message = UNSUPPORTED.includes(name)
      ? `Tag ${describeSource(name)} is not supported`
      : name === 'else' || name === 'elsif' || name.startsWith('end')
        ? `Unexpected tag ${describeSource(name)}, ${open ? `expected {% end${open.name} %}` : 'no block is open'}`
        : `Unknown tag ${describeSource(name)}`;
    return syntaxError({ line, column }, message);
  }

  const unclosedBlock = (open: OpenBlock) =>
    syntaxError(
      open,
      `Tag "${open.name}" was never closed with {% end${open.name} %}`
    );

  for (const token of tokenize(template)) {
    if (token.type === 'text') {
      appendText(token);
      continue;
    }
    locate(token.start);
    if (token.type === 'output') appendOutput(token);
    else parseTag(token);
  }
  if (open) throw unclosedBlock(open);
  return root;
}
