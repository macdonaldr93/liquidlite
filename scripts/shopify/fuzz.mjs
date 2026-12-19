// Compares the engine with Shopify's liquid gem on generated templates: all
// cases render through render.rb in one Ruby process, then each is checked in
// both escape modes as the golden replay checks them. FUZZ_SEED picks the
// cases, FUZZ_RUNS how many. On a failure it prints the seed and a shrunk
// case to paste into test/shopify/cases.
import fc from 'fast-check';
import { compile, LiquidSyntaxError } from '../../src/index.ts';
import { tokenize } from '../../src/tokenize.ts';
import { liquidCase, smallerCases } from '../../test/arbitraries.ts';
import { shopifyErrorClass } from '../../test/helpers.ts';
import { decodeValue, storesSafeValue, variantOf } from './cases.mjs';
import { renderWithShopify } from './ruby.mjs';

/**
 * @typedef {import('../../test/arbitraries.ts').FuzzCase} FuzzCase
 * @typedef {import('./ruby.mjs').RubyResult} RubyResult
 * @typedef {{ output: string } | { error: unknown }} Outcome
 * @typedef {{ escape: boolean, ours: Outcome, shopify: RubyResult }} Mismatch
 */

/** @param {Outcome} ours */
const syntaxError = (ours) =>
  'error' in ours && ours.error instanceof LiquidSyntaxError
    ? ours.error
    : undefined;

/**
 * The offset of a 1-based line and column; templates here have no \r.
 * @param {string} template
 * @param {{ line: number, column: number }} position
 */
function offsetOf(template, { line, column }) {
  let offset = 0;
  for (let at = 1; at < line; at++) offset = template.indexOf('\n', offset) + 1;
  return offset + column - 1;
}

/**
 * The markup of the tag that holds `offset`, as Shopify's tokenizer cuts it.
 * @param {string} template
 * @param {number} offset
 */
function tagMarkupAt(template, offset) {
  const start = template.lastIndexOf('{%', offset - 1);
  const end = template.indexOf('%}', start);
  return start === -1
    ? ''
    : template.slice(start + 2, end === -1 ? undefined : end);
}

const LOOSE_TAG = /^-?\s*(case|when|assign|capture)\b/;

/**
 * How many more `open` than `close` `text` holds.
 * @param {string} text @param {string} open @param {string} close
 */
const unclosed = (text, open, close) =>
  text.split(open).length - text.split(close).length;

/** @param {string} text @param {string} quote */
const oddQuotes = (text, quote) => (text.split(quote).length - 1) % 2 !== 0;

/**
 * Whether markup was broken by an inserted piece or a cut: generated markup
 * never holds a brace or percent sign, ends mid-expression, or leaves a
 * bracket or quote open.
 * @param {string} markup
 */
function looksBroken(markup) {
  return (
    /[{}%]|[[(.,|:]\s*-?$/.test(markup) ||
    unclosed(markup, '[', ']') !== 0 ||
    unclosed(markup, '(', ')') !== 0 ||
    oddQuotes(markup, "'") ||
    oddQuotes(markup, '"')
  );
}

/**
 * Whether a break or continue sits between a case and its endcase.
 * @param {string} template
 */
function interruptsCase(template) {
  let openCases = 0;
  for (const [, name] of template.matchAll(/{%-?\s*(\w+)/g)) {
    if (name === 'case') openCases++;
    else if (name === 'endcase') openCases = Math.max(0, openCases - 1);
    else if ((name === 'break' || name === 'continue') && openCases > 0) {
      return true;
    }
  }
  return false;
}

/**
 * Deviations the comparison expects, each with the golden case whose note
 * says why. A mismatch `applies` recognises is counted and skipped.
 * @type {{ example: string, applies: (testCase: FuzzCase, mismatch: Mismatch) => boolean }[]}
 */
const DEVIATIONS = [
  {
    example: 'variables.case-strict-subject',
    applies: ({ template }, { ours, shopify }) => {
      const error = syntaxError(ours);
      if (
        error === undefined ||
        ('error' in shopify && shopify.error === 'Liquid::SyntaxError')
      ) {
        return false;
      }
      const markup = tagMarkupAt(template, offsetOf(template, error));
      return LOOSE_TAG.test(markup) && looksBroken(markup);
    },
  },
  {
    example: 'variables.case-unknown-filter-before-when',
    applies: (_, { ours }) =>
      syntaxError(ours)?.message.startsWith('Unknown filter') === true,
  },
  {
    example: 'variables.case-break-skips-later-whens',
    // Shopify can leak the interrupt, so what follows may not render at all.
    applies: ({ template }, { ours }) =>
      syntaxError(ours) === undefined && interruptsCase(template),
  },
  {
    example: 'string.base64-decode-invalid-utf8',
    applies: (testCase, { shopify }) =>
      'invalid_utf8' in shopify || decodesBytes(testCase),
  },
];

const seed = Number(
  process.env.FUZZ_SEED ?? Math.floor(Math.random() * 2 ** 31)
);
const runs = Number(process.env.FUZZ_RUNS ?? 2000);

/** @param {string} message @returns {never} */
function fail(message) {
  console.error(message);
  process.exit(1);
}

/**
 * @param {FuzzCase} testCase
 * @param {boolean} escape
 * @param {Record<string, import('../../src/index.ts').Filter>} [filters]
 * @returns {Outcome}
 */
function renderOurs({ template, variables }, escape, filters) {
  try {
    const decoded = /** @type {Record<string, unknown>} */ (
      decodeValue(variables)
    );
    return { output: compile(template, { escape, filters })(decoded) };
  } catch (error) {
    return { error };
  }
}

/** @param {Outcome} ours @param {RubyResult} shopify */
function agrees(ours, shopify) {
  if ('output' in shopify)
    return 'output' in ours && ours.output === shopify.output;
  if ('error' in shopify) {
    return (
      'error' in ours && shopifyErrorClass(ours.error).includes(shopify.error)
    );
  }
  return false;
}

/**
 * `template` with a `| probe` filter at the end of every output.
 * @param {string} template
 */
function probeEveryOutput(template) {
  const ends = tokenize(template)
    .filter((token) => token.type === 'output' && token.offset !== token.end)
    .map((token) => /** @type {{ end: number }} */ (token).end);
  let probed = template;
  for (const end of ends.reverse()) {
    probed = `${probed.slice(0, end)} | probe${probed.slice(end)}`;
  }
  return probed;
}

/**
 * Whether any output prints an array, which escaping mode escapes item by
 * item where `| escape` escapes its inspect form; the golden cases check
 * those in escaping-off mode only, and so does this.
 * @param {FuzzCase} testCase
 */
function printsArray(testCase) {
  let seen = false;
  /** @param {unknown} value */
  const probe = (value) => {
    if (Array.isArray(value)) seen = true;
    return value;
  };
  try {
    renderOurs(
      { ...testCase, template: probeEveryOutput(testCase.template) },
      false,
      { probe }
    );
  } catch {
    // A template the tokenizer rejects prints nothing.
  }
  return seen;
}

/**
 * Whether a base64 filter decodes bytes that aren't ASCII. Shopify keeps
 * them as bytes unless they fit the encoding of the text decoded, so later
 * sizes and joins can differ too.
 * @param {FuzzCase} testCase
 */
function decodesBytes(testCase) {
  let seen = false;
  /** @param {BufferEncoding} encoding */
  const decoder = (encoding) => (/** @type {unknown} */ input) => {
    const bytes = Buffer.from(String(input), encoding);
    if (bytes.some((byte) => byte > 0x7f)) seen = true;
    return new TextDecoder().decode(bytes);
  };
  renderOurs(testCase, false, {
    base64_decode: decoder('base64'),
    base64_url_safe_decode: decoder('base64url'),
  });
  return seen;
}

/**
 * The template whose Shopify output escaping mode must match, or undefined
 * when escaping mode isn't compared for this case.
 * @param {FuzzCase} testCase
 */
function escapeTemplate(testCase) {
  if (storesSafeValue(testCase.template) || printsArray(testCase)) {
    return undefined;
  }
  return variantOf({ template: testCase.template }) ?? testCase.template;
}

/**
 * The Ruby batch for `cases`: each case, then its escape variant.
 * @param {FuzzCase[]} cases
 * @returns {import('./ruby.mjs').RubyCase[]}
 */
function rubyBatch(cases) {
  return cases.flatMap((testCase, index) => {
    const variant = escapeTemplate(testCase);
    return [
      { id: `${index}`, ...testCase },
      ...(variant === undefined
        ? []
        : [{ id: `${index} (escape)`, ...testCase, template: variant }]),
    ];
  });
}

/**
 * How the engine differs from Shopify on `testCase`, if it does.
 * @param {FuzzCase} testCase
 * @param {Partial<Record<string, RubyResult>>} results Shopify's, keyed as rubyBatch() keys them
 * @param {string} id
 * @returns {Mismatch | undefined}
 */
function mismatchOf(testCase, results, id) {
  /** @type {Mismatch[]} */
  const mismatches = [];
  for (const escape of [false, true]) {
    const shopify = results[escape ? `${id} (escape)` : id];
    if (shopify === undefined) continue;
    const ours = renderOurs(testCase, escape);
    if (!agrees(ours, shopify)) mismatches.push({ escape, ours, shopify });
  }
  return mismatches[0];
}

/** @param {FuzzCase} testCase @param {Mismatch} mismatch */
const deviationOf = (testCase, mismatch) =>
  DEVIATIONS.find(({ applies }) => applies(testCase, mismatch));

/**
 * Renders `cases` with Shopify and sorts out the ones that differ: the
 * failures, by index, and the counts skipped as each deviation.
 * @param {FuzzCase[]} cases
 */
function compare(cases) {
  const results = renderWithShopify(rubyBatch(cases));
  /** @type {number[]} */
  const failures = [];
  /** @type {Map<string, number>} */
  const skipped = new Map();
  cases.forEach((testCase, index) => {
    const mismatch = mismatchOf(testCase, results, `${index}`);
    if (mismatch === undefined) return;
    const deviation = deviationOf(testCase, mismatch);
    if (deviation === undefined) failures.push(index);
    else
      skipped.set(deviation.example, (skipped.get(deviation.example) ?? 0) + 1);
  });
  return { results, failures, skipped };
}

/**
 * `testCase` cut down while it still fails. Each round tries every smaller
 * case in one Ruby run, which is far quicker than a run per candidate.
 * @param {FuzzCase} testCase
 */
function shrink(testCase) {
  let smallest = testCase;
  for (;;) {
    const candidates = smallerCases(smallest);
    const first = compare(candidates).failures.at(0);
    if (first === undefined) return smallest;
    smallest = candidates[first];
  }
}

/** @param {Outcome | RubyResult} outcome */
function describe(outcome) {
  if ('output' in outcome) return JSON.stringify(outcome.output);
  if ('invalid_utf8' in outcome) {
    return `bytes that aren't UTF-8: ${JSON.stringify(outcome.invalid_utf8)}`;
  }
  const { error } = outcome;
  return typeof error === 'string' ? error : String(error);
}

/** @param {FuzzCase} testCase */
function goldenCase(testCase) {
  const hasVariables = Object.keys(testCase.variables).length > 0;
  return JSON.stringify(
    {
      id: `fuzz.seed-${seed}`,
      template: testCase.template,
      ...(hasVariables ? { variables: testCase.variables } : {}),
      ...(storesSafeValue(testCase.template) ? { escape: false } : {}),
    },
    null,
    2
  );
}

/** @param {FuzzCase} testCase */
function report(testCase) {
  const { results } = compare([testCase]);
  const mismatch = mismatchOf(testCase, results, '0');
  if (mismatch === undefined) return;
  console.error(`Escaping ${mismatch.escape ? 'on' : 'off'}:`);
  console.error(`  Shopify: ${describe(mismatch.shopify)}`);
  console.error(`  ours:    ${describe(mismatch.ours)}`);
  console.error(`Shrunk case for test/shopify/cases:\n${goldenCase(testCase)}`);
}

console.log(`Fuzzing ${runs} cases against Shopify with FUZZ_SEED=${seed}`);
const cases = fc.sample(liquidCase(), { seed, numRuns: runs });
try {
  const { failures, skipped } = compare(cases);
  for (const [example, count] of skipped) {
    console.log(`Skipped ${count} as the deviation in ${example}`);
  }
  if (failures.length > 0) {
    console.error(
      `${failures.length} of ${runs} cases differ from Shopify with FUZZ_SEED=${seed}; shrinking the first`
    );
    report(shrink(cases[failures[0]]));
    process.exitCode = 1;
  }
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
