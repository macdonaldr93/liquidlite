import { existsSync, readdirSync, readFileSync } from 'node:fs';
import type { GoldenCase } from '../scripts/shopify/cases.mjs';
import {
  LiquidLimitError,
  LiquidRenderError,
  LiquidSyntaxError,
  type Options,
} from '../src/index.ts';
import { DEFAULT_LIMITS, withLimits } from '../src/limits.ts';
import { compile } from './engine.ts';

import { parseCaseFile } from '../scripts/shopify/cases.mjs';

export { decodeValue } from '../scripts/shopify/cases.mjs';
export type { GoldenCase } from '../scripts/shopify/cases.mjs';

const shopifyDir = new URL('shopify/', import.meta.url);

/**
 * What Shopify's Liquid produced. Error messages differ, so only the error's
 * Ruby class name is kept, such as Liquid::SyntaxError.
 */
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

/** Renders `template` through the public API, escaping unless told not to. */
export function renderTemplate(
  template: string,
  variables?: object | null,
  options?: Options
): string {
  return compile(template, options)(variables);
}

/** The LiquidRenderError rendering `template` throws; fails if it doesn't. */
export function renderFailure(
  template: string,
  variables?: object | null,
  options?: Options
): LiquidRenderError {
  const error = thrown(() => renderTemplate(template, variables, options));
  expect(error).toBeInstanceOf(LiquidRenderError);
  return error as LiquidRenderError;
}

/** The LiquidSyntaxError compiling `template` throws; fails if it doesn't. */
export function compileFailure(
  template: string,
  options?: Options
): LiquidSyntaxError {
  const error = thrown(() => compile(template, options));
  expect(error).toBeInstanceOf(LiquidSyntaxError);
  return error as LiquidSyntaxError;
}

/** The LiquidLimitError `fn` throws; fails the test if it doesn't. */
export function limitFailure(fn: () => unknown): LiquidLimitError {
  const error = thrown(fn);
  expect(error).toBeInstanceOf(LiquidLimitError);
  return error as LiquidLimitError;
}

/** Runs `run` with `key` set on Object.prototype, as a polluted page would. */
export function polluted(key: string, value: unknown, run: () => void): void {
  Object.defineProperty(Object.prototype, key, {
    value,
    configurable: true,
    writable: true,
  });
  try {
    run();
  } finally {
    Reflect.deleteProperty(Object.prototype, key);
  }
}

/**
 * Runs `fn` as a render does, under the default limits but with the length
 * limit at `length` and no items counted yet, then puts everything back.
 */
export function withLength<T>(length: number, fn: () => T): T {
  return withLimits({ ...DEFAULT_LIMITS, length }, fn, true);
}

/** The LiquidLimitError for the default depth `fn` throws. */
export function depthError(fn: () => unknown): LiquidLimitError {
  const error = limitFailure(fn);
  expect(error.max).toBe(100);
  return error;
}

/** `depth` arrays, each holding the next. */
export function nested(
  depth: number,
  wrap = (inner: unknown): unknown => [inner]
) {
  let value: unknown = 1;
  for (let i = 0; i < depth; i++) value = wrap(value);
  return value;
}

/** Values whose reading throws `boom`, by name. */
export function throwingCases(boom: Error): [string, unknown][] {
  const revocable = Proxy.revocable({}, {});
  revocable.revoke();
  function trap(): never {
    throw boom;
  }
  return [
    ['ownKeys trap', new Proxy({}, { ownKeys: trap })],
    ['getPrototypeOf trap', new Proxy({}, { getPrototypeOf: trap })],
    ['revoked proxy', revocable.proxy],
    ['proxied Map', new Proxy(new Map(), {})],
    ['fake Map', Object.create(Map.prototype)],
    [
      'throwing getter',
      {
        get x(): unknown {
          return trap();
        },
      },
    ],
  ];
}

/** The LiquidRenderError `fn` throws; fails the test if it doesn't. */
export function renderError(fn: () => unknown): LiquidRenderError {
  const error = thrown(fn);
  expect(error).toBeInstanceOf(LiquidRenderError);
  return error as LiquidRenderError;
}

/**
 * The seed for property tests. fast-check prints it with a failure, and
 * FUZZ_SEED=n reruns that failure or tries other cases.
 */
export const seed = Number(process.env.FUZZ_SEED ?? 20_261_219);

/**
 * Milliseconds for the fastest of `runs` runs of `fn`. Timing tests compare
 * these with each other, never with a fixed time.
 */
export function bestTime(fn: () => unknown, runs = 3): number {
  let fastest = Infinity;
  for (let run = 0; run < runs; run++) {
    const start = performance.now();
    fn();
    fastest = Math.min(fastest, performance.now() - start);
  }
  return fastest;
}

/**
 * How many times longer the work `setup(factor * n)` returns takes than the
 * work `setup(n)` returns. Absolute times vary by machine, so timing tests
 * bound this instead: linear work gives about `factor`.
 */
export function growthRatio(
  setup: (n: number) => () => unknown,
  n: number,
  factor = 10
): number {
  const small = bestTime(setup(n));
  return bestTime(setup(factor * n)) / small;
}

/** The area names, one per file in test/shopify/cases. */
export function goldenAreas(): string[] {
  return readdirSync(new URL('cases/', shopifyDir))
    .filter((file) => file.endsWith('.json'))
    .map((file) => file.slice(0, -'.json'.length))
    .sort();
}

/**
 * An area's cases, checked as the recorder checks them, and its recorded
 * results; a new area has no results yet.
 */
export function loadGolden(area: string): Golden {
  const expectedFile = new URL(`expected/${area}.json`, shopifyDir);
  const file = `cases/${area}.json`;
  return {
    cases: parseCaseFile(file, readFileSync(new URL(file, shopifyDir), 'utf8')),
    expected: existsSync(expectedFile)
      ? (JSON.parse(readFileSync(expectedFile, 'utf8')) as Golden['expected'])
      : {},
  };
}

const shopifyErrors: Partial<Record<string, readonly string[]>> = {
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
    'Liquid::FloatDomainError',
    // Raised natively when round's places don't fit in a C int.
    'RangeError',
    // Raised natively for a named group in a replacement.
    'IndexError',
    'RuntimeError',
    'Liquid::StackLevelError',
  ],
};

/** Shopify's error classes `error` stands for; empty when it maps to none. */
export function shopifyErrorClass(error: unknown): readonly string[] {
  return error instanceof Error ? (shopifyErrors[error.name] ?? []) : [];
}
