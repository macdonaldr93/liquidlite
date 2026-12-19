import { compare, isBlank, isEmpty } from './compare.ts';
import {
  describeSource,
  isLimitError,
  isOwnError,
  LiquidLimitError,
  LiquidRenderError,
} from './errors.ts';
import { escapeHtml, isSafe, safe, unwrapSafe } from './escape.ts';
import type { Expr, Key } from './expression.ts';
import { join } from './filters/array.ts';
import {
  addItems,
  addWork,
  hasTooManyDigits,
  isTooLong,
  limits,
  meter,
  position,
  withLimits,
} from './limits.ts';
import { type Items, lookupPath, loopItems, toPlainJs } from './lookup.ts';
import { calculate, leadingInteger, toInteger, WholeFloat } from './numbers.ts';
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
import { toOutput } from './print.ts';
import { lineColumn } from './text.ts';
import { isPlainObject, newWalk, Range, textCost, truthy } from './values.ts';

/** What a render reads and changes as it walks the tree. */
interface Context {
  variables: object;
  /** Whether `variables` is a plain object, found once per render. */
  plainVariables: boolean;
  /**
   * Each enclosing loop's forloop and variable, at the slots parsing gave
   * them, looked up before `variables`.
   */
  slots: unknown[];
  /**
   * What assign and capture set, looked up after loop slots and before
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
type PathExpr = Extract<Expr, { kind: 'path' | 'local' }>;
type LogicExpr = Extract<Expr, { kind: 'logic' }>;

function matches(predicate: Predicate, value: unknown): boolean {
  return predicate.name === 'empty' ? isEmpty(value) : isBlank(value);
}

function moveTo(node: { line: number; column: number }): void {
  position.line = node.line;
  position.column = node.column;
}

/** Where a root that isn't a loop slot is looked up. */
function scopeOf(name: unknown, context: Context): object {
  const { assigns, variables } = context;
  if (typeof name !== 'string') return variables;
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
    case 'path':
      return evaluatePath(expr, context);
    case 'range':
      return range(expr, context);
    case 'compare':
      return evaluateCompare(expr, context);
    case 'logic':
      return evaluateLogic(expr, context);
  }
}

/**
 * Loop slots are found while parsing, and always set inside their loop. A
 * computed name may name one, or anything else, which may have been
 * assigned.
 */
function evaluatePath(expr: PathExpr, context: Context): unknown {
  if (expr.kind === 'local') {
    return lookupSlot(expr.names, expr.slot, expr.keys, context);
  }
  const { root, keys, names } = expr;
  const name = typeof root === 'string' ? root : evaluatePlain(root, context);
  if (names !== undefined && typeof name === 'string') {
    const slot = names.lastIndexOf(name);
    if (slot !== -1) return lookupSlot(names, slot, keys, context);
  }
  const scope = scopeOf(name, context);
  // Only a name is read as an own key; assigns is a Map.
  const plainScope =
    typeof name === 'string' &&
    scope === context.variables &&
    context.plainVariables;
  return lookupPath(scope, name, keys, evaluatePlain, context, plainScope);
}

/**
 * A function in a slot is called, as a function in an object is called with
 * its owner, with the loop values in scope by name as `this`: never the slots
 * themselves.
 */
function lookupSlot(
  names: readonly string[],
  slot: number,
  keys: Key[],
  context: Context
): unknown {
  const { slots } = context;
  return typeof slots[slot] === 'function'
    ? lookupPath(
        loopScope(names, slots),
        names[slot],
        keys,
        evaluatePlain,
        context,
        true
      )
    : lookupPath(slots, slot, keys, evaluatePlain, context, true);
}

/** The loop values in scope by name, the innermost of a name winning. */
function loopScope(names: readonly string[], slots: unknown[]): object {
  const scope = Object.create(null) as Record<string, unknown>;
  names.forEach((name, slot) => {
    scope[name] = slots[slot];
  });
  return scope;
}

/** A loop rather than recursion: chains can be as long as the template. */
function evaluateLogic(expr: LogicExpr, context: Context): unknown {
  let node: Expr = expr;
  while (node.kind === 'logic') {
    const result = truthy(evaluate(node.left, context));
    if (result === (node.op === 'or')) return result;
    node = node.right;
  }
  return evaluate(node, context);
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

function evaluatePlain(expr: Expr, context: Context): unknown {
  return unwrapSafe(evaluate(expr, context));
}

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
    : toInteger(value);
}

function range({ from, to }: RangeExpr, context: Context): Range {
  const literal = from.kind === 'literal' && to.kind === 'literal';
  const start = rangeBound(from, literal, context);
  const end = rangeBound(to, literal, context);
  if (start === undefined || end === undefined) {
    throw new LiquidRenderError('Range bounds must be integers', position);
  }
  return new Range(start, end);
}

/** Escapes what an output prints, item by item, except safe items. */
function escapeItem(item: unknown, text: string): string {
  return isSafe(item) ? text : escapeHtml(text);
}

type Argument = (expr: Expr, context: Context) => unknown;

function keepSafe(value: unknown): unknown {
  return typeof value === 'string'
    ? safe(value)
    : Array.isArray(value)
      ? value.map((item: unknown) =>
          typeof item === 'string' ? safe(item) : item
        )
      : value;
}

/**
 * Whether printing `value` could give HTML that no one escaped: text, or an
 * array, hash or host object, which can hold text. A whole float or a range
 * prints only digits.
 */
function mayHoldHtml(value: unknown): boolean {
  return (
    typeof value === 'string' ||
    (typeof value === 'object' &&
      value !== null &&
      !(value instanceof WholeFloat) &&
      !(value instanceof Range))
  );
}

/** Where `call`'s name is, worked out only for an error. */
function callAt({ template, start }: Call) {
  return lineColumn(template, start);
}

/** A custom filter's limit errors point at it, a built-in's at its tag. */
function filterAt(call: Call) {
  return call.custom ? callAt(call) : position;
}

/**
 * The items of an array join is given, or undefined for anything else. They
 * are read once, so a getter can't give a safe item when they are checked
 * and another when they are joined.
 */
function joinItems(input: unknown): unknown[] | undefined {
  if (!Array.isArray(input)) return undefined;
  if (input.length > limits.length) {
    throw new LiquidLimitError('length', limits.length, position);
  }
  return Array.from(input as unknown[]);
}

/** See ESCAPING. */
function applyEscaping(call: Call, input: unknown, context: Context): unknown {
  if (call.keepsSafe) return applyKeepingSafe(call, input, context);
  return apply(
    call,
    call.escapes ? input : unwrapSafe(input),
    evaluatePlain,
    context
  );
}

const SAFE = 1;
const DATA = 2;

/**
 * SAFE for a safe value, DATA for an array, hash or host object, which may
 * hold text no one escaped, and 0 for anything else.
 */
function htmlFlags(value: unknown): number {
  if (isSafe(value)) return SAFE;
  return typeof value !== 'string' && mayHoldHtml(value) ? DATA : 0;
}

function flagsOf(values: readonly unknown[]): number {
  let flags = 0;
  for (const value of values) flags |= htmlFlags(value);
  return flags;
}

/** A value as HTML: text is escaped, and a safe value is its HTML. */
function toHtml(value: unknown): unknown {
  if (isSafe(value)) return value.html;
  return typeof value === 'string' ? escapeHtml(value) : value;
}

/**
 * See ESCAPING. The input and arguments are all HTML or all text: HTML when a
 * safe value is among them and no data is, so the result is HTML too.
 */
function applyKeepingSafe(
  call: Call,
  input: unknown,
  context: Context
): unknown {
  const { fn, args, keywords } = call;
  const items = fn === join ? joinItems(input) : undefined;
  if (items !== undefined || keywords || args.length > 1) {
    return applyAsOneKind(
      call,
      items ?? input,
      argumentsOf(call, evaluateCharged, context)
    );
  }
  // The common calls skip building arrays.
  if (args.length === 0) {
    return isSafe(input) ? applyAsOneKind(call, input, []) : fn(input);
  }
  const arg = evaluate(args[0], context) ?? null;
  if (!isSafe(arg) && !isSafe(input)) return fn(input, chargeRead(arg));
  chargeRead(unwrapSafe(arg));
  return applyAsOneKind(call, input, [arg]);
}

/** A safe argument's text is read too, as chargeRead charges for text. */
function evaluateCharged(expr: Expr, context: Context): unknown {
  const value = evaluate(expr, context);
  if (isSafe(value)) meter.workSpent += value.html.length;
  return value;
}

/** `input` is join's items when an array, and keywords come last. */
function applyAsOneKind(
  call: Call,
  input: unknown,
  values: unknown[]
): unknown {
  const items = call.fn === join && Array.isArray(input) ? input : undefined;
  const options = call.keywords
    ? (values.pop() as Record<string, unknown>)
    : undefined;
  const flags =
    (items ? flagsOf(items) : htmlFlags(input)) |
    flagsOf(values) |
    (options ? flagsOf(Object.values(options)) : 0);
  if ((flags & SAFE) === 0) {
    if (options) values.push(options);
    return call.fn(input, ...values);
  }
  const asHtml = flags === SAFE;
  const convert = asHtml ? toHtml : unwrapSafe;
  const converted = values.map(convert);
  if (options) {
    for (const name in options) options[name] = convert(options[name]);
    converted.push(options);
  }
  const first = items ? (asHtml ? items.map(toHtml) : items) : convert(input);
  const result = call.fn(first, ...converted);
  return asHtml ? keepSafe(result) : result;
}

/** Calling then would run code the template doesn't wait for. */
function isThenable(value: unknown): boolean {
  return (
    ((typeof value === 'object' && value !== null) ||
      typeof value === 'function') &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

/** See ESCAPING. */
function applyCustom(call: Call, input: unknown, context: Context): unknown {
  const { fn, args, keywords, name } = call;
  // Made only for calls with arguments, which share the input's read limit.
  const walk = args.length > 0 || keywords ? newWalk() : undefined;
  const plainInput = toPlainJs(input, walk) ?? null;
  const values = argumentsOf(
    call,
    (expr) => toPlainJs(evaluate(expr, context), walk),
    context
  );
  let result: unknown;
  try {
    result = fn(plainInput, ...values);
  } catch (cause) {
    // A LiquidError too: one from a template the filter renders points into
    // that template, and one the filter makes can claim any position.
    throw isLimitError(cause)
      ? cause
      : new LiquidRenderError(
          `Filter ${describeSource(name)} threw an error`,
          callAt(call),
          { cause }
        );
  }
  return checkedResult(call, result);
}

/** A custom filter's result must be ready now, and within the length limit. */
function checkedResult(call: Call, result: unknown): unknown {
  if (isThenable(result)) {
    throw new LiquidRenderError(
      `Filter ${describeSource(call.name)} returned a promise; filters must be synchronous`,
      callAt(call)
    );
  }
  if (Array.isArray(result) && addItems(result.length)) {
    throw new LiquidLimitError('length', limits.length, callAt(call));
  }
  return result;
}

/**
 * Checks the length of every string or BigInt result here, so no filter,
 * built-in or custom, can build one past the length limit. Data and custom
 * filters can be Proxies that throw anywhere, so one try covers it all.
 */
function filter(call: Call, input: unknown, context: Context): unknown {
  try {
    const result = call.custom
      ? applyCustom(call, input, context)
      : applyEscaping(call, input, context);
    const value = unwrapSafe(result);
    if (
      typeof value === 'string'
        ? isTooLong(value)
        : typeof value === 'bigint' && hasTooManyDigits(value)
    ) {
      throw new LiquidLimitError('length', limits.length, filterAt(call));
    }
    const readCost = textCost(input);
    const madeCost = Array.isArray(value) ? value.length : textCost(value);
    if (addWork(1 + readCost + madeCost)) {
      throw new LiquidLimitError('work', meter.workLimit, filterAt(call));
    }
    return result;
  } catch (cause) {
    throw isOwnError(cause)
      ? cause
      : new LiquidRenderError(
          `Filter ${describeSource(call.name)} threw an error`,
          callAt(call),
          { cause }
        );
  }
}

/** Passes only the arguments the template gives. */
function apply(
  call: Call,
  input: unknown,
  argument: Argument,
  context: Context
): unknown {
  const { fn, args, keywords } = call;
  // Most calls pass one argument or none, and skip building an array.
  if (keywords || args.length > 1) {
    return fn(input, ...argumentsOf(call, argument, context));
  }
  return args.length === 0
    ? fn(input)
    : fn(input, chargeRead(argument(args[0], context) ?? null));
}

/** An argument's text is read too, so it costs its length. */
function chargeRead(value: unknown): unknown {
  meter.workSpent += textCost(value);
  return value;
}

/**
 * Keywords arrive last, as one null-prototype object. A missing variable is
 * nil, so only an argument left out is undefined and takes its default.
 */
function argumentsOf(
  { args, keywords }: Call,
  argument: Argument,
  context: Context
): unknown[] {
  const values: unknown[] = [];
  for (const arg of args)
    values.push(chargeRead(argument(arg, context) ?? null));
  if (keywords) {
    const options = Object.create(null) as Record<string, unknown>;
    for (const [name, expr] of keywords) {
      options[name] = chargeRead(argument(expr, context) ?? null);
    }
    values.push(options);
  }
  return values;
}

/**
 * Stops at a break or continue, leaving it for the loop to take. A break or
 * continue outside a loop stops the rest of the template. Blocks recurse,
 * which is safe because parsing caps how deeply they nest.
 */
function renderNodes(nodes: Node[], context: Context): string {
  let out = '';
  for (const node of nodes) {
    if (typeof node === 'string') {
      // Counted before appending, like outputs, so text repeated by loops
      // can't build a string longer than the engine can hold.
      if ((context.usage.length += node.length) > limits.length) {
        throw new LiquidLimitError('length', limits.length, position);
      }
      out += node;
    } else if (node.type === 'output') {
      out += renderOutput(node, context);
    } else {
      if (node.type === 'if' || node.type === 'case')
        out += renderBranches(node, context);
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
  moveTo(node);
  if (++meter.workSpent > meter.workCeiling) {
    throw new LiquidLimitError('work', meter.workLimit, position);
  }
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
    throw new LiquidLimitError('length', limits.length, position);
  }
  return text;
}

/**
 * An if renders its first passing branch. A case renders every passing
 * branch, and an else when none passed before it, stopping at a break or
 * continue, which the enclosing loop then takes.
 */
function renderBranches(node: IfNode | CaseNode, context: Context): string {
  let out = '';
  let matched = false;
  for (const branch of node.branches) {
    if (branch.test) {
      moveTo(branch);
      if (++meter.workSpent > meter.workCeiling) {
        throw new LiquidLimitError('work', meter.workLimit, position);
      }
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
  const text = unwrapSafe(value);
  if (typeof text === 'string' && isTooLong(text)) {
    throw new LiquidLimitError('length', limits.length, position);
  }
  (context.assigns ??= new Map()).set(
    node.name,
    node.safe && typeof value === 'string' ? safe(value) : value
  );
}

/** A limit or offset: undefined for nil, else an integer. */
function loopAttribute(
  expr: Expr | undefined,
  name: 'Limit' | 'Offset',
  context: Context
): number | bigint | undefined {
  if (expr === undefined) return undefined;
  const value = evaluatePlain(expr, context);
  if (value == null) return undefined;
  const whole = toInteger(value);
  if (whole === undefined) {
    throw new LiquidRenderError(`${name} must be an integer`, position);
  }
  return whole;
}

/** Where a loop starts: its offset, or where the last loop of its name ended. */
function loopOffset(node: ForNode, context: Context): number | bigint {
  return node.offset === 'continue'
    ? (context.resumeAt[node.name] ?? 0)
    : (loopAttribute(node.offset, 'Offset', context) ?? 0);
}

function renderFor(node: ForNode, context: Context): string {
  moveTo(node);
  const from = loopOffset(node, context);
  const collection = evaluate(node.collection, context);
  const limit = loopAttribute(node.limit, 'Limit', context);
  // One more item than passes remain, so the pass past the limit throws.
  const items = loopItems(
    collection,
    from > 0 ? Number(from) : 0,
    limit === undefined
      ? Infinity
      : Math.max(Number(calculate(from, limit, '+')), 0),
    node.reversed,
    meter.passCeiling - meter.passes + 1
  );
  // Reading the bounds and items costs, as can the passes of loops before.
  if (meter.workSpent > meter.workCeiling) {
    throw new LiquidLimitError('work', meter.workLimit, node);
  }
  // A range too long for a float has Infinity items, which no BigInt holds.
  const count = Math.min(items.length, Number.MAX_VALUE);
  context.resumeAt[node.name] = calculate(from, count, '+');
  if (items.length > 0) return renderPasses(node, items, context);
  return node.else ? renderNodes(node.else, context) : '';
}

/** Renders the body once per item, until a break. */
function renderPasses(node: ForNode, items: Items, context: Context): string {
  const { length } = items;
  const { slot } = node;
  const { slots, forloop: parentloop } = context;
  const firstPass = meter.passes;
  let out = '';
  for (let i = 0; i < length; i++) {
    if (++meter.passes > meter.passCeiling) {
      moveTo(node);
      throw new LiquidLimitError('iterations', limits.iterations, position);
    }
    // A pass gets its own forloop, which nested loops keep as parentloop.
    const forloop = forloopFor(node.name, i, length, parentloop);
    context.forloop = slots[slot] = forloop;
    slots[slot + 1] = items.at(i);
    out += renderNodes(node.body, context);
    const { interrupt } = context;
    context.interrupt = undefined;
    if (interrupt === 'break') break;
  }
  // Each pass costs one unit of work, charged once the loop ends rather
  // than pass by pass, which costs loops measurably. Iterations caps the
  // passes until then.
  meter.workSpent += meter.passes - firstPass;
  // Slots need no restoring: once the loop ends, only slots before its own
  // are read.
  context.forloop = parentloop;
  return out;
}

function forloopFor(
  name: string,
  index: number,
  length: number,
  parentloop: Forloop | undefined
): Forloop {
  return {
    first: index === 0,
    index: index + 1,
    index0: index,
    last: index === length - 1,
    length,
    name,
    parentloop,
    rindex: length - index,
    rindex0: length - index - 1,
  };
}

/**
 * Checked once per render rather than on every lookup, which costs renders
 * measurably. Own keys are still read with Object.hasOwn, so data that
 * changes the prototype mid-render can't expose inherited keys. A Proxy's
 * trap can throw, leaving each lookup to check, and throw, as it reads.
 */
function isPlainScope(variables: object): boolean {
  try {
    return isPlainObject(variables);
  } catch {
    return false;
  }
}

/**
 * Renders `nodes` with `variables` under the limits `under`, by default
 * those in force. Throws LiquidRenderError, or
 * LiquidLimitError when data nests too deeply, output grows too long, loops
 * pass too often or the work runs out, positioned at the output, branch,
 * loop or filter being evaluated.
 */
export function render(
  nodes: Node[],
  variables: object,
  under = limits
): string {
  return withLimits(
    under,
    () =>
      renderNodes(nodes, {
        variables,
        plainVariables: isPlainScope(variables),
        slots: [],
        assigns: undefined,
        usage: { length: 0 },
        forloop: undefined,
        interrupt: undefined,
        resumeAt: Object.create(null) as Record<string, number | bigint>,
      }),
    true
  );
}
