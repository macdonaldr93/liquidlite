import { LiquidLimitError } from '../errors.ts';
import { safe } from '../escape.ts';
import { DEFAULT_LIMITS, swapLimits } from '../limits.ts';
import { escape, escapeOnce, raw } from './html.ts';

describe('escape()', () => {
  it('escapes the text of any value', () => {
    expect(escape('<b>')).toBe('&lt;b&gt;');
    expect(escape(5)).toBe('5');
    expect(escape(true)).toBe('true');
    expect(escape([1, '<', [2, null]])).toBe('[1, &quot;&lt;&quot;, [2, nil]]');
    expect(escape({ a: '<' })).toBe('{&quot;a&quot;=&gt;&quot;&lt;&quot;}');
  });

  it('keeps nil as nil', () => {
    expect(escape(undefined)).toBeUndefined();
    expect(escape(null)).toBeNull();
  });

  it('returns a safe value unchanged', () => {
    const html = safe('<b>');
    expect(escape(html)).toBe(html);
  });
});

describe('escapeOnce()', () => {
  it('leaves named and decimal entities alone', () => {
    expect(escapeOnce('&amp; &lt; &#123; &nbsp; &AMP;')).toBe(
      '&amp; &lt; &#123; &nbsp; &AMP;'
    );
  });

  it('escapes everything else, hex entities included', () => {
    expect(escapeOnce(`&#x27; & < > " ' &a1; &#; &#12a; &&amp;`)).toBe(
      '&amp;#x27; &amp; &lt; &gt; &quot; &#39; &amp;a1; &amp;#; &amp;#12a; &amp;&amp;'
    );
  });

  it('prints nil as empty text', () => {
    expect(escapeOnce(undefined)).toBe('');
    expect(escapeOnce(null)).toBe('');
  });

  it('returns a safe value unchanged', () => {
    const html = safe('<b>&');
    expect(escapeOnce(html)).toBe(html);
  });
});

describe('raw()', () => {
  it('returns its input', () => {
    const html = safe('<b>');
    expect(raw(html)).toBe(html);
    expect(raw('<b>')).toBe('<b>');
  });
});

describe('the length limit', () => {
  afterEach(() => {
    swapLimits(DEFAULT_LIMITS);
  });

  it('escapes text as long as the limit', () => {
    swapLimits({ ...DEFAULT_LIMITS, length: 4 });
    expect(escape('<<<<')).toBe('&lt;&lt;&lt;&lt;');
    expect(escapeOnce('<<<<')).toBe('&lt;&lt;&lt;&lt;');
  });

  it('rejects longer text before escaping it', () => {
    swapLimits({ ...DEFAULT_LIMITS, length: 4 });
    for (const fn of [escape, escapeOnce]) {
      expect(() => fn('aaaaa')).toThrow(LiquidLimitError);
    }
  });
});
