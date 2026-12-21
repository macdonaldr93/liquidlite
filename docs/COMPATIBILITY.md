# Compatibility

liquidlite aims to print what Shopify's liquid gem 5.14.1 prints, in strict
mode with strict filters, for every tag and filter it supports. This page
lists what it supports, where it differs from the gem and why, and behaviours
that are easy to get wrong.

## How it's checked

- **Golden files.** 1,147 cases in `test/shopify/cases` were rendered once
  by the gem, and the tests check that liquidlite prints the same output or
  throws the matching error. CI renders them with the gem again to check the
  recordings are current.
- **Fuzzing.** `npm run shopify:fuzz` renders random templates with both
  engines and fails on any difference that isn't a deviation listed below.
- **Escaping.** The gem doesn't escape output. With escaping on, liquidlite
  is checked against the gem's output for the same template with `| escape`
  at the end of each output.

## Tags

Supported: `if`, `elsif`, `else`, `unless`, `case`, `when`, `for` (with
`else`, `limit`, `offset`, `offset: continue`, `reversed`, ranges and
`forloop`), `break`, `continue`, `assign`, `capture`, `raw`, `comment`,
`{% # %}` comments and `-` whitespace control.

Not supported in 2.0: `render`, `include`, `layout`, `section`,
`{% liquid %}`, `echo`, `cycle`, `tablerow`, `increment`, `decrement`,
`ifchanged` and `doc`. Each throws `LiquidSyntaxError` when the template is
compiled, so adding one in a 2.x release won't change what a working
template prints.

```js
import { compile } from '@bloombug/liquidlite';

compile('{% render "card" %}'); // throws LiquidSyntaxError
compile('{% echo title %}'); // throws LiquidSyntaxError
```

## Filters

Every standard filter is supported except `date`, which throws
`LiquidSyntaxError` like any unknown filter. The README has the
[full list](../README.md#supported-tags-and-filters).

```js
import { compile } from '@bloombug/liquidlite';

compile('{{ created_at | date: "%Y" }}'); // throws LiquidSyntaxError
```

Strings sort by their UTF-8 bytes, as Ruby sorts them, so uppercase letters
come before lowercase, and accented letters after both.

```js
import { render } from '@bloombug/liquidlite';

render('{{ words | sort | join: "," }}', { words: ['b', 'é', 'a', 'B'] }); // => 'B,a,b,é'
```

## Deviations

Each deviation is recorded in `test/shopify/cases` under the name in
brackets, and tested to print what's described here.

- **Only safe integers are integers** (`safe-integers`). A whole number is
  an integer, so `3.0` from your data prints as `3`. A number past 2^53 has
  already lost precision, so it's treated as a float. Pass a `BigInt` to
  keep every digit.
- **Unknown filters and tags fail at compile time**
  (`compile-time-errors`). An unknown filter or an unsupported tag is a
  `LiquidSyntaxError` when the template is compiled, even in a branch that
  never renders. The gem raises when it reaches it.
- **Loose markup is an error** (`strict-markup`). The gem's strict mode
  still reads some `case`, `when`, `assign` and `capture` markup loosely,
  ignoring what follows the first value. liquidlite throws
  `LiquidSyntaxError` instead.
- **`break` ends the `case`** (`break-ends-case`). `break` or `continue`
  inside a `when` stops the `case`. The gem goes on to later `when`s that
  match.
- **Huge indexes are nil** (`huge-indexes`). An index past a machine
  integer, such as `a[12345678901234567890]`, is `nil`. The gem raises.
- **Bytes that aren't UTF-8 decode to U+FFFD** (`invalid-utf8`).
  `base64_decode` and `base64_url_safe_decode` turn bytes that aren't UTF-8
  into U+FFFD, because a JavaScript string holds text, not bytes.
- **`uniq` compares numbers by value** (`uniq-by-value`). `uniq` compares
  items as `==` does, so `1` and `1.0` are one item. The gem keeps both.
- **Tiny decimals round correctly** (`subnormal-rounding`). A decimal
  smaller than about 2.2e-308 becomes the nearest float. The gem can round
  some of them to the float next to it.
- **Sorting is stable** (`stable-sort`). `sort` and `sort_natural` keep
  items that tie in the order they came in. The gem's sort doesn't promise
  a stable order, and on some platforms its ties come out in another order.

```js
import { compile, render } from '@bloombug/liquidlite';

render('{{ n }}|{{ big }}', { n: 3.0, big: 9007199254740993n }); // => '3|9007199254740993'
compile('{% if false %}{{ x | nosuch }}{% endif %}'); // throws LiquidSyntaxError
compile('{% case x == 1 %}{% when 1 %}a{% endcase %}'); // throws LiquidSyntaxError
render('{{ a[12345678901234567890] }}', { a: [1] }); // => ''
render('{{ "/w==" | base64_decode | url_encode }}'); // => '%EF%BF%BD'
```

## Behaviours worth knowing

### Where escaped output is safe

Escaping turns `& < > " '` into entities. That makes output safe in HTML
text and in attribute values in quotes. It doesn't make it safe:

- in a URL attribute such as `href` or `src`, where `javascript:` still runs.
  Check the scheme with a filter like the README's
  [`safe_url`](../README.md#custom-filters);
- in an attribute without quotes, where a space starts a new attribute;
- in `<script>`, `<style>` or an event handler attribute such as `onclick`,
  where the browser decodes the entities before running the code.

For HTML from users, sanitize it before you mark it safe. With
[DOMPurify](https://github.com/cure53/DOMPurify):

```js no-run
import DOMPurify from 'dompurify';
import { render, safe } from '@bloombug/liquidlite';

const bio = safe(DOMPurify.sanitize(user.bioHtml));
element.innerHTML = render('<div class="bio">{{ bio }}</div>', { bio });
```

On a page that enforces Trusted Types, `safe()` also takes a `TrustedHTML`,
and the page needs one to assign the output to `innerHTML`:

```js no-run
import DOMPurify from 'dompurify';
import { render, safe } from '@bloombug/liquidlite';

const policy = trustedTypes.createPolicy('liquid', {
  createHTML: (html) => DOMPurify.sanitize(html),
});

const bio = safe(
  DOMPurify.sanitize(user.bioHtml, { RETURN_TRUSTED_TYPE: true })
);
element.innerHTML = policy.createHTML(
  render('<div class="bio">{{ bio }}</div>', { bio })
);
```

The policy sanitizes the whole output again, which also covers HTML the
template writes itself. With templates you trust, its only job is to let
`innerHTML` accept the result.

### After `escape`, the rest of the output is yours

An output whose last `escape`, `escape_once`, `h` or `raw` has no custom or
decoding filter (`url_decode`, `base64_decode`, `base64_url_safe_decode`)
after it prints exactly what its filters return. The author has taken charge
of escaping, so later filter arguments print raw. This is deliberate, and
it's a trap: `escape | append: y` leaves `y` unescaped.

```js
import { render } from '@bloombug/liquidlite';

const variables = { x: 'a', y: '<b>' };

render('{{ x | escape | append: y }}', variables); // => 'a<b>'
render('{{ x | append: y }}', variables); // => 'a&lt;b&gt;'
render('{{ x | append: y | escape }}', variables); // => 'a&lt;b&gt;'
```

Put `escape` last, or leave it out and let the engine escape.

The same rule makes filters that write HTML work. `newline_to_br` on its own
is escaped like any output, `<br />` included. Put `escape` before it, and
only the input is escaped:

```js
import { render } from '@bloombug/liquidlite';

const note = 'a < b\nc';

render('{{ note | newline_to_br }}', { note }); // => 'a &lt; b&lt;br /&gt;\nc'
render('{{ note | escape | newline_to_br }}', { note }); // => 'a &lt; b<br />\nc'
```

### `raw` and `h`

`raw` is an engine addition: it prints its input unescaped. The gem has no
`raw` filter. `h` is the gem's alias for `escape`, and here it also counts as
an escaping filter, as above. Neither can be replaced by a custom filter.

```js
import { render } from '@bloombug/liquidlite';

render('{{ x | raw }}|{{ x | h }}', { x: '<b>' }); // => '<b>|&lt;b&gt;'
```

### Safe input escapes string arguments

`capture` stores its body as safe HTML, because it was escaped as it
printed. When a built-in filter gets safe input, its string arguments are
escaped first, so both sides are the same kind of text. `split: "&"` splits
on `&amp;`, and `replace: "&", "and"` replaces `&amp;`:

```js
import { render } from '@bloombug/liquidlite';

const template =
  '{% capture c %}{{ s }}{% endcapture %}{{ c | split: "&" | join: "+" }}|{{ c | replace: "&", "and" }}';

render(template, { s: 'a&b' }); // => 'a+b|aandb'
```

### `size` and `truncate` see escaped text

A filter given safe input works on its HTML, entities included. `size`
counts each entity's characters, and `truncate` can cut one in half.

```js
import { render } from '@bloombug/liquidlite';

const template =
  '{% capture c %}{{ s }}{% endcapture %}{{ c | size }}|{{ c | truncate: 5 }}';

render(template, { s: '<a>' }); // => '9|&l...'
```

Work on the plain value before it's captured, or turn escaping off for the
render.

### A custom filter escapes captured HTML again

A custom filter gets safe values as their HTML, and its result is escaped
unless it returns `safe()`. The engine can't know what the filter did with
the HTML. So an identity filter on a captured value escapes it a second
time. Add `raw` after the filter if you trust its result, or return `safe()`
from it.

```js
import { render } from '@bloombug/liquidlite';

const filters = { same: (input) => input };
const template =
  '{% capture c %}<b>{{ x }}</b>{% endcapture %}{{ c | same }}|{{ c | same | raw }}';

render(template, { x: '&' }, { filters }); // => '&lt;b&gt;&amp;amp;&lt;/b&gt;|<b>&amp;</b>'
```

### Filters must be synchronous

A filter that returns a promise throws `LiquidRenderError`. Load data before
rendering, and pass it in as variables.

```js
import { render } from '@bloombug/liquidlite';

const filters = { price: async (id) => 10 };

render('{{ id | price }}', { id: 1 }, { filters }); // throws LiquidRenderError
```

### `render()` reads a filters object once

`render()` reads a filters object the first time it sees it, and caches
templates for that object. Later changes to the object are ignored.
`compile()` reads it again on every call, and the template keeps what it
read.

```js
import { compile, render } from '@bloombug/liquidlite';

const filters = { shout: (s) => s.toUpperCase() };
render('{{ "hi" | shout }}', {}, { filters }); // => 'HI'

filters.shout = (s) => `${s}!`;
render('{{ "hi" | shout }}', {}, { filters }); // => 'HI'
compile('{{ "hi" | shout }}', { filters })(); // => 'hi!'
```

Because the cache belongs to the object, an inline filters object, such as
`render(template, data, { filters: { shout } })`, is new on every call, so
every call parses the template again. Keep the object in a constant.

### `forloop` is a plain hash

Inside a `for`, `forloop` is a hash with `first`, `index`, `index0`, `last`,
`length`, `name`, `parentloop`, `rindex` and `rindex0`. You can assign it,
and filters see it as a hash.

```js
import { render } from '@bloombug/liquidlite';

const count =
  '{% for x in (1..2) %}{{ forloop.index }}/{{ forloop.length }} {% endfor %}';
const keys = '{% for x in (1..1) %}{{ forloop | size }}{% endfor %}';

render(count); // => '1/2 2/2 '
render(keys); // => '9'
```

### An error's `cause` may hold data

When a filter, getter, `toLiquid()` or `toJSON()` throws, the
`LiquidRenderError` keeps that error as its `cause`. It's your code's error,
so it can hold values from your variables. Log it where you'd log those
values, and don't show it to the template's author.

```js
import { render } from '@bloombug/liquidlite';

const filters = {
  charge() {
    throw new Error('card 4242 declined');
  },
};

try {
  render('{{ order | charge }}', { order: 1 }, { filters });
} catch (error) {
  error.name; // => 'LiquidRenderError'
  error.cause.message; // => 'card 4242 declined'
}
```

An error thrown by a render started inside a filter is wrapped the same way,
with the inner error as `cause`. A `LiquidLimitError` isn't wrapped: it
passes through as it is, so `limit` and `max` name the limit that stopped it.

```js
import { render } from '@bloombug/liquidlite';

const limits = { iterations: 5 };
const filters = {
  inner: () => render('{% for i in (1..10) %}{% endfor %}', {}, { limits }),
};

try {
  render('{{ x | inner }}', {}, { filters });
} catch (error) {
  error.name; // => 'LiquidLimitError'
  [error.limit, error.max]; // => ['iterations', 5]
}
```

A template's error messages are short. They say what failed, quote the tag,
filter or token at fault when there is one, cut to a short length, and end
with its line and column. An error in a filter starts with the name the
template calls it by, and points at that name. A limit a built-in filter
reaches is the exception: its `LiquidLimitError` points at the output or tag.

```js
import { render } from '@bloombug/liquidlite';

try {
  render('{{ "x" | slice: "a" }}');
} catch (error) {
  error.message; // => 'Filter "slice": Invalid integer at line 1, column 10'
}
```

### Load one copy of the library

`import` and `require()` load the same copy of the library, and every entry
shares it. A tool that sends `require()` to the CommonJS build while `import`
gets ESM loads two copies, and so do two installed versions. Copies don't
share their state: a `safe()` value from one is escaped by the other, and
`instanceof LiquidError` is false for the other's errors. A built-in filter
from one copy passed to the other throws `TypeError`, since that copy can't
apply its limits or escaping. A render started in a filter with the other
copy gets limits of its own, not what the outer render has left. Load the
library the same way everywhere.
