// Replays Shopify's recorded output; `npm run shopify:golden` records it.
import {
  decodeValue,
  goldenAreas,
  loadGolden,
  renderGolden,
  rubyErrorClass,
  thrown,
  type GoldenCase,
  type GoldenResult,
} from '../helpers.ts';

function expectGolden(testCase: GoldenCase, result: GoldenResult | undefined) {
  if (result === undefined) {
    throw new Error(
      `${testCase.id} has no recorded result; run \`npm run shopify:golden\``
    );
  }
  const variables = decodeValue(testCase.variables ?? {}) as Record<
    string,
    unknown
  >;
  const render = () =>
    renderGolden(testCase.template, variables, { escape: false });

  if (testCase.deviation !== undefined) {
    expect(render()).toBe(testCase.deviationOutput);
  } else if ('output' in result) {
    expect(render()).toBe(result.output);
  } else {
    expect(rubyErrorClass(thrown(render))).toContain(result.error);
  }
}

describe.each(goldenAreas())('Shopify golden: %s', (area) => {
  const { cases, expected } = loadGolden(area);

  for (const testCase of cases) {
    const result = expected[testCase.id];
    // A todo case records behaviour the engine doesn't support yet. it.fails
    // keeps it honest: once it passes, the test fails until the todo field is
    // removed. A missing recording must fail either way.
    const test =
      testCase.todo === undefined || result === undefined ? it : it.fails;
    test(testCase.id, () => {
      expectGolden(testCase, result);
    });
  }
});
