import * as library from '@bloombug/liquidlite';
import * as core from '@bloombug/liquidlite/core';
import * as filters from '@bloombug/liquidlite/filters';
import { all, strings, upcase, where } from '@bloombug/liquidlite/filters';
import {
  compile,
  render,
  safe,
  type Filter,
  type Limits,
  type LiquidLimitError,
  type Options,
  type SafeHtml,
  type Template,
} from '@bloombug/liquidlite';

interface Card {
  name: string;
  price: number;
  tags?: string[];
}

describe('compile<V>', () => {
  const card = compile<Card>('{{ name }} {{ price }}');

  it('returns a Template<V>', () => {
    expectTypeOf(card).toEqualTypeOf<Template<Card>>();
    expectTypeOf(card).returns.toEqualTypeOf<string>();
  });

  it('checks the variables against V', () => {
    expectTypeOf(card).toBeCallableWith({ name: 'Mug', price: 12 });
    expectTypeOf(card).toBeCallableWith({
      name: 'Mug',
      price: 12,
      tags: ['a'],
    });
    // @ts-expect-error price is required.
    expectTypeOf(card).toBeCallableWith({ name: 'Mug' });
    // @ts-expect-error price is a number.
    expectTypeOf(card).toBeCallableWith({ name: 'Mug', price: '12' });
    // @ts-expect-error colour isn't in Card; an object literal is checked.
    expectTypeOf(card({ name: 'Mug', price: 12, colour: 'red' })).toBeString();
  });

  it('requires variables when V has required keys', () => {
    // @ts-expect-error Card has required keys.
    expectTypeOf(card).toBeCallableWith();
    // @ts-expect-error Card has required keys.
    expectTypeOf(card).toBeCallableWith(null);
  });

  it('makes variables optional when every key of V is', () => {
    const greet = compile<{ name?: string }>('{{ name }}');
    expectTypeOf(greet).toBeCallableWith();
    expectTypeOf(greet).toBeCallableWith({ name: 'x' });
  });

  it('accepts any object, or none, without a type argument', () => {
    const loose = compile('{{ anything }}');
    expectTypeOf(loose).toBeCallableWith();
    expectTypeOf(loose).toBeCallableWith({ a: 1 });
    expectTypeOf(loose).toBeCallableWith(null);
    expectTypeOf(loose).toBeCallableWith(undefined);
    // @ts-expect-error Variables are an object.
    expectTypeOf(loose).toBeCallableWith(5);
  });

  it('takes options', () => {
    expectTypeOf(compile).toBeCallableWith('', {
      escape: false,
      limits: { depth: 5 },
    });
    expectTypeOf(compile).toBeCallableWith('', {
      filters: { shout: (input: unknown) => String(input) },
    });
    expectTypeOf(render).toBeCallableWith('', null, {
      filters: {
        pad: (input: unknown, ...args: unknown[]) => [input, ...args],
      },
    });
    // @ts-expect-error Filters are functions.
    expectTypeOf(compile).toBeCallableWith('', { filters: { shout: 'x' } });
    // @ts-expect-error Limits are numbers.
    expectTypeOf(compile).toBeCallableWith('', { limits: { depth: '5' } });
    // @ts-expect-error steps isn't a limit.
    expectTypeOf(compile).toBeCallableWith('', { limits: { steps: 5 } });
  });

  // Type tests run with exactOptionalPropertyTypes on, as a consumer may.
  it('takes undefined for any option or limit, as if it were absent', () => {
    expectTypeOf(compile).toBeCallableWith('', { escape: undefined });
    expectTypeOf(compile).toBeCallableWith('', {
      filters: undefined,
      limits: undefined,
    });
    expectTypeOf(compile).toBeCallableWith('', {
      limits: { depth: undefined, work: undefined },
    });
  });
});

describe('render<V>', () => {
  const data = {} as Card;

  it('accepts an interface value, with V given or inferred', () => {
    expectTypeOf(render<Card>).toBeCallableWith('{{ name }}', data);
    expectTypeOf(render).toBeCallableWith('{{ name }}', data);
    expectTypeOf(render).toBeCallableWith('{{ name }}', data, {
      escape: false,
    });
  });

  it('checks the variables against V', () => {
    expectTypeOf(render<Card>).toBeCallableWith('{{ name }}', {
      // @ts-expect-error name is a string.
      name: 1,
      price: 2,
    });
  });

  it('requires variables when V has required keys', () => {
    // @ts-expect-error Card has required keys.
    expectTypeOf(render<Card>).toBeCallableWith('{{ name }}');
  });

  it('makes variables optional otherwise', () => {
    expectTypeOf(render).toBeCallableWith('{{ name }}');
    expectTypeOf(render).toBeCallableWith('{{ name }}', null, {});
    expectTypeOf(render).toBeCallableWith('{{ name }}', undefined, {});
    expectTypeOf(render<{ name?: string }>).toBeCallableWith('{{ name }}');
    // @ts-expect-error Variables are an object.
    expectTypeOf(render).toBeCallableWith('{{ name }}', 5);
  });
});

describe('the other exports', () => {
  it('types safe(), filters, limits and limit errors', () => {
    expectTypeOf(safe).returns.toEqualTypeOf<SafeHtml>();
    expectTypeOf(safe).toBeCallableWith('<b>');
    // A browser TrustedHTML, as the trusted-types typings describe it.
    expectTypeOf(safe).toBeCallableWith({ toJSON: () => '<b>' });
    // @ts-expect-error Numbers aren't HTML.
    expectTypeOf(safe).toBeCallableWith(5);
    const lookalike = { html: '<b>', toString: () => '<b>' };
    // @ts-expect-error A lookalike doesn't type-check as SafeHtml.
    // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment -- the type error is the point
    const html: SafeHtml = lookalike;
    expectTypeOf(html).toEqualTypeOf<SafeHtml>();
    // @ts-expect-error SafeHtml is a type only; safe() makes one.
    expectTypeOf(library.SafeHtml).toBeAny();
    expectTypeOf<Filter>().parameters.toEqualTypeOf<
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the type under test
      [input: any, ...args: any[]]
    >();
    expectTypeOf<() => string>().toExtend<Filter>();
    expectTypeOf<() => void>().toExtend<Filter>();
    expectTypeOf<() => unknown[]>().toExtend<Filter>();
    expectTypeOf<() => Map<string, Date>>().toExtend<Filter>();
    expectTypeOf<() => Record<string, unknown> | null>().toExtend<Filter>();
    expectTypeOf<() => Promise<string>>().not.toExtend<Filter>();
    expectTypeOf<() => PromiseLike<string>>().not.toExtend<Filter>();
    // A render can't wait for an async filter.
    expectTypeOf(compile).toBeCallableWith('', {
      // @ts-expect-error An async function returns a promise.
      // eslint-disable-next-line @typescript-eslint/require-await -- an async filter is the point
      filters: { later: async (input: string) => input },
    });
    expectTypeOf<
      (input: unknown, count?: unknown) => SafeHtml
    >().toExtend<Filter>();
    expectTypeOf<(input: string, count: number) => string>().toExtend<Filter>();
    expectTypeOf<Limits>().toEqualTypeOf<{
      depth: number;
      iterations: number;
      length: number;
      work: number;
    }>();
    expectTypeOf<LiquidLimitError['limit']>().toEqualTypeOf<keyof Limits>();
    expectTypeOf<Options['limits']>().toEqualTypeOf<
      { [Name in keyof Limits]?: Limits[Name] | undefined } | undefined
    >();
  });

  it('types where each error happened as one { line, column }', () => {
    interface At {
      line: number;
      column: number;
    }
    expectTypeOf(library.LiquidSyntaxError).constructorParameters.toEqualTypeOf<
      [message: string, at: At]
    >();
    expectTypeOf(library.LiquidRenderError).constructorParameters.toEqualTypeOf<
      [message: string, at: At, options?: { cause?: unknown } | undefined]
    >();
    expectTypeOf(library.LiquidLimitError).constructorParameters.toEqualTypeOf<
      [limit: keyof Limits, max: number, at: At]
    >();
  });
});

describe('the core and filters entries', () => {
  it('give core the default entry’s API and types', () => {
    expectTypeOf(core.compile).toEqualTypeOf(compile);
    expectTypeOf(core.render).toEqualTypeOf(render);
    expectTypeOf<core.Options>().toEqualTypeOf<Options>();
    expectTypeOf<core.Template<Card>>().toEqualTypeOf<Template<Card>>();
    expectTypeOf<core.SafeHtml>().toEqualTypeOf<SafeHtml>();
    expectTypeOf<core.Filter>().toEqualTypeOf<Filter>();
    expectTypeOf<core.Limits>().toEqualTypeOf<Limits>();
  });

  it('type each filter as a Filter, and the groups as readonly records', () => {
    expectTypeOf(upcase).toEqualTypeOf<Filter>();
    expectTypeOf(filters.defaultTo).toEqualTypeOf<Filter>();
    expectTypeOf(strings.default).toEqualTypeOf<Filter>();
    expectTypeOf(strings.upcase).toEqualTypeOf<Filter>();
    expectTypeOf(all.where).toEqualTypeOf<Filter>();
    expectTypeOf(all).toExtend<Readonly<Record<string, Filter>>>();
    // @ts-expect-error The groups are readonly.
    strings.upcase = upcase;
    // @ts-expect-error A group holds only its own filters.
    expectTypeOf(strings.where).toEqualTypeOf<Filter>();
  });

  it('accept the groups, and filters picked from them, as options', () => {
    expectTypeOf(core.render).toBeCallableWith('{{ x }}', {}, { filters: all });
    expectTypeOf(core.render).toBeCallableWith(
      '{{ x }}',
      {},
      { filters: { ...strings, where, shout: upcase } }
    );
  });
});
