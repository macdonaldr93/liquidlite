# Filters

The default import, `@bloombug/liquidlite`, has every filter built in.
`@bloombug/liquidlite/core` has only `escape`, `escape_once`, `h` and `raw`;
import the others from `@bloombug/liquidlite/filters` and pass them in
`filters`, one at a time or as a group. See
[Smaller bundles](../README.md#smaller-bundles).

```js
import { render } from '@bloombug/liquidlite/core';
import { math, strip_html } from '@bloombug/liquidlite/filters';

const filters = { ...math, strip_html };
const user = { bio: '<b>Ann</b>', age: 40 };

render('{{ bio | strip_html }}: {{ age | plus: 1 }}', user, { filters }); // => 'Ann: 41'
```

Each filter is imported under its Liquid name, except `default`, which is
`defaultTo`, because `default` is a reserved word in JavaScript. In a group
it keeps the name `default`. `all` is `strings`, `arrays` and `math`
together.

| Filter                   | Group     | Import                   |
| ------------------------ | --------- | ------------------------ |
| `abs`                    | `math`    | `abs`                    |
| `append`                 | `strings` | `append`                 |
| `at_least`               | `math`    | `at_least`               |
| `at_most`                | `math`    | `at_most`                |
| `base64_decode`          | `strings` | `base64_decode`          |
| `base64_encode`          | `strings` | `base64_encode`          |
| `base64_url_safe_decode` | `strings` | `base64_url_safe_decode` |
| `base64_url_safe_encode` | `strings` | `base64_url_safe_encode` |
| `capitalize`             | `strings` | `capitalize`             |
| `ceil`                   | `math`    | `ceil`                   |
| `compact`                | `arrays`  | `compact`                |
| `concat`                 | `arrays`  | `concat`                 |
| `default`                | `strings` | `defaultTo`              |
| `divided_by`             | `math`    | `divided_by`             |
| `downcase`               | `strings` | `downcase`               |
| `escape`                 | Built in  | Not needed               |
| `escape_once`            | Built in  | Not needed               |
| `find`                   | `arrays`  | `find`                   |
| `find_index`             | `arrays`  | `find_index`             |
| `first`                  | `arrays`  | `first`                  |
| `floor`                  | `math`    | `floor`                  |
| `h`                      | Built in  | Not needed               |
| `has`                    | `arrays`  | `has`                    |
| `join`                   | `arrays`  | `join`                   |
| `last`                   | `arrays`  | `last`                   |
| `lstrip`                 | `strings` | `lstrip`                 |
| `map`                    | `arrays`  | `map`                    |
| `minus`                  | `math`    | `minus`                  |
| `modulo`                 | `math`    | `modulo`                 |
| `newline_to_br`          | `strings` | `newline_to_br`          |
| `plus`                   | `math`    | `plus`                   |
| `prepend`                | `strings` | `prepend`                |
| `raw`                    | Built in  | Not needed               |
| `reject`                 | `arrays`  | `reject`                 |
| `remove`                 | `strings` | `remove`                 |
| `remove_first`           | `strings` | `remove_first`           |
| `remove_last`            | `strings` | `remove_last`            |
| `replace`                | `strings` | `replace`                |
| `replace_first`          | `strings` | `replace_first`          |
| `replace_last`           | `strings` | `replace_last`           |
| `reverse`                | `arrays`  | `reverse`                |
| `round`                  | `math`    | `round`                  |
| `rstrip`                 | `strings` | `rstrip`                 |
| `size`                   | `arrays`  | `size`                   |
| `slice`                  | `strings` | `slice`                  |
| `sort`                   | `arrays`  | `sort`                   |
| `sort_natural`           | `arrays`  | `sort_natural`           |
| `split`                  | `strings` | `split`                  |
| `squish`                 | `strings` | `squish`                 |
| `strip`                  | `strings` | `strip`                  |
| `strip_html`             | `strings` | `strip_html`             |
| `strip_newlines`         | `strings` | `strip_newlines`         |
| `sum`                    | `arrays`  | `sum`                    |
| `times`                  | `math`    | `times`                  |
| `truncate`               | `strings` | `truncate`               |
| `truncatewords`          | `strings` | `truncatewords`          |
| `uniq`                   | `arrays`  | `uniq`                   |
| `upcase`                 | `strings` | `upcase`                 |
| `url_decode`             | `strings` | `url_decode`             |
| `url_encode`             | `strings` | `url_encode`             |
| `where`                  | `arrays`  | `where`                  |

`size`, `first` and `last` work on strings too, but are in `arrays`, as in
Shopify's docs.

## Renamed and wrapped filters

A filter from `@bloombug/liquidlite/filters` works as a built-in under any
name: it gets Liquid values, its arguments are counted, and a `safe()` input
stays safe. A function of your own that calls it is a custom filter, so its
result is escaped.

```js
import { compile, render, safe } from '@bloombug/liquidlite/core';
import { upcase } from '@bloombug/liquidlite/filters';

const filters = { shout: upcase };

render('{{ x | shout }}', { x: safe('<b>hi</b>') }, { filters }); // => '<B>HI</B>'
compile('{{ x | shout: 1 }}', { filters })({ x: 'hi' }); // throws LiquidRenderError
```
