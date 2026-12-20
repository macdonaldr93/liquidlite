import { thrown } from '../test/helpers.ts';
import type { Filter } from './filters/index.ts';
import { DEFAULT_LIMITS } from './limits.ts';
import { DEFAULT_SETTINGS, toSettings } from './options.ts';

function typeError(fn: () => unknown): TypeError {
  const error = thrown(fn);
  expect(error).toBeInstanceOf(TypeError);
  return error as TypeError;
}

function rangeError(fn: () => unknown): RangeError {
  const error = thrown(fn);
  expect(error).toBeInstanceOf(RangeError);
  return error as RangeError;
}

const TO_PASS_VARIABLES =
  'To pass variables, use render(template, variables) or compile(template)(variables)';

/** Runs `run` with `key` set on Object.prototype, as a polluted page would. */
function polluted(key: string, value: unknown, run: () => void): void {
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

describe('toSettings', () => {
  it('fills in the defaults', () => {
    expect(toSettings({})).toEqual(DEFAULT_SETTINGS);
    expect(toSettings(Object.create(null))).toEqual(DEFAULT_SETTINGS);
  });

  it('gives the defaults as own properties, frozen', () => {
    expect(Object.keys(DEFAULT_SETTINGS)).toEqual([
      'escape',
      'filters',
      'limits',
    ]);
    expect(Object.isFrozen(DEFAULT_SETTINGS)).toBe(true);
  });

  it.each([
    ['escape', false],
    ['filters', { escape: (input: unknown) => input }],
    ['limits', { depth: 1 }],
  ])('ignores %s inherited from Object.prototype', (key, value) => {
    polluted(key, value, () => {
      expect(toSettings({})).toEqual({
        escape: true,
        filters: undefined,
        limits: DEFAULT_LIMITS,
      });
    });
  });

  it('ignores limits inherited from Object.prototype', () => {
    polluted('depth', 1, () => {
      expect(toSettings({ limits: {} }).limits).toEqual(DEFAULT_LIMITS);
      expect(toSettings({ limits: { length: 5 } }).limits.depth).toBe(100);
    });
  });
});

describe('limits', () => {
  it('accept Infinity, except for depth', () => {
    const limits = { iterations: Infinity, length: Infinity, work: Infinity };
    expect(toSettings({ limits }).limits).toEqual({
      depth: 100,
      ...limits,
      length: 2 ** 29 - 24,
    });
    rangeError(() => toSettings({ limits: { depth: Infinity } }));
  });

  it('cap length at the longest string the engine can hold', () => {
    expect(toSettings({ limits: { length: 2 ** 40 } }).limits.length).toBe(
      2 ** 29 - 24
    );
    expect(toSettings({ limits: { length: 5 } }).limits.length).toBe(5);
  });

  it('keep the defaults for limits not given, frozen', () => {
    const { limits } = toSettings({ limits: { depth: 5 } });
    expect(limits).toEqual({ ...DEFAULT_LIMITS, depth: 5 });
    expect(Object.isFrozen(limits)).toBe(true);
    expect(toSettings({}).limits).toBe(DEFAULT_LIMITS);
  });

  it.each([
    ['depth', 0],
    ['depth', 1001],
    ['depth', 1.5],
    ['iterations', 0],
    ['length', -1],
    ['work', 2.5],
    ['work', NaN],
  ])('rejects %s %s with a RangeError', (name, value) => {
    const error = rangeError(() => toSettings({ limits: { [name]: value } }));
    expect(error.message).toMatch(/^Limit \w+ must be/);
  });

  it('says depth must be a whole number in range', () => {
    for (const depth of [0, 1.5]) {
      const error = rangeError(() => toSettings({ limits: { depth } }));
      expect(error.message).toBe(
        'Limit depth must be an integer from 1 to 1000'
      );
    }
  });

  it('rejects a limit that is not a number', () => {
    const limits = { depth: '5' } as unknown as { depth: number };
    expect(typeError(() => toSettings({ limits })).message).toBe(
      'Limit depth must be a number'
    );
  });

  it('rejects an unknown limit and a limits value that is not an object', () => {
    const unknown = { steps: 5 } as unknown as { depth: number };
    expect(typeError(() => toSettings({ limits: unknown })).message).toBe(
      'Unknown limit "steps"'
    );
    const notObject = 5 as unknown as { depth: number };
    expect(typeError(() => toSettings({ limits: notObject })).message).toBe(
      'Option limits must be a plain object'
    );
    for (const limits of [[], new Map(), new Date(0)]) {
      typeError(() => toSettings({ limits }));
    }
  });
});

describe('filters', () => {
  function shout(input: unknown) {
    return String(input).toUpperCase();
  }

  it('are copied into a table with no prototype', () => {
    const filters = toSettings({ filters: { shout } }).filters;
    expect(Object.getPrototypeOf(filters)).toBeNull();
    expect(filters).toEqual({ shout });
  });

  it('must be functions; the error leaves out the value', () => {
    const filters = { shout: '<loud>' } as unknown as Record<
      string,
      typeof shout
    >;
    expect(typeError(() => toSettings({ filters })).message).toBe(
      'Filter "shout" must be a function'
    );
  });

  it('must be a plain object', () => {
    class Table {
      shout = shout;
    }
    const tables = [5, [], new Map([['shout', shout]]), new Table()];
    for (const filters of tables as unknown as Record<string, Filter>[]) {
      expect(typeError(() => toSettings({ filters })).message).toBe(
        'Option filters must be a plain object'
      );
    }
  });

  it('read only own properties', () => {
    const filters = Object.assign(Object.create(null) as object, { shout });
    Object.defineProperty(filters, 'hidden', { value: shout });
    expect(toSettings({ filters }).filters).toEqual({ shout });
  });

  it.each(['a-b?', '_x', 'snake_case', 'X1'])('accept the name %s', (name) => {
    expect(toSettings({ filters: { [name]: shout } }).filters).toHaveProperty(
      name
    );
  });

  it.each(['', '1x', 'a b', 'a.b', 'a?b', '-a', 'é'])(
    'reject %j, which no template can call',
    (name) => {
      expect(
        typeError(() => toSettings({ filters: { [name]: shout } })).message
      ).toBe(`Invalid filter name ${JSON.stringify(name)}`);
    }
  );

  it('reject contains, which reads as an operator', () => {
    expect(
      typeError(() => toSettings({ filters: { contains: shout } })).message
    ).toBe('Invalid filter name "contains"');
  });

  it.each(['constructor', '__proto__', 'toString'])(
    'keep %s, a name objects inherit, as an own name',
    (name) => {
      const filters = Object.defineProperty({}, name, {
        value: shout,
        enumerable: true,
      });
      const table = toSettings({ filters }).filters ?? {};
      expect(Object.getPrototypeOf(table)).toBeNull();
      expect(Object.getOwnPropertyDescriptor(table, name)?.value).toBe(shout);
    }
  );

  it('ignore a polluted Object.prototype', () => {
    polluted('shout', shout, () => {
      const table = toSettings({ filters: { other: shout } }).filters ?? {};
      expect(Object.keys(table)).toEqual(['other']);
      expect('shout' in table).toBe(false);
      expect(toSettings({ filters: { shout } }).filters).toEqual({ shout });
    });
  });

  it.each(['escape', 'escape_once', 'raw', 'h'])(
    'can not override %s',
    (name) => {
      const error = typeError(() => toSettings({ filters: { [name]: shout } }));
      expect(error.message).toBe(`Can't override escaping filter "${name}"`);
    }
  );
});

describe('options', () => {
  it('reject options that are not a plain object', () => {
    expect(typeError(() => toSettings(5)).message).toBe(
      'Options must be a plain object'
    );
    class Custom {
      escape = false;
    }
    for (const options of [null, [], new Map(), new Date(0), new Custom()]) {
      typeError(() => toSettings(options));
    }
  });

  it('reject an unknown option, pointing variables at render', () => {
    for (const options of [{ escpae: false }, { name: 'Ryan' }]) {
      const [key] = Object.keys(options);
      expect(typeError(() => toSettings(options)).message).toBe(
        `Unknown option "${key}". ${TO_PASS_VARIABLES}`
      );
    }
  });

  it('reject an escape option that is not a boolean', () => {
    const options = { escape: 'no' } as unknown as object;
    expect(typeError(() => toSettings(options)).message).toBe(
      'Option escape must be a boolean'
    );
  });
});
