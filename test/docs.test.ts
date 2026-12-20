import { readFileSync } from 'node:fs';
import { runInThisContext } from 'node:vm';
import { transformSync } from 'esbuild';
import * as core from '../src/core.ts';
import * as filters from '../src/filters/entry.ts';
import * as library from '../src/index.ts';

const MODULES: Record<string, unknown> = {
  '@bloombug/liquidlite': library,
  '@bloombug/liquidlite/core': core,
  '@bloombug/liquidlite/filters': filters,
};

const FILES = [
  'README.md',
  'CHANGELOG.md',
  'SECURITY.md',
  'bench/README.md',
  'docs/COMPATIBILITY.md',
  'docs/FILTERS.md',
  'docs/MIGRATING-v2.md',
  'docs/PERFORMANCE.md',
];

/** A fenced js or ts block; `no-run` after the language skips one. */
const BLOCK = /^```(?:js|ts)(.*)\n([\s\S]*?)^```$/gm;
/** `expression; // => value` asserts what the expression gives. */
const RESULT = ' // => ';
/** `expression; // throws Name` asserts the class of error it throws. */
const THROWS = ' // throws ';

interface Sample {
  name: string;
  code: string;
  /** The line of each assertion, which must run. */
  checks: number[];
}

function samples(file: string): [string, Sample][] {
  const text = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
  return [...text.matchAll(BLOCK)]
    .filter(([, info]) => info !== ' no-run')
    .map((match) => {
      const line = text.slice(0, match.index).split('\n').length;
      const name = `${file}:${line}`;
      return [name, toSample(name, match[2], line + 1)];
    });
}

/** The code before `marker` in `text`, and the rest after it. */
function split(text: string, marker: string): [string, string] | undefined {
  const at = text.indexOf(marker);
  if (at === -1) return undefined;
  const code = text.slice(0, at).trimEnd();
  return [
    code.endsWith(';') ? code.slice(0, -1) : code,
    text.slice(at + marker.length),
  ];
}

/** `code` with each assertion comment turned into a call that checks it. */
function toSample(name: string, code: string, firstLine: number): Sample {
  const checks: number[] = [];
  const lines = code.split('\n').map((text, index) => {
    const line = firstLine + index;
    const throws = split(text, THROWS);
    const result = split(text, RESULT);
    if (throws) {
      checks.push(line);
      return `__throws(${line}, () => (${throws[0]}), '${throws[1]}');`;
    }
    if (result) {
      checks.push(line);
      return `__equals(${line}, (${result[0]}), (${result[1]}));`;
    }
    return text;
  });
  return { name, code: lines.join('\n'), checks };
}

function run({ code }: Sample): Set<number> {
  const ran = new Set<number>();
  const { code: js } = transformSync(code, { loader: 'ts', format: 'cjs' });
  function require(specifier: string): unknown {
    if (!(specifier in MODULES)) throw new Error(`Can't load ${specifier}`);
    return MODULES[specifier];
  }
  function equals(line: number, actual: unknown, expected: unknown): void {
    ran.add(line);
    expect(actual, `line ${line}`).toStrictEqual(expected);
  }
  function throws(line: number, fn: () => unknown, name: string): void {
    ran.add(line);
    let error: unknown;
    try {
      fn();
    } catch (caught) {
      error = caught;
    }
    expect((error as Error | undefined)?.name, `line ${line}`).toBe(name);
  }
  const sample = runInThisContext(
    `(function (require, exports, __equals, __throws) {\n${js}\n})`
  ) as (...args: unknown[]) => void;
  sample(require, {}, equals, throws);
  return ran;
}

describe('the code samples', () => {
  it.each(FILES.flatMap(samples))('run as shown at %s', (_, sample) => {
    const ran = run(sample);
    expect(sample.checks.filter((line) => !ran.has(line))).toEqual([]);
  });
});
