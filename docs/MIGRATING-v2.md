# Upgrading from 1.4.1 to 2.0

2.0 is a rewrite. 1.4.1 replaced outputs and `if` tags line by line, and
anything else it didn't understand was left in the page. 2.0 parses the whole
template as Shopify's Liquid does, so templates that worked in 1.4.1 mostly
print the same, but a few things change:

- `compile()` returns a function. `render()` takes the variables.
- Output is HTML-escaped.
- Conditions follow Liquid's rules: only `nil` and `false` are false, and
  strings are never read as numbers.
- A template that isn't valid throws instead of printing as text.
- Templates read only own properties of plain objects.
- Default limits stop templates that nest, loop or grow too far.

> **Some changes are silent.** Escaping is on, so HTML in your variables now
> prints as text. `0`, `''` and `'false'` are true in a condition. And a
> class instance's fields, or an array's `length`, print nothing. Check every
> variable that holds HTML, every `{% if %}` on a value that can be `0` or
> empty, and every class instance you pass; see
> [Escaping](#output-is-escaped),
> [Conditions](#conditions-follow-liquids-rules) and
> [Values](#values-print-as-liquid-prints-them).

## Quick reference

| 1.4.1                                     | 2.0                                                                  |
| ----------------------------------------- | -------------------------------------------------------------------- |
| `compile(template, variables)` (a string) | `render(template, variables)` or `compile(template)(variables)`      |
| `compile<Context>(template, variables)`   | `render<V>(template, variables)` or `compile<V>(template)`           |
| `Variables`, `VariableValue` types        | Removed; `Template<V>`, `Options`, `Filter`, `Limits` and `SafeHtml` |
| Output printed as it is                   | Output HTML-escaped; `safe(html)` or `{ escape: false }` to opt out  |
| Output trimmed                            | Output printed exactly, whitespace included                          |
| `{{ 0 }}`, `{{ false }}` print nothing    | They print `0` and `false`                                           |
| `0`, `''`, `'false'` false in `if`        | True; only `nil` and `false` are false                               |
| `'15' == 15`, `'true' == true` true       | False; `'15' > 10` throws `LiquidRenderError`                        |
| `'' == nil` true                          | False; use `== blank` or `== empty`                                  |
| `[]`, `{}`, `false` `== nil` true         | False; use `== empty` or `== blank`                                  |
| `empty` the same as `nil`                 | `nil == empty` is false                                              |
| `0 < 1` false                             | True                                                                 |
| `{% elseif %}` ignored                    | Throws `LiquidSyntaxError`; write `{% elsif %}`                      |
| Unknown or unclosed tags left in the page | Throws `LiquidSyntaxError`                                           |
| An object prints `[object Object]`        | It prints as Liquid does, e.g. `{"a"=>1}`; arrays print joined       |
| A function prints its source              | It's called, and its result prints                                   |
| `{{ items.length }}`, class fields        | Print `''`; use `items.size`, plain objects or `toLiquid()`          |
| Floats print as JavaScript prints them    | As Ruby does: `1e16` prints `1.0e+16`                                |
| No limits                                 | Default limits throw `LiquidLimitError`; raise them with `limits`    |
| Node 12+, `dist/liquidlite.js`            | Node 22.12+; import the package by name, ESM or CommonJS             |

2.0 also adds `@bloombug/liquidlite/core`, a smaller import with only the
escaping filters built in, and `@bloombug/liquidlite/filters` for the rest;
see [Smaller bundles](../README.md#smaller-bundles). The default import has
every filter built in, so you don't need either to upgrade.

## `compile()` and `render()`

In 1.4.1, `compile(template, variables)` returned the page. In 2.0,
`render(template, variables)` does that, and `compile(template)` returns a
function you call with the variables.

```js
import { compile, render } from '@bloombug/liquidlite';

// 1.4.1: compile('<p>Hi, {{ name }}.</p>', { name: 'Ryan' })
render('<p>Hi, {{ name }}.</p>', { name: 'Ryan' }); // => '<p>Hi, Ryan.</p>'

const greet = compile('<p>Hi, {{ name }}.</p>');
greet({ name: 'Ryan' }); // => '<p>Hi, Ryan.</p>'
```

`compile()`'s second argument is now options. Variables passed there throw
`TypeError`, so a missed call is easy to find:

```js
import { compile } from '@bloombug/liquidlite';

compile('{{ name }}', { name: 'Ryan' }); // throws TypeError
```

`render()` caches compiled templates, so calling it in a loop is fine. Use
`compile()` to parse once up front, or to get syntax errors before you have
data.

## Types

`Variables` and `VariableValue` are gone. The type argument moved from the
variables to the template:

```ts
import { compile, render, type Template } from '@bloombug/liquidlite';

interface Person {
  name: string;
}

// 1.4.1: compile<Person>(template, { name: 'Ryan' })
render<Person>('Hi {{ name }}', { name: 'Ryan' }); // => 'Hi Ryan'

const greet: Template<Person> = compile<Person>('Hi {{ name }}');
greet({ name: 'Ryan' }); // => 'Hi Ryan'
```

New types are `Template`, `Options`, `Filter`, `Limits` and `SafeHtml`.

## Output is escaped

1.4.1 printed variables as they were. 2.0 escapes `& < > " '` in every
output. Mark HTML you trust with `safe()`, or turn escaping off for text that
isn't HTML.

```js
import { render, safe } from '@bloombug/liquidlite';

// 1.4.1: compile('{{ bio }}', { bio: '<b>Hi</b>' }) printed '<b>Hi</b>'
render('{{ bio }}', { bio: '<b>Hi</b>' }); // => '&lt;b&gt;Hi&lt;/b&gt;'
render('{{ bio }}', { bio: safe('<b>Hi</b>') }); // => '<b>Hi</b>'
render('{{ bio }}', { bio: '<b>Hi</b>' }, { escape: false }); // => '<b>Hi</b>'
```

Only turn escaping off if every variable is trusted, or the result never goes
into HTML.

## Whitespace is kept

1.4.1 trimmed the whole output. 2.0 prints the template's whitespace as it
is. Use `-` in a tag or output to trim next to it, or trim the result.

```js
import { render } from '@bloombug/liquidlite';

// 1.4.1: compile('  {{ x }}\n', { x: 1 }) returned '1'
render('  {{ x }}\n', { x: 1 }); // => '  1\n'
render('  {{- x -}}\n', { x: 1 }); // => '1'
```

## Values print as Liquid prints them

1.4.1 printed nothing for `0` and `false`, and called `toString()` on
everything else. 2.0 prints values as Shopify's Liquid does.

```js
import { render } from '@bloombug/liquidlite';

const options = { escape: false };

// 1.4.1: '|' and '[object Object]|1,2'
render('{{ zero }}|{{ no }}', { zero: 0, no: false }, options); // => '0|false'
render('{{ hash }}|{{ list }}', { hash: { a: 1 }, list: [1, 2] }, options); // => '{"a"=>1}|12'
```

Floats print as Ruby prints them, so very large and very small ones use
Ruby's exponent form.

```js
import { render } from '@bloombug/liquidlite';

// 1.4.1: '10000000000000000|0.00001'
render('{{ big }}|{{ small }}', { big: 1e16, small: 1e-5 }); // => '1.0e+16|1.0e-05'
```

A function in the variables is called, with its object as `this`, and its
result prints. A class instance prints its `toLiquid()`, or else its
`toJSON()`.

```js
import { render } from '@bloombug/liquidlite';

const user = {
  first: 'Ann',
  last: 'Lee',
  full() {
    return `${this.first} ${this.last}`;
  },
};

render('{{ user.full }}', { user }); // => 'Ann Lee'
```

Templates read only own properties of plain objects, and the keys of a
`Map`. A class instance's fields and getters can't be read, unless it has
`toLiquid()` or `toJSON()`. `{{ items.length }}` prints nothing, so use
`{{ items.size }}`.

```js
import { render } from '@bloombug/liquidlite';

class User {
  first = 'Ann';
}

const variables = { user: new User(), items: [1, 2] };

// 1.4.1: 'Ann|2'
render('{{ user.first }}|{{ items.length }}', variables); // => '|'
render('{{ items.size }}', variables); // => '2'
```

## Conditions follow Liquid's rules

In 1.4.1, a condition was false for `0`, `''`, `'false'` and other falsy
JavaScript values, and strings that looked like numbers or booleans were
read as them. In 2.0, only `nil` and `false` are false, and values compare
by type.

```js
import { render } from '@bloombug/liquidlite';

const check = '{% if x %}yes{% else %}no{% endif %}';

// 1.4.1: 'no' for each
render(check, { x: 0 }); // => 'yes'
render(check, { x: '' }); // => 'yes'
render(check, { x: 'false' }); // => 'yes'
render(check, { x: null }); // => 'no'
```

Check for an empty value with `blank` or `empty`, or compare with what you
expect:

```js
import { render } from '@bloombug/liquidlite';

// 1.4.1: {% if x %}
render('{% if x != blank %}yes{% else %}no{% endif %}', { x: '' }); // => 'no'
render('{% if x > 0 %}yes{% else %}no{% endif %}', { x: 0 }); // => 'no'
```

`'' == nil`, `[] == nil`, `false == nil` and `nil == empty` were true in
1.4.1 and are false now; use `x == blank` or `x == empty` instead.

Strings are no longer read as numbers or booleans. Pass numbers as numbers.
Comparing a string with a number using `<`, `>`, `<=` or `>=` throws
`LiquidRenderError`.

```js
import { render } from '@bloombug/liquidlite';

const check = '{% if x == 15 %}yes{% else %}no{% endif %}';

// 1.4.1: 'yes'
render(check, { x: '15' }); // => 'no'
render(check, { x: 15 }); // => 'yes'
render('{% if x > 10 %}big{% endif %}', { x: '15' }); // throws LiquidRenderError
```

1.4.1 also treated a `0` on either side of `<`, `>`, `<=` or `>=` as false,
so `0 < 1` was false. It's true now.

## Invalid templates throw

1.4.1 left tags it didn't know, and unclosed outputs, in the page, and
ignored `{% elseif %}`. 2.0 throws `LiquidSyntaxError`, with the `line` and
`column` of the problem.

```js
import { render } from '@bloombug/liquidlite';

render('{% if a %}A{% elseif b %}B{% endif %}', { b: true }); // throws LiquidSyntaxError
render('{% if a %}A{% elsif b %}B{% endif %}', { b: true }); // => 'B'
render('Hi {{ name', { name: 'Ann' }); // throws LiquidSyntaxError
```

Variables must be an object. `null` and leaving them out both mean none.

```js
import { render } from '@bloombug/liquidlite';

render('{{ x }}', 'Ann'); // throws TypeError
render('Hi'); // => 'Hi'
```

## Limits

1.4.1 had no limits. 2.0 stops a template that nests more than 100 levels,
runs more than 100,000 loop passes, makes a string or template longer than
10,000,000 characters, or does too much work, with `LiquidLimitError`. Raise
a limit with the `limits` option; see [Limits](../README.md#limits).

```js
import { render } from '@bloombug/liquidlite';

const deep = '{% if true %}'.repeat(101) + '{% endif %}'.repeat(101);

render(deep); // throws LiquidLimitError
render(deep, {}, { limits: { depth: 200 } }); // => ''
```

## Package and runtime

2.0 needs Node 22.12 or later, or a browser with ES2022. The package ships
ESM and CommonJS through its `exports` map, so import it by name.
`dist/liquidlite.js` and `dist/liquidlite.mjs` are gone, and deep imports
into `dist/` don't resolve.

```js
// 1.4.1: require('@bloombug/liquidlite/dist/liquidlite.js')
const { render } = require('@bloombug/liquidlite');

render('Hi {{ name }}', { name: 'Ann' }); // => 'Hi Ann'
```

The CommonJS exports are read-only getters, as ESM exports are, so
`jest.spyOn()` and sinon can't replace them. Mock the module instead.

## What's new

Beyond the breaking changes, 2.0 adds `unless`, `elsif`, `else`, `case`,
`for`, `assign`, `capture`, `raw`, comments, `and`, `or`, `contains`, ranges,
whitespace control, 61 filters, custom filters, `safe()`, limits and typed
errors. See the [README](../README.md) and
[Compatibility](./COMPATIBILITY.md).
