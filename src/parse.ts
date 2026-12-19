import {
  describeSource,
  LiquidLimitError,
  LiquidRenderError,
  LiquidSyntaxError,
} from './errors.ts';
import {
  parseAssign,
  parseCapture,
  parseCase,
  parseCondition,
  parseFor,
  parseNothing,
  parseOutput,
  parseWhen,
  type Expr,
  type ForMarkup,
  type FilterCall,
  type Output,
} from './expression.ts';
import { HTML } from './filters/html.ts';
import {
  builtinArity,
  ESCAPING,
  isDecoder,
  type Filter,
  type FilterTable,
} from './filters/index.ts';
import { limits, position } from './limits.ts';
import { isSpace, lineColumn } from './text.ts';
import { tokenize, type Token } from './tokenize.ts';

/** A position in the template, for errors raised while rendering. */
interface At {
  line: number;
  column: number;
}

/** One if, elsif or else of an if or unless, or one value of a when. */
interface Branch extends At {
  /** Undefined for else. */
  test: Expr | undefined;
  /** True for the first branch of an unless. */
  negate: boolean;
  body: Node[];
}

/** A filter call, bound to the function that runs it. */
export interface Call {
  name: string;
  fn: Filter;
  args: Expr[];
  /** In source order; undefined when there are none. */
  keywords: [string, Expr][] | undefined;
  /** Whether fn came from the filters option and isn't a built-in. */
  custom: boolean;
  /** Whether it is one of ESCAPING. */
  escapes: boolean;
  /** Whether fn is a built-in decoder, whose result is never safe. */
  decodes: boolean;
  /** Whether a safe input's result stays safe: see ESCAPING. */
  keepsSafe: boolean;
  /**
   * The offset of its name in `template`. Errors turn it into a line and
   * column, so parsing never has to.
   */
  start: number;
  template: string;
}

/**
 * A node of the template. Outputs are positioned at their `{{`, and branches
 * and loops at their tag name. A block whose bodies hold only whitespace
 * prints nothing, so its whitespace-only text is dropped. `escape` marks an
 * output whose result is escaped as it prints.
 */
export type Node =
  | string
  | OutputNode
  | IfNode
  | ForNode
  | CaseNode
  | AssignNode
  | CaptureNode
  | InterruptNode;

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
  /** The loop slot of its forloop; its variable takes the next. */
  slot: number;
  body: Node[];
  else: Node[] | undefined;
}

/**
 * A case. Each when value is a branch, testing `subject == value`, and the
 * branches of one when share its body. Every branch that passes renders, and
 * an else renders when none has passed before it.
 */
export interface CaseNode {
  type: 'case';
  subject: Expr;
  branches: Branch[];
}

/** An assign. `safe` marks a value stored safe: see ESCAPING. */
export interface AssignNode extends At {
  type: 'assign';
  name: string;
  expr: Expr;
  filters: Call[];
  safe: boolean;
}

/** A capture: stores what its body prints, safe when `safe`. */
export interface CaptureNode {
  type: 'capture';
  name: string;
  body: Node[];
  safe: boolean;
}

/** A break or continue, which stops the innermost loop's current pass. */
export interface InterruptNode {
  type: 'break' | 'continue';
}

type TextToken = Extract<Token, { type: 'text' }>;
type OutputToken = Extract<Token, { type: 'output' }>;
type TagToken = Extract<Token, { type: 'tag' }>;

type BlockNode = IfNode | ForNode | CaseNode | CaptureNode;

interface OpenBlock extends At {
  name: string;
  /** The name of its end tag. */
  end: string;
  block: Block;
  node: BlockNode;
  /** One per clause, in order; the last is the one being parsed. */
  bodies: Node[][];
  blank: boolean;
}

type TagHandler = (tag: TagToken) => void;
type OpenHandler = (tag: TagToken, block: Block) => void;
type ClauseHandler = (open: OpenBlock, tag: TagToken) => void;

interface Block {
  open: OpenHandler;
  /** The tags allowed before the end tag, in the order errors list them. */
  clauses: Map<string, ClauseHandler>;
  /** Returns whether the block leaves its parent blank. */
  close?: (closed: OpenBlock) => boolean;
}

/** A Map, so no template-supplied name reaches a prototype. */
function table<T>(entries: Record<string, T>): Map<string, T> {
  return new Map(Object.entries(entries));
}

const UNSUPPORTED = new Set([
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
]);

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
export function arityMessage(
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
 * `fn`, or a failing filter when `call` passes it the wrong number of
 * arguments, so the error comes only if the output renders.
 */
function checkArity(call: FilterCall, fn: Filter): Filter {
  const { name, args, keywords } = call;
  const min = fn.length - 1;
  const message = arityMessage(
    name,
    args.length + (keywords ? 1 : 0),
    min,
    builtinArity(fn) ?? min
  );
  if (message === undefined) return fn;
  return () => {
    throw new LiquidRenderError(message, position);
  };
}

/**
 * Binds `call` to a custom filter, or else a built-in one, from the filters
 * option or the built-in table.
 */
function bindFilter(call: FilterCall): Call {
  const { name, args, keywords, start } = call;
  // The tables have no prototype, so only names they were given are found.
  const given = customFilters?.[name];
  const custom = given !== undefined && builtinArity(given) === undefined;
  const fn = given ?? builtins[name];
  if (!fn) {
    // Only the core entry has no more than the HTML filters built in.
    const hint =
      builtins === HTML
        ? '; built-in filters are imported from @bloombug/liquidlite/filters'
        : '';
    throw new LiquidSyntaxError(
      `Unknown filter ${describeSource(name)}${hint}`,
      lineColumn(template, start)
    );
  }
  const escapes = ESCAPING.includes(name);
  const decoding = isDecoder(fn);
  return {
    name,
    fn: custom ? fn : checkArity(call, fn),
    args,
    keywords,
    custom,
    escapes,
    decodes: decoding,
    keepsSafe: !custom && escape && !escapes && !decoding,
    start,
    template,
  };
}

/**
 * Binds an output's filters, throwing for one that doesn't exist. Once an
 * escaping filter takes charge, the filters after it pass text and HTML on as
 * they are, since the author now owns escaping.
 */
function bindFilters({ filters }: Output): Call[] {
  let charge = false;
  return filters.map((filterCall) => {
    const call = bindFilter(filterCall);
    if (charge) call.keepsSafe = false;
    charge = chargeAfter(charge, call);
    return call;
  });
}

/**
 * Whether an escaping filter comes after the last decoding or custom one. A
 * custom filter can return anything, so it hands escaping back.
 */
function takesCharge(calls: Call[]): boolean {
  return calls.reduce(chargeAfter, false);
}

function chargeAfter(charge: boolean, { escapes, custom, decodes }: Call) {
  return escapes || (charge && !custom && !decodes);
}

// Parser state lives in module variables, as in expression.ts: parsing is
// synchronous and calls no host code, so it never re-enters itself, and the
// tag tables below are built once rather than on every compile. begin()
// resets it all.
let template: string;
let escape: boolean;
/** Custom filters, which take precedence over built-in ones. */
let customFilters: FilterTable | undefined;
/** The built-in filters, by name. */
let builtins: FilterTable;
let root: Node[];
// Open blocks live here rather than on the call stack, so parsing never
// recurses.
let stack: OpenBlock[];
/** The names of the loop slots enclosing loop bodies set. */
let locals: string[];
/** The innermost open block. */
let open: OpenBlock | undefined;
let body: Node[];
// Tokens arrive in order, so the line of each is found by moving forward
// from the last.
let line: number;
let lineStart: number;
let newline: number;
let column: number;

/**
 * Parses `source` into nodes. Throws LiquidSyntaxError for a template that
 * isn't valid, and LiquidLimitError when blocks nest too deeply. With
 * `escape`, each output escapes HTML unless its filter chain takes charge.
 * `filters` are custom filters, which take precedence over the built-in
 * filters `builtInTable`.
 */
export function parse(
  source: string,
  options: { escape?: boolean; filters?: FilterTable | undefined } = {},
  builtInTable: FilterTable = HTML
): Node[] {
  begin(source, options.escape ?? true, options.filters, builtInTable);
  for (const token of tokenize(source)) {
    if (token.type === 'text') {
      appendText(token);
      continue;
    }
    locate(token.start);
    if (token.type === 'output') appendOutput(token);
    else parseTag(token);
  }
  if (open) {
    throw new LiquidSyntaxError(
      `Tag "${open.name}" was never closed with {% end${open.name} %}`,
      open
    );
  }
  return root;
}

function begin(
  source: string,
  escapes: boolean,
  filters: FilterTable | undefined,
  builtInTable: FilterTable
): void {
  template = source;
  escape = escapes;
  customFilters = filters;
  builtins = builtInTable;
  body = root = [];
  stack = [];
  locals = [];
  open = undefined;
  line = column = 1;
  lineStart = 0;
  newline = template.indexOf('\n');
}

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

function appendText({ value, raw }: TextToken): void {
  body.push(value);
  if (open?.blank === true && (raw || !isBlankText(value))) {
    open.blank = false;
  }
}

function appendOutput({ offset, end }: OutputToken): void {
  const output = parseOutput(template, offset, end, locals);
  const filters = bindFilters(output);
  body.push({
    type: 'output',
    expr: output.expr,
    filters,
    // Escaped as it prints, unless a filter takes charge: see ESCAPING.
    escape: escape && !takesCharge(filters),
    line,
    column,
  });
  if (open) open.blank = false;
}

/** Assigns print nothing, so they leave a block blank. */
function appendAssign({ offset, end }: TagToken): void {
  const markup = parseAssign(template, offset, end, locals);
  const filters = bindFilters(markup);
  body.push({
    type: 'assign',
    name: markup.name,
    expr: markup.expr,
    filters,
    safe: escape && takesCharge(filters),
    line,
    column,
  });
}

function parseTag(tag: TagToken): void {
  const { name } = tag;
  // Compared before any lookup, as hashing a new name is a measurable share
  // of parsing.
  if (name === open?.end) {
    closeBlock(open);
    return;
  }
  const block = BLOCKS.get(name);
  if (block) {
    openBlock(block, tag);
    return;
  }
  const clause = open?.block.clauses.get(name);
  if (open && clause) {
    continueBlock(open, clause, tag);
    return;
  }
  const standalone = STANDALONE.get(name);
  if (!standalone) {
    throw new LiquidSyntaxError(badTagMessage(name), { line, column });
  }
  standalone(tag);
}

function openBlock(block: Block, tag: TagToken): void {
  if (stack.length >= limits.depth) {
    throw new LiquidLimitError('depth', limits.depth, { line, column });
  }
  block.open(tag, block);
}

function enterBlock(
  { name }: TagToken,
  block: Block,
  node: BlockNode,
  first: Node[]
): void {
  body.push(node);
  open = {
    name,
    end: `end${name}`,
    block,
    node,
    bodies: [first],
    blank: true,
    line,
    column,
  };
  stack.push(open);
  body = first;
}

function openIf(tag: TagToken, block: Block): void {
  const { name, offset, end } = tag;
  const first: Branch = {
    test: parseCondition(template, offset, end, locals),
    negate: name === 'unless',
    body: [],
    line,
    column,
  };
  enterBlock(tag, block, { type: 'if', branches: [first] }, first.body);
}

function openFor(tag: TagToken, block: Block): void {
  const { offset, end } = tag;
  const node: ForNode = {
    type: 'for',
    // Parsed before the loop opens, so its collection can't see its own
    // variable.
    ...parseFor(template, offset, end, locals),
    slot: locals.length,
    body: [],
    else: undefined,
    line,
    column,
  };
  enterBlock(tag, block, node, node.body);
  updateLocals();
}

/** Text and tags before the first when are parsed, then never rendered. */
function openCase(tag: TagToken, block: Block): void {
  const subject = parseCase(template, tag.offset, tag.end, locals);
  enterBlock(tag, block, { type: 'case', subject, branches: [] }, []);
}

function openCapture(tag: TagToken, block: Block): void {
  const node: CaptureNode = {
    type: 'capture',
    name: parseCapture(template, tag.offset, tag.end),
    body: [],
    safe: escape,
  };
  enterBlock(tag, block, node, node.body);
}

/**
 * Names the slots of the open loop bodies. A new array each time, as
 * expressions keep the one they were parsed with.
 */
function updateLocals(): void {
  locals = [];
  for (const { node } of stack) {
    if (node.type === 'for' && node.else === undefined) {
      // The variable comes last, so one named forloop hides the forloop.
      locals.push('forloop', node.variable);
    }
  }
}

/** Starts the next clause of `block`, such as an elsif or else. */
function continueBlock(
  block: OpenBlock,
  clause: ClauseHandler,
  tag: TagToken
): void {
  body = [];
  block.bodies.push(body);
  clause(block, tag);
}

/**
 * A branch of the current body. Every branch has the same keys in the same
 * order, so the renderer sees one shape.
 */
function branch(test: Expr | undefined): Branch {
  return {
    test,
    negate: false,
    body,
    line,
    column,
  };
}

function addBranch({ node }: OpenBlock, { offset, end }: TagToken): void {
  const test = parseCondition(template, offset, end, locals);
  (node as IfNode).branches.push(branch(test));
}

/** Branches after an else are parsed but never reached. */
function addElse({ node }: OpenBlock): void {
  (node as IfNode | CaseNode).branches.push(branch(undefined));
}

/** Unlike an if's else, a case's else takes no markup. */
function addCaseElse(block: OpenBlock, { offset, end }: TagToken): void {
  parseNothing(template, offset, end);
  addElse(block);
}

/** Adds a branch for each value of a when. */
function addWhen({ node }: OpenBlock, { offset, end }: TagToken): void {
  const { subject, branches } = node as CaseNode;
  for (const value of parseWhen(template, offset, end, locals)) {
    branches.push(
      branch({ kind: 'compare', op: '==', left: subject, right: value })
    );
  }
}

/**
 * A loop's else is outside its scope. A second else empties it and ends
 * the loop, so what follows belongs to the enclosing body.
 */
function addLoopElse(block: OpenBlock): void {
  const node = block.node as ForNode;
  const ended = node.else !== undefined;
  node.else = body;
  if (ended) closeBlock(block);
  else updateLocals();
}

function closeBlock(closed: OpenBlock): void {
  stack.pop();
  const blank = (closed.block.close ?? dropBlankText)(closed);
  open = stack.at(-1);
  if (open) {
    open.blank &&= blank;
    body = open.bodies[open.bodies.length - 1];
  } else {
    body = root;
  }
}

/** A block that prints only whitespace prints nothing at all. */
function dropBlankText({ blank, bodies }: OpenBlock): boolean {
  if (blank) bodies.forEach(dropText);
  return blank;
}

function leaveLoop(closed: OpenBlock): boolean {
  updateLocals();
  return dropBlankText(closed);
}

/** A capture keeps its text, and prints nothing where it stands. */
function keepText(): boolean {
  return true;
}

function appendInterrupt({ name }: TagToken): void {
  body.push({ type: name as InterruptNode['type'] });
  if (open) open.blank = false;
}

/** The clauses a block still takes: a loop's else is its last. */
function clausesLeft({ block, node }: OpenBlock): string[] {
  return node.type === 'for' && node.else ? [] : [...block.clauses.keys()];
}

/**
 * Such as `{% when %}, {% else %} or {% endcase %}` for a misplaced clause,
 * or only the end tag for a mismatched end.
 */
function expectedTags(block: OpenBlock, end: boolean): string {
  const tags = [...(end ? [] : clausesLeft(block)), block.end].map(
    (tag) => `{% ${tag} %}`
  );
  const last = tags.pop() ?? '';
  return tags.length > 0 ? `${tags.join(', ')} or ${last}` : last;
}

/** Why the tag `name` can't stand here. */
function badTagMessage(name: string): string {
  const tag = describeSource(name);
  if (UNSUPPORTED.has(name)) return `Tag ${tag} is not supported`;
  const end = name.startsWith('end');
  if (!end && name !== 'else' && name !== 'elsif' && name !== 'when') {
    return `Unknown tag ${tag}`;
  }
  const expected = open
    ? `expected ${expectedTags(open, end)}`
    : 'no block is open';
  return `Unexpected tag ${tag}, ${expected}`;
}

const BRANCHES = /* @__PURE__ */ table({ elsif: addBranch, else: addElse });
const BLOCKS = /* @__PURE__ */ table<Block>({
  if: { open: openIf, clauses: BRANCHES },
  unless: { open: openIf, clauses: BRANCHES },
  for: {
    open: openFor,
    clauses: /* @__PURE__ */ table({ else: addLoopElse }),
    close: leaveLoop,
  },
  case: {
    open: openCase,
    clauses: /* @__PURE__ */ table({ when: addWhen, else: addCaseElse }),
  },
  capture: {
    open: openCapture,
    clauses: /* @__PURE__ */ table({}),
    close: keepText,
  },
});

const STANDALONE = /* @__PURE__ */ table<TagHandler>({
  assign: appendAssign,
  break: appendInterrupt,
  continue: appendInterrupt,
});
