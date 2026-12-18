// Reads and checks golden case files. Shared by batch.mjs, which must reject a
// malformed case before Ruby sees it, and by the replay tests, which decode
// variables the same way render.rb does.

/**
 * @typedef {object} GoldenCase
 * @property {string} id
 * @property {string} template
 * @property {Record<string, unknown>} [variables]
 * @property {number} [deviation] Number of the documented deviation from
 *   Shopify; the case then asserts `deviationOutput` instead of the recorded
 *   result.
 * @property {string} [note] Why the deviation exists.
 * @property {string} [deviationOutput]
 * @property {boolean} [escape] `false` checks only escaping-off mode, once the
 *   engine can escape.
 * @property {string} [todo] Why this case can't pass yet; until it does, the
 *   test must fail.
 */

/** @type {Record<string, (value: unknown) => boolean>} */
const optional = {
  variables: isPlainObject,
  deviation: Number.isInteger,
  note: (value) => typeof value === 'string',
  deviationOutput: (value) => typeof value === 'string',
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
 * The cases in one file, checked field by field.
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
