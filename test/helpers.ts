// Shared by the tests; not part of the package.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import type { GoldenCase } from '../scripts/shopify/cases.mjs';
import { compile } from '../src/index.ts';

export { decodeValue } from '../scripts/shopify/cases.mjs';
export type { GoldenCase } from '../scripts/shopify/cases.mjs';

const shopifyDir = new URL('shopify/', import.meta.url);

/** What Shopify's gem produced; error messages differ, so only the class is kept. */
export type GoldenOutcome = { output: string } | { error: string };

/**
 * A case's recorded outcome. `escape` is what escaping mode must give, when
 * the case's escapeVariant() differs from it.
 */
export type GoldenResult = GoldenOutcome & { escape?: GoldenOutcome };

interface Golden {
  cases: GoldenCase[];
  expected: Partial<Record<string, GoldenResult>>;
}

/** The error `fn` throws; fails the test if it doesn't throw. */
export function thrown(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error('expected a throw');
}

/** The area names, one per file in test/shopify/cases. */
export function goldenAreas(): string[] {
  return readdirSync(new URL('cases/', shopifyDir))
    .filter((file) => file.endsWith('.json'))
    .map((file) => file.slice(0, -'.json'.length))
    .sort();
}

/** An area's cases and recorded results; a new area has no results yet. */
export function loadGolden(area: string): Golden {
  const expectedFile = new URL(`expected/${area}.json`, shopifyDir);
  return {
    cases: JSON.parse(
      readFileSync(new URL(`cases/${area}.json`, shopifyDir), 'utf8')
    ) as GoldenCase[],
    expected: existsSync(expectedFile)
      ? (JSON.parse(readFileSync(expectedFile, 'utf8')) as Golden['expected'])
      : {},
  };
}

// Keyed by error name rather than class, so the table can list errors the
// engine doesn't define yet.
const rubyErrors: Partial<Record<string, readonly string[]>> = {
  // include and render are unsupported, so Shopify's file-system error is a
  // syntax error here.
  LiquidSyntaxError: [
    'Liquid::SyntaxError',
    'Liquid::UndefinedFilter',
    'Liquid::FileSystemError',
  ],
  LiquidRenderError: [
    'Liquid::ArgumentError',
    'Liquid::ZeroDivisionError',
    'Liquid::StackLevelError',
  ],
};

/** The Ruby error classes `error` stands for; empty when it maps to none. */
export function rubyErrorClass(error: unknown): readonly string[] {
  return error instanceof Error ? (rubyErrors[error.name] ?? []) : [];
}

/**
 * Whether renderGolden() can render in escaping mode. While it is false, each
 * case's escape test is expected to fail; set it to true once the engine
 * escapes, and those tests must pass unless the case has a todo.
 */
export const goldenEscapes = false as boolean;

/**
 * The one place the golden tests call the engine. For now that is 1.x
 * compile(), which has no options and never escapes.
 */
export function renderGolden(
  template: string,
  variables: Record<string, unknown>,
  options: { escape: boolean }
): string {
  if (options.escape) throw new Error('1.x compile() cannot escape');
  return compile<Record<string, unknown>>(template, variables);
}
