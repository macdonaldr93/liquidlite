import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));

/** @typedef {Record<string, { compiled: number, cold: number }>} Result */

/** @type {[string, string[]][]} */
const engines = [
  ['liquid 5.14.1, YJIT off', ['bench.rb', 'ruby']],
  ['liquid 5.14.1, YJIT on', ['--yjit', 'bench.rb', 'ruby']],
  ['liquid-c 4.2.0 (patched), YJIT on', ['--yjit', 'bench.rb', 'c']],
];

// A developer's own Ruby settings mustn't change what loads.
/** @type {NodeJS.ProcessEnv} */
const env = { ...process.env, BUNDLE_FROZEN: 'true' };
delete env.RUBYOPT;
delete env.RUBYLIB;
delete env.BUNDLE_GEMFILE;

function format(/** @type {number} */ hz) {
  return Math.round(hz).toLocaleString('en-US').padStart(10);
}

for (const [name, args] of engines) {
  console.log(name);
  const ruby = spawnSync('bundle', ['exec', 'ruby', ...args], {
    cwd: here,
    env,
    encoding: 'utf8',
  });
  if (ruby.status !== 0) {
    const reason = ruby.error?.message ?? ruby.stderr.trim().split('\n')[0];
    console.log(`  did not run: ${reason}`);
    continue;
  }
  // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- JSON.parse() returns any; the cast types it.
  const result = /** @type {Result} */ (JSON.parse(ruby.stdout));
  for (const [fixture, { compiled, cold }] of Object.entries(result)) {
    console.log(
      `  ${fixture.padEnd(10)} compiled once ${format(compiled)}   parsed every call ${format(cold)}`
    );
  }
}
