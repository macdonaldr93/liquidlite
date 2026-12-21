# @bloombug/liquidlite

[![npm](https://img.shields.io/npm/v/@bloombug/liquidlite)](https://www.npmjs.com/package/@bloombug/liquidlite)
[![CI](https://img.shields.io/github/actions/workflow/status/macdonaldr93/liquidlite/main.yml?branch=main&label=CI)](https://github.com/macdonaldr93/liquidlite/actions/workflows/main.yml)
[![Node](https://img.shields.io/node/v/@bloombug/liquidlite)](https://nodejs.org/)
[![License](https://img.shields.io/npm/l/@bloombug/liquidlite)](./LICENSE)

A small, synchronous Liquid engine for JavaScript and TypeScript. It renders
the core of Shopify's Liquid (outputs, filters, `if`, `unless`, `case`,
`for`, `assign` and `capture`) the way Shopify's liquid 5.14.1 does in strict
mode, and HTML-escapes every output by default. Templates never run code, and
limits stop a template from using too much time or memory. It has no
dependencies and is about 16.9 kB minified and brotlied.

```js
import { render } from '@bloombug/liquidlite';

render('Hi {{ name | capitalize }}!', { name: 'ann' }); // => 'Hi Ann!'
```

## Installation

```shell
npm install @bloombug/liquidlite
```

```shell
yarn add @bloombug/liquidlite
```

Works in Node 22.13+ and any browser with ES2022. Ships ESM, CommonJS and
TypeScript types. Upgrading from 1.x? Read the
[migration guide](./docs/MIGRATING-v2.md).

## Quick start

`render()` takes a template and its variables and returns a string. It keeps
the 256 most recently used templates compiled, so calling it again with the
same template doesn't parse it again.

```js
import { render } from '@bloombug/liquidlite';

const template = `{% for item in items %}{{ item.title }}: {{ item.price | times: 2 }}
{% endfor %}`;

const items = [
  { title: 'Mug', price: 12 },
  { title: 'Tee', price: 20 },
];

render(template, { items }); // => 'Mug: 24\nTee: 40\n'
```

Templates read own properties of plain objects and the keys of a `Map`. A
function is called with its object as `this`. A class instance is read
through its `toLiquid()`, or else its `toJSON()`.

`compile()` parses a template once and returns a function that renders it.
It throws `LiquidSyntaxError` straight away for a template that isn't valid,
and never caches.

```ts
import { compile } from '@bloombug/liquidlite';

const card = compile<{ name: string; price: number }>(
  '<h2>{{ name }}</h2><p>{{ price | divided_by: 100.0 }}</p>'
);

card({ name: 'Mug', price: 1250 }); // => '<h2>Mug</h2><p>12.5</p>'
```

## Escaping and `safe()`

Every output is HTML-escaped: `& < > " '` become entities. Wrap HTML you
trust in `safe()` to print it as it is. `safe()` takes a string or a browser
`TrustedHTML`.

```js
import { render, safe } from '@bloombug/liquidlite';

render('<p>{{ bio }}</p>', { bio: '<b>Hi</b>' }); // => '<p>&lt;b&gt;Hi&lt;/b&gt;</p>'
render('<p>{{ bio }}</p>', { bio: safe('<b>Hi</b>') }); // => '<p><b>Hi</b></p>'
```

Pass `escape: false` for text that isn't HTML, such as a plain-text email.

```js
import { render } from '@bloombug/liquidlite';

render('{{ a }} & {{ b }}', { a: '<A>', b: 'B' }, { escape: false }); // => '<A> & B'
```

Escaping makes output safe in HTML text and in quoted attribute values. It
doesn't make a URL, a `<script>` or a `style` safe. See
[Compatibility](./docs/COMPATIBILITY.md#where-escaped-output-is-safe).

## Custom filters

A filter is a function that takes the value before the pipe, then its
arguments. Its result is escaped unless it returns `safe()`. Built-ins of the
same name are replaced. Naming one `escape`, `escape_once`, `h` or `raw`
throws `TypeError`.

Here, `safe_url` allows only `http`, `https` and `mailto` links. It escapes
the URL itself, then returns `safe()` so the engine prints it as it is:

```js
import { render, safe } from '@bloombug/liquidlite';

const ALLOWED = ['http:', 'https:', 'mailto:'];
const ENTITIES = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

const filters = {
  safe_url(input) {
    let url;
    try {
      url = new URL(String(input));
    } catch {
      return '';
    }
    if (!ALLOWED.includes(url.protocol)) return '';
    return safe(url.href.replace(/[&<>"']/g, (c) => ENTITIES[c]));
  },
};

const link = '<a href="{{ url | safe_url }}">Link</a>';

render(link, { url: 'https://example.com/?a=1&b=2' }, { filters }); // => '<a href="https://example.com/?a=1&amp;b=2">Link</a>'
render(link, { url: 'javascript:alert(1)' }, { filters }); // => '<a href="">Link</a>'
```

Filters must be synchronous. Keep the filters object in a constant: `render()`
caches templates per filters object, so a new object on every call parses the
template every time.

## Smaller bundles

The default import has every filter built in, and is the right choice on a
server. If you ship to the browser and use only a few filters, import
`/core` instead and pass the filters you use.

`@bloombug/liquidlite/core` is the same engine with only `escape`,
`escape_once`, `h` and `raw` built in. Import the other filters you use from
`@bloombug/liquidlite/filters` and pass them in `filters`. A bundler leaves
out the rest. This needs the ESM build. Under CommonJS, every entry loads the
same bundle, so `/core` is no smaller.

```js
import { render } from '@bloombug/liquidlite/core';
import { truncate, upcase } from '@bloombug/liquidlite/filters';

const filters = { truncate, upcase };
const title = 'summer sale';

render('{{ title | upcase | truncate: 8 }}', { title }, { filters }); // => 'SUMME...'
```

Each filter is exported under its Liquid name, except `default`, which is
`defaultTo` because `default` is a reserved word in JavaScript. The groups
follow Shopify's docs: `strings` (with `default`), `arrays` (with `size`,
`first` and `last`) and `math`. `all` holds every filter in those three
groups, so `{ filters: all }` gives what the default import has built in.
`escape`, `escape_once`, `h` and `raw` are built into every entry, so no
group holds them. See [Filters](./docs/FILTERS.md) for which group holds each
one.

```js
import { render } from '@bloombug/liquidlite/core';
import { all, defaultTo, strings, where } from '@bloombug/liquidlite/filters';

const shop = { ...strings, where };
const greeting = { default: defaultTo };

render('{{ name | default: "guest" | upcase }}', {}, { filters: shop }); // => 'GUEST'
render('Hi {{ name | default: "guest" }}', {}, { filters: greeting }); // => 'Hi guest'
render('{{ 7 | divided_by: 2 }}', {}, { filters: all }); // => '3'
```

Build the filters object once and pass the same one every time, as with
custom filters. `{ ...strings, where }` written inside the call is a new
object on every call, so every call parses the template again.

Under `/core`, a filter you didn't pass is unknown. Until you pass a built-in
filter, its error says where the built-in filters come from:

```js
import { compile } from '@bloombug/liquidlite/core';

try {
  compile('{{ title | upcase }}');
} catch (error) {
  error.message; // => 'Unknown filter "upcase" (built-in filters come from @bloombug/liquidlite/filters) at line 1, column 12'
}
```

Sizes, minified and brotlied, from `npm run size`:

| Import                                    | Size    |
| ----------------------------------------- | ------- |
| `@bloombug/liquidlite`                    | 16.9 kB |
| `@bloombug/liquidlite/core`               | 12.0 kB |
| `/core` with `upcase`, `truncate`, `join` | 12.7 kB |
| `/core` with `strings`                    | 14.6 kB |

## Limits

Templates can come from people you don't trust. Liquid can't run code, but a
template can still loop or build strings for a long time. Each render has
limits, and going past one throws `LiquidLimitError`:

| Limit        | Default     | What it counts                                                                                |
| ------------ | ----------- | --------------------------------------------------------------------------------------------- |
| `depth`      | 100         | Block nesting when parsing; data nesting when printing or comparing                           |
| `iterations` | 100,000     | Loop passes per render                                                                        |
| `length`     | 10,000,000  | Characters in the template, the output or any one string; array items filters make per render |
| `work`       | 100,000,000 | Outputs, conditions, loop passes and filter calls, plus the text and items they read or make  |

```js
import { render } from '@bloombug/liquidlite';

const options = { limits: { iterations: 1000 } };

render('{% for i in (1..10) %}{{ i }}{% endfor %}', {}, options); // => '12345678910'
render('{% for i in (1..5000) %}{{ i }}{% endfor %}', {}, options); // throws LiquidLimitError
```

Limits you leave out keep their defaults. A render started inside a filter
shares the outer render's work and iterations. Host code (your variables,
filters, getters and `toLiquid()` methods) is trusted: the limits count only
the engine's own work, so they can't stop a slow filter.

## Errors

Every error about a template extends `LiquidError`, and has `line` and
`column`:

- `LiquidSyntaxError`: the template can't be parsed, or uses a tag or filter
  that isn't supported. `compile()` throws it.
- `LiquidRenderError`: rendering failed, as when a filter throws, or a number
  is compared with a string. An error in a filter names the filter and points
  at its name. A custom filter's own error is its `cause`.
- `LiquidLimitError`: a limit was exceeded. `limit` names it and `max` is its
  value.

```js
import { compile, LiquidSyntaxError } from '@bloombug/liquidlite';

try {
  compile('Hi {{ name }');
} catch (error) {
  error instanceof LiquidSyntaxError; // => true
  [error.line, error.column]; // => [1, 4]
}
```

```js
import { render } from '@bloombug/liquidlite';

try {
  render('{{ 1 | divided_by: 0 }}');
} catch (error) {
  error.message; // => 'Filter "divided_by": Divided by 0 at line 1, column 8'
}
```

Mistakes in calling code throw native errors instead. `TypeError` is for a
template that isn't a string, variables or options that aren't an object, an
unknown option, or a limit that is unknown or isn't a number. It's also for a
filter that isn't a function, has a name no template can call, is named
`escape`, `escape_once`, `h` or `raw`, or is a built-in from another copy of
the library, and for `safe()` given anything but a string or `TrustedHTML`.
`RangeError` is for a limit out of range: `depth` is 1 to 1,000, and the
others are positive integers or `Infinity`.

```js
import { render } from '@bloombug/liquidlite';

try {
  render('{{ x }}', {}, { limits: { wrok: 5 } });
} catch (error) {
  error instanceof TypeError; // => true
  error.message; // => 'Unknown limit "wrok"'
}
```

## Supported tags and filters

Tags: `if`, `elsif`, `else`, `unless`, `case`, `when`, `for` (with `else`,
`limit`, `offset`, `offset: continue`, `reversed`, ranges and `forloop`),
`break`, `continue`, `assign`, `capture`, `raw`, `comment`, `{% # %}`
comments and `-` whitespace control.

Filters: `abs`, `append`, `at_least`, `at_most`, `base64_decode`,
`base64_encode`, `base64_url_safe_decode`, `base64_url_safe_encode`,
`capitalize`, `ceil`, `compact`, `concat`, `default`, `divided_by`,
`downcase`, `escape`, `escape_once`, `find`, `find_index`, `first`, `floor`,
`h`, `has`, `join`, `last`, `lstrip`, `map`, `minus`, `modulo`,
`newline_to_br`, `plus`, `prepend`, `raw`, `reject`, `remove`,
`remove_first`, `remove_last`, `replace`, `replace_first`, `replace_last`,
`reverse`, `round`, `rstrip`, `size`, `slice`, `sort`, `sort_natural`,
`split`, `squish`, `strip`, `strip_html`, `strip_newlines`, `sum`, `times`,
`truncate`, `truncatewords`, `uniq`, `upcase`, `url_decode`, `url_encode` and
`where`.

[Filters](./docs/FILTERS.md) lists each filter with its group and import.

`render`, `include`, `{% liquid %}`, `echo`, `cycle`, `tablerow`, the `date`
filter and a few others aren't supported, and throw
`LiquidSyntaxError`. See [Compatibility](./docs/COMPATIBILITY.md).

## Performance

A compiled template renders 3.7–6.1× as fast as liquidjs's `renderSync()` on
four sample pages, on an Apple M5 Pro with Node 24. See
[Performance](./docs/PERFORMANCE.md) for every page, how it compares with
Handlebars and Shopify's gem, and how to rerun the benchmarks.

## Docs

- [Upgrading from 1.x](./docs/MIGRATING-v2.md)
- [Filters](./docs/FILTERS.md): every filter, with its group and import
- [Compatibility](./docs/COMPATIBILITY.md): what matches Shopify's Liquid,
  what doesn't, and behaviours worth knowing
- [Performance](./docs/PERFORMANCE.md): benchmarks against liquidjs,
  Handlebars and Shopify's gem
- [Storefront example](https://github.com/macdonaldr93/bloombug-examples/tree/main/storefront):
  a Shopify-style product page and cart in React, with a Liquid section
  rendered by liquidlite and prices from `@bloombug/money` and
  `@bloombug/react-money`
