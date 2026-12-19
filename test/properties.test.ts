import fc from 'fast-check';
import {
  compile,
  LiquidError,
  LiquidLimitError,
  render,
  type Limits,
  type Options,
} from '../src/index.ts';
import {
  DATA_LT,
  liquidCase,
  validTemplate,
  type FuzzCase,
} from './arbitraries.ts';
import { decodeValue, thrown } from './helpers.ts';

const seed = Number(process.env.FUZZ_SEED ?? 20_261_219);
const runs = (numRuns: number) => ({ seed, numRuns });
/** Generated cases take several times longer on CI, under coverage. */
const SLOW = { timeout: 60_000 };

type Outcome = { output: string } | { error: unknown };

const variablesOf = ({ variables }: FuzzCase) =>
  decodeValue(variables) as Record<string, unknown>;

function outcomeOf(run: () => string): Outcome {
  try {
    return { output: run() };
  } catch (error) {
    return { error };
  }
}

/** Errors compare by class and message, so equal outcomes print the same. */
function describeOutcome(outcome: Outcome): string {
  if ('output' in outcome) return `output ${outcome.output}`;
  const { error } = outcome;
  return error instanceof Error ? `${error.name}: ${error.message}` : 'thrown';
}

const renderCase = (testCase: FuzzCase, options?: Options) =>
  outcomeOf(() => compile(testCase.template, options)(variablesOf(testCase)));

const escaping = fc.boolean().map((escape) => ({ escape }));

/** An escaping filter hands escaping to the template's author. */
const ESCAPING_CHAIN = /\|\s*(escape|escape_once|h)\b/;

/** `value` with a marked `<` at the end of every string in it. */
function marked(value: unknown): unknown {
  if (typeof value === 'string') return `${value}${DATA_LT}i>`;
  if (Array.isArray(value)) return value.map(marked);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [key, marked(entry)])
  );
}

describe('escaping', () => {
  it('never prints a < from data unescaped', SLOW, () => {
    fc.assert(
      fc.property(liquidCase(), (testCase) => {
        fc.pre(!ESCAPING_CHAIN.test(testCase.template));
        const variables = marked(variablesOf(testCase)) as object;
        const outcome = outcomeOf(() => compile(testCase.template)(variables));
        if (!('output' in outcome)) return;
        expect(outcome.output).not.toContain(DATA_LT);
      }),
      runs(5000)
    );
  });
});

describe('repeatability', () => {
  it('gives the same outcome when a template is compiled twice', SLOW, () => {
    fc.assert(
      fc.property(liquidCase(), escaping, (testCase, options) => {
        const first = renderCase(testCase, options);
        const second = renderCase(testCase, options);
        expect(describeOutcome(second)).toBe(describeOutcome(first));
      }),
      runs(800)
    );
  });

  it(
    'gives the same outcome when a compiled template renders twice',
    SLOW,
    () => {
      fc.assert(
        fc.property(liquidCase(), escaping, (testCase, options) => {
          const compiled = outcomeOf(() => {
            compile(testCase.template, options);
            return '';
          });
          fc.pre('output' in compiled);
          const template = compile(testCase.template, options);
          const variables = variablesOf(testCase);
          const first = outcomeOf(() => template(variables));
          const second = outcomeOf(() => template(variables));
          expect(describeOutcome(second)).toBe(describeOutcome(first));
        }),
        runs(800)
      );
    }
  );

  it('gives what compile gives when render caches the template', SLOW, () => {
    fc.assert(
      fc.property(liquidCase(), escaping, (testCase, options) => {
        const variables = variablesOf(testCase);
        const cached = outcomeOf(() =>
          render(testCase.template, variables, options)
        );
        expect(describeOutcome(cached)).toBe(
          describeOutcome(renderCase(testCase, options))
        );
      }),
      runs(500)
    );
  });
});

describe('error classes', () => {
  it(
    'throws only LiquidError subclasses for any template and data',
    SLOW,
    () => {
      fc.assert(
        fc.property(liquidCase(), escaping, (testCase, options) => {
          const outcome = renderCase(testCase, options);
          if (!('error' in outcome)) return;
          expect(outcome.error).toBeInstanceOf(LiquidError);
          expect(outcome.error).not.toHaveProperty('name', 'LiquidError');
        }),
        runs(1500)
      );
    }
  );

  const notAString = fc.anything().filter((value) => typeof value !== 'string');
  const notVariables = fc.oneof(
    fc.oneof(fc.string(), fc.integer(), fc.boolean(), fc.bigInt()),
    fc.array(fc.anything())
  );
  const badOptions = fc.oneof(
    notVariables,
    fc.record({ escape: fc.oneof(fc.string(), fc.integer()) }),
    fc.record({ unknown: fc.anything() }),
    fc.record({
      filters: fc.dictionary(fc.string(), fc.string(), { minKeys: 1 }),
    }),
    fc.record({
      limits: fc.record({ work: fc.oneof(fc.string(), fc.constant(null)) }),
    })
  );

  it('throws TypeError for a template that is not a string', () => {
    fc.assert(
      fc.property(notAString, (template) => {
        expect(thrown(() => compile(template as string))).toBeInstanceOf(
          TypeError
        );
        expect(thrown(() => render(template as string))).toBeInstanceOf(
          TypeError
        );
      }),
      runs(200)
    );
  });

  it('throws TypeError for variables that are not an object', () => {
    fc.assert(
      fc.property(validTemplate(), notVariables, (template, variables) => {
        const run = () => {
          compile(template)(variables as object);
        };
        expect(thrown(run)).toBeInstanceOf(TypeError);
      }),
      runs(200)
    );
  });

  it('throws TypeError for options of the wrong shape', () => {
    fc.assert(
      fc.property(badOptions, (options) => {
        expect(thrown(() => compile('', options as Options))).toBeInstanceOf(
          TypeError
        );
      }),
      runs(200)
    );
  });

  it('throws RangeError for a limit out of range', () => {
    const outOfRange = fc.oneof(
      fc.record({ depth: fc.oneof(fc.integer({ max: 0 }), fc.constant(1001)) }),
      fc.record({ work: fc.oneof(fc.integer({ max: 0 }), fc.constant(1.5)) })
    );
    fc.assert(
      fc.property(outOfRange, (limits) => {
        expect(thrown(() => compile('', { limits }))).toBeInstanceOf(
          RangeError
        );
      }),
      runs(100)
    );
  });
});

describe('limits', () => {
  /** Big enough that most renders finish, small enough to stay quick. */
  const reference: Limits = {
    depth: 20,
    iterations: 20_000,
    length: 100_000,
    work: 200_000,
  };
  const smaller = fc.record({
    depth: fc.integer({ min: 1, max: reference.depth }),
    iterations: fc.integer({ min: 1, max: 200 }),
    length: fc.integer({ min: 1, max: 2_000 }),
    work: fc.integer({ min: 1, max: 5_000 }),
  });
  // Huge ranges, so loops would run far past any limit.
  const heavyCase = liquidCase({ maxRange: 1_000_000 });

  it('finishes as it would have, or stops at a limit', SLOW, () => {
    fc.assert(
      fc.property(heavyCase, smaller, escaping, (testCase, limits, options) => {
        const expected = renderCase(testCase, {
          ...options,
          limits: reference,
        });
        const outcome = renderCase(testCase, { ...options, limits });
        if ('error' in outcome && outcome.error instanceof LiquidLimitError) {
          return;
        }
        expect(describeOutcome(outcome)).toBe(describeOutcome(expected));
      }),
      runs(1000)
    );
  });
});
