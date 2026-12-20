import { LiquidLimitError } from './errors.ts';
import { escapeHtml, isSafe, safe } from './escape.ts';
import { DEFAULT_LIMITS, swapLimits } from './limits.ts';

describe('escapeHtml()', () => {
  it('replaces the five HTML characters with entities', () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe(
      '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;'
    );
  });

  it('leaves other characters alone', () => {
    expect(escapeHtml('é `= \u2028 \u0000 😀 /')).toBe(
      'é `= \u2028 \u0000 😀 /'
    );
  });

  it('gives the same answer however calls alternate', () => {
    // A global regex used for testing would carry lastIndex between calls.
    for (let i = 0; i < 3; i++) {
      expect(escapeHtml('ab<')).toBe('ab&lt;');
      expect(escapeHtml('<')).toBe('&lt;');
      expect(escapeHtml('abc')).toBe('abc');
    }
  });
});

describe('safe()', () => {
  it('marks text as safe', () => {
    expect(isSafe(safe('<b>'))).toBe(true);
    expect(String(safe('<b>'))).toBe('<b>');
  });

  it('is the only way to make a safe value', () => {
    expect(isSafe('<b>')).toBe(false);
    expect(isSafe({ html: '<b>' })).toBe(false);
    expect(isSafe(Object.create(null))).toBe(false);
    expect(
      isSafe(Object.create(Object.getPrototypeOf(safe('x')) as object))
    ).toBe(false);
  });

  it('rejects anything but a string or TrustedHTML', () => {
    expect(() => safe(1 as unknown as string)).toThrow(
      new TypeError('Expected a string or TrustedHTML')
    );
    expect(() => safe(safe('x') as unknown as string)).toThrow(TypeError);
  });

  describe('with Trusted Types', () => {
    /** Stands in for a browser TrustedHTML. */
    class TrustedHTML {
      readonly #html: string;

      constructor(html: string) {
        this.#html = html;
      }

      toJSON(): string {
        return this.#html;
      }

      toString(): string {
        return this.#html;
      }
    }

    beforeEach(() => {
      vi.stubGlobal('trustedTypes', {
        isHTML: (value: unknown) => value instanceof TrustedHTML,
      });
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it('accepts a TrustedHTML as its HTML', () => {
      const value = safe(new TrustedHTML('<b>'));
      expect(isSafe(value)).toBe(true);
      expect(value.html).toBe('<b>');
    });

    it('still rejects other objects', () => {
      expect(() => safe({ toJSON: () => '<b>' })).toThrow(TypeError);
    });
  });

  it.each([
    ['undefined', undefined],
    ['without isHTML', {}],
  ])('rejects objects when trustedTypes is %s', (_, trustedTypes) => {
    vi.stubGlobal('trustedTypes', trustedTypes);
    try {
      expect(() => safe({ toString: () => '<b>' } as never)).toThrow(
        new TypeError('Expected a string or TrustedHTML')
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('ignores a trustedTypes planted on Object.prototype', () => {
    Object.defineProperty(Object.prototype, 'trustedTypes', {
      value: { isHTML: () => true },
      configurable: true,
    });
    try {
      expect(() => safe({ toString: () => '<b>' } as never)).toThrow(TypeError);
    } finally {
      Reflect.deleteProperty(Object.prototype, 'trustedTypes');
    }
  });
});

describe('the length limit', () => {
  afterEach(() => {
    swapLimits(DEFAULT_LIMITS);
  });

  it('escapes text as long as the limit', () => {
    swapLimits({ ...DEFAULT_LIMITS, length: 4 });
    expect(escapeHtml('<<<<')).toBe('&lt;&lt;&lt;&lt;');
  });

  it('rejects longer text before escaping it', () => {
    swapLimits({ ...DEFAULT_LIMITS, length: 4 });
    expect(() => escapeHtml('aaaaa')).toThrow(LiquidLimitError);
  });
});
