import { parseOutput } from '../../src/expression.ts';
import { tokenize } from '../../src/tokenize.ts';

// Written out rather than imported, so a mistake in the engine's own lists
// shows up as a golden failure instead of passing on both sides.
const ESCAPING = new Set(['escape', 'escape_once', 'h', 'raw']);
const DECODING = new Set([
  'base64_decode',
  'base64_url_safe_decode',
  'url_decode',
]);

/**
 * @typedef {object} GoldenCase
 * @property {string} id
 * @property {string} template
 * @property {Record<string, unknown>} [variables]
 * @property {string} [deviation] Name of the documented deviation from
 *   Shopify; the case then asserts `deviationOutput` or `deviationError`
 *   instead of the recorded result, and its note says why.
 * @property {string} [note] Why the case is unusual: why it deviates, or why
 *   it needs escape: false.
 * @property {string} [deviationOutput]
 * @property {string} [deviationError] The name of the JS error class the
 *   engine throws, such as LiquidSyntaxError.
 * @property {string} [deviationMessage] The message of that error, with its
 *   position.
 * @property {boolean} [escape] `false` checks only escaping-off mode, for a
 *   case whose escapeVariant() can't say what escaping mode prints: one that
 *   assigns or captures, since those store safe values, or one that prints an
 *   array.
 * @property {string} [todo] Why this case can't pass yet; until it does, the
 *   test must fail.
 */

/** The deviations docs/COMPATIBILITY.md names. */
const DEVIATIONS = new Set([
  'safe-integers',
  'compile-time-errors',
  'strict-markup',
  'break-ends-case',
  'huge-indexes',
  'invalid-utf8',
  'uniq-by-value',
  'subnormal-rounding',
  'stable-sort',
]);

/** @type {Record<string, (value: unknown) => boolean>} */
const optional = {
  variables: isPlainObject,
  deviation: (value) => DEVIATIONS.has(/** @type {string} */ (value)),
  note: (value) => typeof value === 'string',
  deviationOutput: (value) => typeof value === 'string',
  deviationError: (value) => typeof value === 'string',
  deviationMessage: (value) => typeof value === 'string',
  escape: (value) => typeof value === 'boolean',
  todo: (value) => typeof value === 'string',
};

// Same patterns as render.rb, so both sides agree on what a tag means.
/** @type {Record<string, RegExp>} */
const tags = { $bigint: /^-?\d+$/, $float: /^-?\d+\.\d+$/ };

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isPlainObject(value) {
  return (
    typeof value === 'object' &&
    value !== null &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

/**
 * Turns the tags JSON can't express into JS values: `$bigint` becomes a BigInt
 * and `$float` a plain number, so 10.0 arrives as 10 (a documented deviation).
 * @param {unknown} value
 * @returns {unknown}
 */
export function decodeValue(value) {
  if (Array.isArray(value)) return value.map(decodeValue);
  if (!isPlainObject(value)) return value;
  const tag = Object.keys(tags).find((key) => key in value);
  if (tag === undefined) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, decodeValue(entry)])
    );
  }
  const raw = value[tag];
  if (
    Object.keys(value).length !== 1 ||
    typeof raw !== 'string' ||
    !tags[tag].test(raw)
  ) {
    throw new Error(`Bad ${tag} value: ${JSON.stringify(value)}`);
  }
  return tag === '$bigint' ? BigInt(raw) : Number(raw);
}

/**
 * The cases in one file, checked field by field so that a malformed case
 * fails before Ruby sees it.
 * @param {string} file name used in errors
 * @param {string} text the file's contents
 * @returns {GoldenCase[]}
 */
export function parseCaseFile(file, text) {
  /** @type {unknown} */
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new Error(`${file}: invalid JSON`, { cause: error });
  }
  if (!Array.isArray(data)) {
    throw new Error(`${file}: expected an array of cases`);
  }
  return data.map((value, index) => {
    if (!isPlainObject(value)) {
      throw new Error(`${file} case ${index}: expected an object`);
    }
    if (typeof value.id !== 'string' || value.id === '') {
      throw new Error(`${file} case ${index}: id must be a non-empty string`);
    }
    const where = `${file} case ${JSON.stringify(value.id)}`;
    if (typeof value.template !== 'string') {
      throw new Error(`${where}: template must be a string`);
    }
    for (const [key, field] of Object.entries(value)) {
      if (key === 'id' || key === 'template') continue;
      const valid = optional[key];
      if (!Object.hasOwn(optional, key)) {
        throw new Error(`${where}: unknown field ${key}`);
      }
      if (!valid(field)) throw new Error(`${where}: ${key} has the wrong type`);
    }
    const outcomes = ['deviationOutput', 'deviationError'].filter((key) =>
      Object.hasOwn(value, key)
    ).length;
    if (
      value.deviation === undefined
        ? outcomes > 0
        : outcomes !== 1 || value.note === undefined
    ) {
      throw new Error(
        `${where}: a deviation needs a note and either deviationOutput or deviationError, and only a deviation has them`
      );
    }
    if (
      value.deviationMessage !== undefined &&
      value.deviationError === undefined
    ) {
      throw new Error(`${where}: only a deviationError has a deviationMessage`);
    }
    if (value.escape !== false && storesSafeValue(value.template)) {
      throw new Error(
        `${where}: a case that assigns or captures needs escape: false`
      );
    }
    try {
      decodeValue(value.variables);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`${where}: ${reason}`, { cause: error });
    }
    return /** @type {GoldenCase} */ (value);
  });
}

/**
 * The template whose Shopify output is what escaping mode must print for
 * `template`: each output whose chain has no ESCAPING filter after its last
 * DECODING filter escapes its result. Anything that doesn't parse is left as
 * it is, since Shopify fails on it either way.
 * @param {string} template
 * @returns {string}
 */
export function escapeVariant(template) {
  /** @type {import('../../src/tokenize.ts').Token[]} */
  let tokens;
  try {
    tokens = tokenize(template);
  } catch {
    return template;
  }
  /** @type {number[]} */
  const ends = [];
  for (const token of tokens) {
    if (token.type !== 'output' || token.offset === token.end) continue;
    /** @type {import('../../src/expression.ts').FilterCall[]} */
    let calls;
    try {
      calls = parseOutput(template, token.offset, token.end).filters;
    } catch {
      continue;
    }
    const decoded = calls.findLastIndex(({ name }) => DECODING.has(name));
    if (calls.slice(decoded + 1).some(({ name }) => ESCAPING.has(name))) {
      continue;
    }
    ends.push(token.end);
  }
  let variant = template;
  for (const end of ends.reverse()) {
    variant = `${variant.slice(0, end)} | escape${variant.slice(end)}`;
  }
  return variant;
}

/**
 * Whether `template` assigns or captures. Those store safe values, so
 * escapeVariant() can't say what escaping mode prints for it.
 * @param {string} template
 */
export function storesSafeValue(template) {
  return /\{%-?\s*(?:assign|capture)\b/.test(template);
}

/**
 * The template whose Shopify output escaping mode must print for `testCase`,
 * or undefined when that is the case's own output or can't be expressed.
 * @param {Pick<GoldenCase, 'template' | 'escape'>} testCase
 */
export function variantOf({ template, escape }) {
  if (escape === false) return;
  const variant = escapeVariant(template);
  return variant === template ? undefined : variant;
}

/**
 * Throws if an id appears twice, naming both files.
 * @param {Iterable<[string, GoldenCase[]]>} files
 */
export function findDuplicateIds(files) {
  /** @type {Map<string, string>} */
  const seen = new Map();
  for (const [file, cases] of files) {
    for (const { id } of cases) {
      const first = seen.get(id);
      if (first !== undefined) {
        throw new Error(
          `Duplicate golden case id ${id} in ${first} and ${file}`
        );
      }
      seen.set(id, file);
    }
  }
}

/**
 * Whether Shopify's `result` for `testCase` no longer matches `recorded`.
 * @param {GoldenCase} testCase
 * @param {unknown} result
 * @param {unknown} recorded
 */
export function hasDrifted(testCase, result, recorded) {
  if (recorded === undefined) return true;
  // The engine is tested against deviationOutput, never the recording, and
  // some deviations record output that differs between platforms. What must
  // hold is that Shopify still prints something else.
  if (testCase.deviationOutput !== undefined) {
    return (
      /** @type {{ output?: unknown }} */ (result).output ===
      testCase.deviationOutput
    );
  }
  return JSON.stringify(result) !== JSON.stringify(recorded);
}
