import {
  describeSource,
  LiquidError,
  LiquidLimitError,
  LiquidRenderError,
  LiquidSyntaxError,
} from './errors.ts';

describe('errors', () => {
  describe.each([
    ['LiquidError', () => new LiquidError('boom')],
    [
      'LiquidSyntaxError',
      () => new LiquidSyntaxError('boom', { line: 1, column: 1 }),
    ],
    [
      'LiquidRenderError',
      () => new LiquidRenderError('boom', { line: 1, column: 1 }),
    ],
    [
      'LiquidLimitError',
      () => new LiquidLimitError('depth', 100, { line: 1, column: 1 }),
    ],
  ])('%s', (name, create) => {
    it('sets its name and extends LiquidError and Error', () => {
      const error = create();

      expect(error.name).toBe(name);
      expect(error).toBeInstanceOf(LiquidError);
      expect(error).toBeInstanceOf(Error);
    });
  });

  it('LiquidSyntaxError keeps the position and adds it to the message', () => {
    const error = new LiquidSyntaxError('Unknown tag "foo"', {
      line: 3,
      column: 7,
    });

    expect(error.line).toBe(3);
    expect(error.column).toBe(7);
    expect(error.message).toBe('Unknown tag "foo" at line 3, column 7');
  });

  it('LiquidRenderError keeps the position and the cause', () => {
    const cause = new Error('inner');
    const error = new LiquidRenderError(
      'Filter "x" threw',
      { line: 2, column: 4 },
      { cause }
    );

    expect(error.line).toBe(2);
    expect(error.column).toBe(4);
    expect(error.cause).toBe(cause);
    expect(error.message).toBe('Filter "x" threw at line 2, column 4');
  });

  it('LiquidRenderError has no cause unless given one', () => {
    expect(
      new LiquidRenderError('boom', { line: 1, column: 1 })
    ).not.toHaveProperty('cause');
  });

  it.each([
    ['depth', 'Depth'],
    ['iterations', 'Iterations'],
    ['length', 'Length'],
    ['work', 'Work'],
  ] as const)('LiquidLimitError names the %s limit %s', (limit, human) => {
    const error = new LiquidLimitError(limit, 1000, { line: 5, column: 9 });

    expect(error.limit).toBe(limit);
    expect(error.max).toBe(1000);
    expect(error.line).toBe(5);
    expect(error.column).toBe(9);
    expect(error.message).toBe(`${human} exceeded 1000 at line 5, column 9`);
  });

  describe('describeSource()', () => {
    it('quotes the text', () => {
      expect(describeSource('{{ x')).toBe('"{{ x"');
    });

    it('cuts the text to 64 characters, ending with an ellipsis', () => {
      expect(describeSource('a'.repeat(64))).toBe(`"${'a'.repeat(64)}"`);
      expect(describeSource('a'.repeat(1000))).toBe(`"${'a'.repeat(63)}…"`);
    });

    it('escapes control, line-separator and bidi characters', () => {
      expect(describeSource('a\nb\u0000\u007f\u0085\u2028\u202e')).toBe(
        '"a\\nb\\u0000\\u007f\\u0085\\u2028\\u202e"'
      );
    });

    it('escapes zero-width, LRM, RLM, ALM and BOM characters', () => {
      expect(
        describeSource('a\u200b\u200e\u200f\u061c\u2060\ufeff\ufff9b')
      ).toBe('"a\\u200b\\u200e\\u200f\\u061c\\u2060\\ufeff\\ufff9b"');
    });
  });
});
