import fc from 'fast-check';

/**
 * A generated template and its variables. The variables are in golden-file
 * form, with `$bigint` tags for integers past 2^53, so a case can be pasted
 * into test/shopify/cases as it is; decodeValue() turns them into JS values.
 */
export interface FuzzCase {
  template: string;
  variables: Record<string, unknown>;
}

export interface GrammarOptions {
  /** The highest range bound. Small by default, so Ruby never runs long. */
  maxRange?: number;
}

/** Where in a template a part is generated. */
interface Context {
  depth: number;
  inLoop: boolean;
}

const MAX_DEPTH = 4;
const KEYS = ['name', 'price', 'tags', 'size', 'first', 'a', 'b'] as const;
const LOCALS = ['x', 'y'] as const;
/** Variables holding a string, a key, a number and so on, plus one unset. */
const ROOTS = ['s', 't', 'k', 'n', 'd', 'list', 'items', 'h', 'v', 'missing'];

/**
 * Data text. Every `<` is followed by U+0001, which template text never
 * holds, so a property test can tell a `<` from data apart from one the
 * template's author wrote. The encoded forms decode to the same marker.
 */
export const DATA_LT = '<\u0001';
const DATA_PIECES = [
  `${DATA_LT}b>`,
  `${DATA_LT}/b>`,
  '%3C%01i%3E',
  'PAFpPg==',
  '&',
  '&lt;',
  '&amp;',
  '"',
  "'",
  '$&',
  '$1',
  '$$',
  "$'",
  ' ',
  '  ',
  '\n',
  ',',
  '-',
  'a',
  'B',
  'ab',
  'é',
  'ß',
  '😀',
  '𝔘',
];
const TEXT_PIECES = [
  'a',
  'Hi ',
  ' ',
  '\n',
  '  \n ',
  '<b>',
  '</b>',
  '&',
  '{',
  '}',
  '%',
  '-',
  '😀',
];
const LITERAL_PIECES = ['a', 'b', ' ', ',', '<i>', '&', '$&', '$1', 'é', '😀'];

function join(parts: readonly string[]): string {
  return parts.join('');
}

function joinedPieces(from: readonly string[], maxLength: number) {
  return fc.array(fc.constantFrom(...from), { maxLength }).map(join);
}

// Values

const dataString = joinedPieces(DATA_PIECES, 6);

const safeInteger = fc.oneof(
  { arbitrary: fc.integer({ min: -10, max: 100 }), weight: 4 },
  fc.integer({ min: -Number.MAX_SAFE_INTEGER, max: Number.MAX_SAFE_INTEGER })
);

const bigInteger = fc
  .bigInt({ min: 2n ** 53n + 1n, max: 2n ** 70n })
  .chain((magnitude) => fc.constantFrom(magnitude, -magnitude))
  .map((value) => ({ $bigint: String(value) }));

const integer = fc.oneof({ arbitrary: safeInteger, weight: 5 }, bigInteger);

/** Never whole, since a whole float arrives as an integer. */
const decimal = fc
  .tuple(
    fc.integer({ min: -99_999, max: 99_999 }),
    fc.integer({ min: 1, max: 4 })
  )
  .map(([digits, places]) => digits / 10 ** places)
  .filter((value) => !Number.isInteger(value));

const scalar = fc.oneof(
  { arbitrary: dataString, weight: 4 },
  { arbitrary: integer, weight: 2 },
  decimal,
  fc.constantFrom(null, true, false)
);

/** Plain objects only: the golden decoder leaves any other object as it is. */
function hash(value: fc.Arbitrary<unknown>, maxKeys: number) {
  return fc.dictionary(fc.constantFrom(...KEYS), value, {
    maxKeys,
    noNullPrototype: true,
  });
}

const { value: dataValue } = fc.letrec<{ value: unknown }>((tie) => ({
  value: fc.oneof(
    { depthSize: 'small', maxDepth: 3 },
    { arbitrary: scalar, weight: 4 },
    fc.array(tie('value'), { maxLength: 4 }),
    hash(tie('value'), 3)
  ),
}));

const item = fc.record(
  {
    name: dataString,
    price: fc.oneof(integer, decimal),
    tags: fc.array(dataString, { maxLength: 3 }),
  },
  { requiredKeys: [], noNullPrototype: true }
);

const anyVariables = fc.record(
  {
    s: dataString,
    t: dataString,
    k: fc.constantFrom(...KEYS),
    n: integer,
    d: decimal,
    list: fc.array(scalar, { maxLength: 5 }),
    items: fc.array(item, { maxLength: 4 }),
    h: hash(dataValue, 4),
    v: dataValue,
  },
  { requiredKeys: [], noNullPrototype: true }
);

// Expressions

function quoted(text: string, quote: string): string {
  return `${quote}${text}${quote}`;
}

const stringLiteral = fc
  .tuple(joinedPieces(LITERAL_PIECES, 4), fc.constantFrom("'", '"'))
  .map(([text, quote]) => quoted(text, quote));

const integerLiteral = fc.oneof(
  { arbitrary: fc.integer({ min: -5, max: 20 }).map(String), weight: 5 },
  fc.constant('12345678901234567890')
);

const floatLiteral = fc.constantFrom('1.5', '-0.25', '2.0', '0.1', '10.0');

const keywordLiteral = fc.constantFrom(
  'nil',
  'true',
  'false',
  'empty',
  'blank'
);

function rangeLiteral(maxRange: number) {
  const bound = fc.integer({ min: -3, max: maxRange }).map(String);
  return fc.tuple(bound, bound).map(([from, to]) => `(${from}..${to})`);
}

function literal(maxRange: number) {
  return fc.oneof(
    { arbitrary: stringLiteral, weight: 3 },
    { arbitrary: integerLiteral, weight: 3 },
    floatLiteral,
    keywordLiteral,
    rangeLiteral(maxRange)
  );
}

const segment = fc.oneof(
  { arbitrary: fc.constantFrom(...KEYS).map((key) => `.${key}`), weight: 3 },
  fc.constantFrom('.size', '.first', '.last'),
  fc.constantFrom('[0]', '[1]', '[-1]', "['name']", '["a"]', '[k]')
);

const FORLOOP = ['index', 'index0', 'rindex', 'first', 'last', 'length'];

function root({ inLoop }: Context) {
  const names = [...ROOTS, ...LOCALS];
  const forloop = fc.constantFrom(...FORLOOP).map((key) => `forloop.${key}`);
  return inLoop
    ? fc.oneof({ arbitrary: fc.constantFrom(...names), weight: 5 }, forloop)
    : fc.constantFrom(...names);
}

/** Paths that hold something for most variables, so data gets printed. */
const LIKELY_PATHS = [
  'items[0].name',
  'items[1].tags',
  'x.name',
  'x.tags',
  'h.name',
];

function variablePath(context: Context) {
  const segments = fc.oneof(
    { arbitrary: fc.constant([]), weight: 2 },
    fc.array(segment, { minLength: 1, maxLength: 2 })
  );
  return fc.oneof(
    {
      arbitrary: fc
        .tuple(root(context), segments)
        .map(([name, s]) => name + join(s)),
      weight: 4,
    },
    fc.constantFrom(...LIKELY_PATHS)
  );
}

function operand(context: Context, maxRange: number) {
  return fc.oneof(
    { arbitrary: variablePath(context), weight: 3 },
    { arbitrary: literal(maxRange), weight: 2 }
  );
}

// Filters

function stringArg(context: Context) {
  return fc.oneof(
    { arbitrary: stringLiteral, weight: 3 },
    variablePath(context)
  );
}

/** Paths that usually hold an integer, so filters seldom reject them. */
const INTEGER_PATHS = ['n', 's.size', 'list.size'];
/** Paths that usually hold an array, as concat needs. */
const ARRAY_PATHS = ['list', 'list', 'items', 'items', 'x'];

function integerPath({ inLoop }: Context) {
  return fc.constantFrom(
    ...INTEGER_PATHS,
    ...(inLoop ? ['forloop.index'] : [])
  );
}

const smallInteger = fc.integer({ min: -3, max: 10 }).map(String);

/** For lengths and places, which must be integers. */
function integerArg(context: Context) {
  return fc.oneof({ arbitrary: smallInteger, weight: 4 }, integerPath(context));
}

/** For arithmetic, which takes any number. */
function numberArg(context: Context) {
  return fc.oneof(
    { arbitrary: smallInteger, weight: 4 },
    floatLiteral,
    fc.constantFrom('d', 'items[0].price'),
    integerPath(context)
  );
}

const arrayArg = fc.constantFrom(...ARRAY_PATHS);

const keyArg = fc.constantFrom(...KEYS).map((key) => quoted(key, "'"));

const NO_ARGUMENTS = [
  'abs',
  'base64_decode',
  'base64_encode',
  'base64_url_safe_decode',
  'base64_url_safe_encode',
  'capitalize',
  'ceil',
  'compact',
  'downcase',
  'escape',
  'escape_once',
  'first',
  'floor',
  'h',
  'join',
  'last',
  'lstrip',
  'newline_to_br',
  'reverse',
  'round',
  'rstrip',
  'size',
  'sort',
  'sort_natural',
  'squish',
  'strip',
  'strip_html',
  'strip_newlines',
  'sum',
  'uniq',
  'upcase',
  'url_decode',
  'url_encode',
];
const STRING_ARGUMENT = [
  'append',
  'prepend',
  'join',
  'split',
  'remove',
  'remove_first',
  'remove_last',
];
const NUMBER_ARGUMENT = [
  'plus',
  'minus',
  'times',
  'divided_by',
  'modulo',
  'at_least',
  'at_most',
];
const INTEGER_ARGUMENT = ['round', 'truncate', 'truncatewords', 'slice'];
const KEY_ARGUMENT = ['map', 'sort', 'sort_natural', 'sum', 'uniq', 'compact'];
const KEY_VALUE_ARGUMENTS = ['where', 'find', 'find_index', 'has', 'reject'];
const TWO_STRING_ARGUMENTS = ['replace', 'replace_first', 'replace_last'];

function call(name: string, args: readonly string[]): string {
  return args.length === 0 ? name : `${name}: ${args.join(', ')}`;
}

/** A filter call, `name: args`, with arguments of the kinds it expects. */
function filterCall(context: Context, maxRange: number) {
  function named(names: readonly string[], args: fc.Arbitrary<string[]>) {
    return fc
      .tuple(fc.constantFrom(...names), args)
      .map(([name, a]) => call(name, a));
  }
  const str = stringArg(context);
  const num = numberArg(context);
  const int = integerArg(context);
  return fc.oneof(
    { arbitrary: named(NO_ARGUMENTS, fc.constant([])), weight: 4 },
    { arbitrary: named(STRING_ARGUMENT, fc.tuple(str)), weight: 3 },
    { arbitrary: named(NUMBER_ARGUMENT, fc.tuple(num)), weight: 3 },
    { arbitrary: named(INTEGER_ARGUMENT, fc.tuple(int)), weight: 2 },
    named(['slice', 'truncate'], fc.tuple(int, int)),
    named(['truncate', 'truncatewords'], fc.tuple(int, str)),
    named(KEY_ARGUMENT, fc.tuple(keyArg)),
    named(KEY_VALUE_ARGUMENTS, fc.tuple(keyArg)),
    named(KEY_VALUE_ARGUMENTS, fc.tuple(keyArg, operand(context, maxRange))),
    named(TWO_STRING_ARGUMENTS, fc.tuple(str, str)),
    named(['concat'], fc.tuple(arrayArg)),
    named(['default'], fc.tuple(operand(context, maxRange))),
    named(
      ['default'],
      fc
        .tuple(operand(context, maxRange), fc.boolean())
        .map(([fallback, allow]) => [fallback, `allow_false: ${allow}`])
    )
  );
}

function filterChain(context: Context, maxRange: number) {
  const calls = fc
    .array(filterCall(context, maxRange), { minLength: 1, maxLength: 3 })
    .map((c) => join(c.map((one) => ` | ${one}`)));
  return fc.oneof({ arbitrary: fc.constant(''), weight: 2 }, calls);
}

/** An expression and its filters, as an output or assign holds them. */
function filtered(context: Context, maxRange: number) {
  return fc
    .tuple(operand(context, maxRange), filterChain(context, maxRange))
    .map(([expr, chain]) => expr + chain);
}

function condition(context: Context, maxRange: number) {
  const op = fc.constantFrom('==', '!=', '<', '>', '<=', '>=', 'contains');
  const comparison = fc.oneof(
    operand(context, maxRange),
    fc
      .tuple(operand(context, maxRange), op, operand(context, maxRange))
      .map(([left, o, right]) => `${left} ${o} ${right}`)
  );
  return fc
    .array(
      fc
        .tuple(fc.constantFrom('and', 'or'), comparison)
        .map((p) => p.join(' ')),
      { maxLength: 2 }
    )
    .chain((rest) => comparison.map((first) => [first, ...rest].join(' ')));
}

// Tags

const dash = fc.constantFrom('', '', '', '-');
const space = fc.constantFrom(' ', ' ', ' ', '', '  ', '\n');

/** `{% markup %}`, with optional whitespace control and spacing. */
function tag(markup: fc.Arbitrary<string>) {
  return fc
    .tuple(dash, space, markup, space, dash)
    .map(
      ([open, before, m, after, close]) =>
        `{%${open}${before}${m}${after}${close}%}`
    );
}

function fixedTag(markup: string) {
  return tag(fc.constant(markup));
}

function output(context: Context, maxRange: number) {
  return fc
    .tuple(dash, space, filtered(context, maxRange), space, dash)
    .map(
      ([open, before, m, after, close]) =>
        `{{${open}${before}${m}${after}${close}}}`
    );
}

/** Author text that can't open a tag or output by itself or next to one. */
const text = joinedPieces(TEXT_PIECES, 4).map((t) =>
  t.replaceAll(/\{(?=[{%]|$)/g, '{ ')
);

const assignName = fc.constantFrom(...LOCALS, 's', 'n');

function concatAll(parts: readonly fc.Arbitrary<string>[]) {
  return fc.tuple(...parts).map(join);
}

interface Grammar {
  body: (context: Context) => fc.Arbitrary<string>;
}

function makeGrammar(maxRange: number): Grammar {
  const cache = new Map<string, fc.Arbitrary<string>>();
  function deeper({ depth, inLoop }: Context, loop = inLoop): Context {
    return {
      depth: depth + 1,
      inLoop: loop,
    };
  }

  function ifTag(context: Context) {
    const inner = body(deeper(context));
    const elsif = concatAll([
      tag(condition(context, maxRange).map((c) => `elsif ${c}`)),
      inner,
    ]);
    const otherwise = concatAll([fixedTag('else'), inner]);
    return concatAll([
      tag(condition(context, maxRange).map((c) => `if ${c}`)),
      inner,
      fc.array(elsif, { maxLength: 2 }).map(join),
      fc.option(otherwise, { nil: '' }),
      fixedTag('endif'),
    ]);
  }

  function unlessTag(context: Context) {
    const inner = body(deeper(context));
    return concatAll([
      tag(condition(context, maxRange).map((c) => `unless ${c}`)),
      inner,
      fc.option(concatAll([fixedTag('else'), inner]), { nil: '' }),
      fixedTag('endunless'),
    ]);
  }

  function caseTag(context: Context) {
    const inner = body(deeper(context));
    const values = fc
      .array(operand(context, maxRange), { minLength: 1, maxLength: 3 })
      .map((v) => v.join(', '));
    const when = concatAll([tag(values.map((v) => `when ${v}`)), inner]);
    return concatAll([
      tag(operand(context, maxRange).map((subject) => `case ${subject}`)),
      fc.constantFrom('', ' ', '\n  '),
      fc.array(when, { minLength: 1, maxLength: 3 }).map(join),
      fc.option(concatAll([fixedTag('else'), inner]), { nil: '' }),
      fixedTag('endcase'),
    ]);
  }

  function forMarkup(context: Context) {
    const collection = fc.oneof(
      { arbitrary: variablePath(context), weight: 3 },
      rangeLiteral(maxRange)
    );
    const count = fc.integer({ min: -1, max: 5 }).map(String);
    return fc
      .tuple(
        fc.constantFrom(...LOCALS),
        collection,
        fc.option(fc.constant(' reversed'), { nil: '' }),
        fc.option(
          count.map((c) => ` limit: ${c}`),
          { nil: '' }
        ),
        fc.option(
          fc.oneof(count, fc.constant('continue')).map((c) => ` offset: ${c}`),
          { nil: '' }
        )
      )
      .map(
        ([name, from, reversed, limit, offset]) =>
          `for ${name} in ${from}${reversed}${limit}${offset}`
      );
  }

  function forTag(context: Context) {
    const loopBody = body(deeper(context, true));
    return concatAll([
      tag(forMarkup(context)),
      loopBody,
      fc.option(concatAll([fixedTag('else'), body(deeper(context))]), {
        nil: '',
      }),
      fixedTag('endfor'),
    ]);
  }

  function assignTag(context: Context) {
    return tag(
      fc
        .tuple(assignName, filtered(context, maxRange))
        .map(([name, value]) => `assign ${name} = ${value}`)
    );
  }

  function captureTag(context: Context) {
    return concatAll([
      tag(assignName.map((name) => `capture ${name}`)),
      body(deeper(context)),
      fixedTag('endcapture'),
    ]);
  }

  function commentTag(context: Context) {
    return concatAll([
      fixedTag('comment'),
      fc.oneof(text, body(deeper(context))),
      fixedTag('endcomment'),
    ]);
  }

  const rawText = joinedPieces(
    [...TEXT_PIECES, '{{ a }}', '{% if %}', '{{', '%}'],
    4
  );
  const rawTag = concatAll([fixedTag('raw'), rawText, fixedTag('endraw')]);

  function leaf(context: Context) {
    return fc.oneof(
      { arbitrary: text, weight: 3 },
      { arbitrary: output(context, maxRange), weight: 4 }
    );
  }

  function part(context: Context) {
    if (context.depth >= MAX_DEPTH) return leaf(context);
    const interrupts = context.inLoop
      ? [fixedTag('break'), fixedTag('continue')]
      : [];
    return fc.oneof(
      { arbitrary: leaf(context), weight: 8 },
      ifTag(context),
      unlessTag(context),
      caseTag(context),
      { arbitrary: forTag(context), weight: 2 },
      assignTag(context),
      captureTag(context),
      commentTag(context),
      rawTag,
      ...interrupts
    );
  }

  function body(context: Context): fc.Arbitrary<string> {
    const key = `${context.depth}|${context.inLoop}`;
    let arbitrary = cache.get(key);
    if (arbitrary === undefined) {
      const minLength = context.depth === 0 ? 1 : 0;
      arbitrary = fc
        .array(part(context), { minLength, maxLength: 3 })
        .map(join);
      cache.set(key, arbitrary);
    }
    return arbitrary;
  }

  return { body };
}

// Invalid templates

const BROKEN = [
  '{{',
  '{{ }}',
  '{{ a | }}',
  '{{ a | nosuch }}',
  '{% if %}',
  '{% if a %}',
  '{% endif %}',
  '{% else %}',
  '{% for %}',
  '{% for x in %}',
  '{% endfor %}',
  '{% when 1 %}',
  '{% nosuch %}',
  '{% assign = 1 %}',
  '{% capture %}',
  '{% raw %}',
  '{% comment %}',
  '{% break %}',
  '{{ a..b }}',
  '{{ "a }}',
  '{{ (1..) }}',
  '{% if a == %}{% endif %}',
  '%}',
  '}}',
];

/** Splits by code point, so a cut never leaves half a surrogate pair. */
function splitAt(template: string, at: number): [string, string] {
  const chars = Array.from(template);
  const cut = at % (chars.length + 1);
  return [join(chars.slice(0, cut)), join(chars.slice(cut))];
}

/** A valid template with a broken piece put in, or cut short. */
function broken(valid: fc.Arbitrary<string>) {
  const inserted = fc
    .tuple(valid, fc.constantFrom(...BROKEN), fc.nat())
    .map(([template, piece, at]) => {
      const [before, after] = splitAt(template, at);
      return before + piece + after;
    });
  const truncated = fc
    .tuple(valid, fc.nat())
    .filter(([template]) => template.length > 0)
    .map(([template, at]) => splitAt(template, at)[0]);
  return fc.oneof(inserted, truncated);
}

/** Templates over the supported language, nested up to four blocks deep. */
export function validTemplate({ maxRange = 6 }: GrammarOptions = {}) {
  return makeGrammar(maxRange).body({ depth: 0, inLoop: false });
}

/** Mostly valid templates; about one in ten is broken. */
function anyTemplate(options: GrammarOptions = {}) {
  const valid = validTemplate(options);
  return fc.oneof(
    { arbitrary: valid, weight: 9 },
    { arbitrary: broken(valid), weight: 1 }
  );
}

/** A template and variables for it, in golden-file form. */
export function liquidCase(
  options: GrammarOptions = {}
): fc.Arbitrary<FuzzCase> {
  return fc.record({
    template: anyTemplate(options),
    variables: anyVariables,
  });
}

/**
 * Outputs with long filter chains and nothing else, where the cases that
 * turn on how one filter's result feeds the next are far more common.
 */
export function chainCase(): fc.Arbitrary<FuzzCase> {
  const context = { depth: 0, inLoop: false };
  const chain = fc
    .tuple(
      operand(context, 6),
      fc.array(filterCall(context, 6), { minLength: 2, maxLength: 5 })
    )
    .map(
      ([expr, calls]) => `{{ ${expr}${join(calls.map((c) => ` | ${c}`))} }}`
    );
  return fc.record({
    template: fc.array(chain, { minLength: 1, maxLength: 3 }).map(join),
    variables: anyVariables,
  });
}

// Shrinking

/** Each tag and output of `template`, and the text between them. */
function piecesOf(template: string): string[] {
  return template
    .split(/(\{%.*?%\}|\{\{.*?\}\})/s)
    .filter((piece) => piece !== '');
}

/** An output's parts: its opening, expression, filters and closing. */
// eslint-disable-next-line regexp/no-super-linear-backtracking -- only reads short generated cases
const OUTPUT = /^(\{\{-?\s*)(.*?)((?:\s*\|[^|]*?)*)(\s*-?\}\})$/s;

/** `markup` with each of its filters left out in turn. */
function withoutEachFilter(markup: string): string[] {
  const parts = OUTPUT.exec(markup);
  if (!parts) return [];
  const [, open, expr, chain, close] = parts;
  // eslint-disable-next-line regexp/no-super-linear-backtracking -- as OUTPUT
  const calls = chain.match(/\s*\|[^|]*?(?=\s*\||$)/g) ?? [];
  return calls.map(
    (_, at) => open + expr + join(calls.toSpliced(at, 1)) + close
  );
}

function without(variables: Record<string, unknown>, name: string) {
  return Object.fromEntries(
    Object.entries(variables).filter(([key]) => key !== name)
  );
}

/**
 * Cases a little smaller than `testCase`, the biggest cuts first: runs of
 * pieces left out, then single filters, then text cut to one character,
 * then variables. Each is shorter or has fewer variables, so repeatedly
 * taking one that still fails always ends.
 */
export function smallerCases({ template, variables }: FuzzCase): FuzzCase[] {
  const pieces = piecesOf(template);
  function withPieces(kept: string[]) {
    return { template: join(kept), variables };
  }
  const smaller: FuzzCase[] = [];
  for (let size = Math.max(pieces.length >> 1, 1); size >= 1; size >>= 1) {
    for (let at = 0; at + size <= pieces.length; at++) {
      smaller.push(withPieces(pieces.toSpliced(at, size)));
    }
  }
  pieces.forEach((piece, at) => {
    for (const shorter of withoutEachFilter(piece)) {
      smaller.push(withPieces(pieces.with(at, shorter)));
    }
    const [first, ...rest] = piece;
    if (rest.length > 0 && first !== '{') {
      smaller.push(withPieces(pieces.with(at, first)));
    }
  });
  for (const name of Object.keys(variables)) {
    smaller.push({ template, variables: without(variables, name) });
  }
  return smaller;
}

/** `testCase` cut down for as long as `fails` holds. */
export function shrinkCase(
  testCase: FuzzCase,
  fails: (smaller: FuzzCase) => boolean
): FuzzCase {
  let smallest = testCase;
  for (;;) {
    const next = smallerCases(smallest).find(fails);
    if (next === undefined) return smallest;
    smallest = next;
  }
}
