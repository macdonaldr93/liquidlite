import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * @typedef {{ id: string, template: string, variables?: Record<string, unknown> | undefined }} RubyCase
 * @typedef {{ output: string } | { error: string } | { invalid_utf8: string }} RubyResult
 */

const here = fileURLToPath(new URL('.', import.meta.url));
const timeout = 300_000;

/**
 * Renders every case with Shopify's liquid gem through render.rb, in one Ruby
 * process, and returns each result by id. Output that isn't UTF-8 comes back
 * scrubbed, as `invalid_utf8`. Throws an Error whose message says
 * how to fix the setup when Ruby can't run.
 * @param {RubyCase[]} batch
 * @returns {Record<string, RubyResult>}
 */
export function renderWithShopify(batch) {
  // A developer's own Ruby settings mustn't change what loads, and a local
  // run must never rewrite Gemfile.lock.
  /** @type {NodeJS.ProcessEnv} */
  const env = { ...process.env, BUNDLE_FROZEN: 'true' };
  delete env.RUBYOPT;
  delete env.RUBYLIB;
  delete env.BUNDLE_GEMFILE;

  // Only the fields render.rb reads, so case metadata can't change the result.
  const input = batch.map(({ id, template, variables }) => ({
    id,
    template,
    variables,
  }));
  const tempDir = mkdtempSync(join(tmpdir(), 'liquidlite-shopify-'));
  const outputPath = join(tempDir, 'results.json');
  // Needs bundle on PATH; recording isn't supported on Windows.
  const ruby = spawnSync('bundle', ['exec', 'ruby', 'render.rb', outputPath], {
    cwd: here,
    env,
    input: JSON.stringify(input),
    encoding: 'utf8',
    timeout,
    stdio: ['pipe', 'inherit', 'inherit'],
  });
  let output = '';
  try {
    if (ruby.status === 0) output = readFileSync(outputPath, 'utf8');
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }

  const code = /** @type {NodeJS.ErrnoException | undefined} */ (ruby.error)
    ?.code;
  if (code === 'ENOENT') {
    throw new Error(
      'Could not run bundle. Install Ruby 3.3, then in scripts/shopify run: bundle config set --local path vendor/bundle && bundle install'
    );
  }
  if (code === 'ETIMEDOUT') {
    throw new Error(`render.rb timed out after ${timeout / 1000} s`);
  }
  if (ruby.error !== undefined) throw ruby.error;
  if (ruby.signal !== null) {
    throw new Error(`render.rb was killed by ${ruby.signal}`);
  }
  if (ruby.status !== 0) {
    throw new Error(
      `render.rb exited with ${String(ruby.status)}; if gems are missing, run bundle install in scripts/shopify`
    );
  }
  // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- JSON.parse() returns any; the cast types it.
  const results = /** @type {Record<string, RubyResult>} */ (
    JSON.parse(output)
  );
  return results;
}
