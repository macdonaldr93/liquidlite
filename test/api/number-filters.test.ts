import {
  bestTime,
  limitFailure,
  renderFailure,
  renderTemplate,
} from '../helpers.ts';

describe('number filters', () => {
  it('reports division by zero without the values', () => {
    expect(renderFailure('{{ 1 | divided_by: 0 }}').message).toBe(
      'Filter "divided_by": Divided by 0 at line 1, column 8'
    );
    expect(renderFailure('{{ 1.5 | modulo: 0.0 }}').message).toBe(
      'Filter "modulo": Divided by 0 at line 1, column 10'
    );
  });

  it('refuses to round Infinity or NaN, or to Infinity places', () => {
    const infinity = `${'9'.repeat(400)}.0`;
    for (const filter of ['round', 'floor', 'ceil']) {
      expect(renderFailure(`{{ ${infinity} | ${filter} }}`).message).toBe(
        `Filter "${filter}": Can't round Infinity or NaN at line 1, column 409`
      );
    }
    expect(renderFailure(`{{ 1.5 | round: ${infinity} }}`).message).toBe(
      `Filter "round": Can't round Infinity or NaN at line 1, column 10`
    );
  });

  it('charges subtracting big integers as adding them, not as multiplying', () => {
    const a = 2n ** 640n;
    const limits = { work: 200 };
    // Assigned, so printing a long result costs nothing.
    for (const op of ['plus', 'minus']) {
      expect(
        renderTemplate(`{% assign b = a | ${op}: a %}`, { a }, { limits })
      ).toBe('');
    }
    const error = limitFailure(() =>
      renderTemplate('{% assign b = a | times: a %}', { a }, { limits })
    );
    expect(error.limit).toBe('work');
  });

  it('counts the digits of a BigInt result toward the length limit', () => {
    const limits = { length: 41 };
    // Assigned, not printed, so only the filter's check can stop it.
    const template = '{% assign m = n | times: n %}{{ m.size }}';
    expect(renderTemplate(template, { n: 10n ** 20n }, { limits })).toBe('17');
    const error = limitFailure(() =>
      renderTemplate(template, { n: 10n ** 21n }, { limits })
    );
    expect(error).toMatchObject({ limit: 'length', max: 41 });
  });

  it.each([Infinity, 2 ** 28])(
    'makes BigInt results under a length limit of %d',
    (length) => {
      expect(
        renderTemplate(
          '{{ n | plus: 1 }}',
          { n: 10n ** 30n },
          {
            limits: { length },
          }
        )
      ).toBe(`1${'0'.repeat(29)}1`);
    }
  );

  // BigInts this long must never be converted to decimal text, which takes
  // far longer than arithmetic on them.
  describe('on BigInts near the length limit', () => {
    // Without a work limit, so length is the limit these reach.
    const limits = { length: 1_000_000, work: Infinity };
    function loop(variable: string, filter: string) {
      return `{% for i in (1..20) %}{% assign y = ${variable} | ${filter} %}{% endfor %}`;
    }
    function time(template: string, variables: object) {
      return bestTime(() => renderTemplate(template, variables, { limits }), 2);
    }

    it('checks a value just under the limit about as fast as a shorter one', () => {
      const under = 10n ** 999_999n;
      const half = 10n ** 500_000n;
      const near = time(loop('n', 'plus: 1'), { n: under });
      const far = time(loop('n', 'plus: 1'), { n: half });
      expect(near).toBeLessThan(far * 10);
    });

    it('stops repeated squaring at the limit, no slower than the squaring', () => {
      const square =
        '{% for i in (1..30) %}{% assign n = n | times: n %}{% endfor %}';
      const seed = { n: 10n ** 1000n };
      const failing = bestTime(() =>
        limitFailure(() => renderTemplate(square, seed, { limits }))
      );
      const last = 10n ** 256_000n;
      const once = time('{% assign y = n | times: n %}', { n: last });
      expect(failing).toBeLessThan(once * 20);
    });

    it('divides and rounds a long BigInt as fast as it adds to it', () => {
      const n = { n: 7n * 10n ** 499_990n };
      // Dividing costs more than adding, but decimal text would cost a
      // thousand times more.
      const add = time(loop('n', 'plus: 1'), n);
      expect(time(loop('n', 'divided_by: 1.5'), n)).toBeLessThan(add * 100);
      expect(time(loop('n', 'round: -1'), n)).toBeLessThan(add * 100);
      expect(time(loop('n', 'times: 0.5'), n)).toBeLessThan(add * 100);
    });
  });
});
