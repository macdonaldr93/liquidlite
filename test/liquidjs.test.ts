import fc from 'fast-check';
import { Liquid } from 'liquidjs';
import { compile } from '../src/index.ts';
import { liquidCase, shrinkCase, type FuzzCase } from './arbitraries.ts';
import {
  decodeValue,
  goldenAreas,
  loadGolden,
  type GoldenResult,
} from './helpers.ts';
import { KNOWN, type Mismatch, type Outcome } from './liquidjs-known.ts';

const seed = Number(process.env.FUZZ_SEED ?? 20_261_219);
/** Generated cases take several times longer on CI, under coverage. */
const SLOW = { timeout: 60_000 };

// As close to Shopify as liquidjs goes. Missing variables print nothing, as
// in Shopify. Strict filters stay off because liquidjs lacks Shopify's
// base64_url_safe filters and would reject the whole template; the
// missing-filters entry covers those. The other options are liquidjs's
// defaults, spelled out: Ruby truthiness, own properties only, and
// whitespace control that eats newlines too. h is Shopify's alias of escape.
const liquidjs = new Liquid({
  strictFilters: false,
  strictVariables: false,
  jsTruthy: false,
  ownPropertyOnly: true,
  greedy: true,
});
liquidjs.registerFilter('h', liquidjs.filters.escape);

function outcomeOf(run: () => string): Outcome {
  try {
    return { output: run() };
  } catch (error) {
    return { error };
  }
}

/** Both engines' outcomes, with escaping off as liquidjs's default is. */
function renderBoth(testCase: FuzzCase): Mismatch {
  function variables() {
    return decodeValue(testCase.variables) as object;
  }
  return {
    ...testCase,
    ours: outcomeOf(() =>
      compile(testCase.template, { escape: false })(variables())
    ),
    liquidjs: outcomeOf(
      () =>
        liquidjs.parseAndRenderSync(testCase.template, variables()) as string
    ),
  };
}

/** Outputs must be equal; any two errors agree, as their names differ. */
function agrees({ ours, liquidjs: theirs }: Mismatch): boolean {
  return 'output' in ours
    ? 'output' in theirs && ours.output === theirs.output
    : 'error' in theirs;
}

function differs(testCase: FuzzCase) {
  return !agrees(renderBoth(testCase));
}

function describeOutcome(outcome: Outcome): string {
  if ('output' in outcome) return JSON.stringify(outcome.output);
  return outcome.error instanceof Error
    ? `${outcome.error.name}: ${outcome.error.message}`
    : 'thrown';
}

function describeMismatch(mismatch: Mismatch): string {
  return [
    `template:  ${JSON.stringify(mismatch.template)}`,
    `variables: ${JSON.stringify(mismatch.variables)}`,
    `ours:      ${describeOutcome(mismatch.ours)}`,
    `liquidjs:  ${describeOutcome(mismatch.liquidjs)}`,
  ].join('\n');
}

function knownDifferenceOf(mismatch: Mismatch) {
  return KNOWN.find(({ matches }) => matches(mismatch));
}

/** Every golden case by id, with Shopify's recorded result. */
function goldenCases() {
  const cases = new Map<
    string,
    { testCase: FuzzCase; shopify: GoldenResult | undefined }
  >();
  for (const area of goldenAreas()) {
    const { cases: inArea, expected } = loadGolden(area);
    for (const { id, template, variables = {} } of inArea) {
      cases.set(id, {
        testCase: { template, variables },
        shopify: expected[id],
      });
    }
  }
  return cases;
}

describe('liquidjs', () => {
  it('renders as we do, but for the known differences', SLOW, () => {
    fc.assert(
      fc.property(liquidCase(), (testCase) => {
        if (!differs(testCase)) return;
        const minimal = renderBoth(shrinkCase(testCase, differs));
        expect(
          knownDifferenceOf(minimal),
          `An unknown difference from liquidjs. Check it against Shopify: if we differ, it is our bug; if not, add it to liquidjs-known.ts.\n${describeMismatch(minimal)}`
        ).toBeDefined();
      }),
      { seed, numRuns: 2000 }
    );
  });
});

describe.each(KNOWN)('known difference $id', (known) => {
  const golden = goldenCases().get(known.golden);

  it('names a golden case', () => {
    expect(golden).toBeDefined();
  });

  it('is one where liquidjs differs from Shopify', () => {
    if (golden?.shopify === undefined) return;
    const { liquidjs: theirs } = renderBoth(golden.testCase);
    const { shopify } = golden;
    const same =
      'output' in shopify
        ? 'output' in theirs && theirs.output === shopify.output
        : 'error' in theirs;
    expect(same).toBe(false);
  });

  it('recognises its golden case', () => {
    if (golden === undefined) return;
    expect(known.matches(renderBoth(golden.testCase))).toBe(true);
  });
});
