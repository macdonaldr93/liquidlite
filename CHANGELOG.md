# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project
follows [Semantic Versioning](https://semver.org/).

## [2.0.3] - 2026-12-20

### Changed

- Links point at the `rymacs` GitHub account, which `macdonaldr93` was
  renamed to.

## [2.0.2] - 2026-12-20

### Changed

- The README links a storefront example that renders a Liquid section with
  liquidlite alongside `@bloombug/money` and `@bloombug/react-money`.

## [2.0.1] - 2026-12-20

### Changed

- The npm keywords include more of the terms people search for, such as
  `liquid-template`, `shopify-liquid` and `template engine`.

## [2.0.0] - 2026-12-20

v2 rewrites the library as a Liquid engine whose output matches Shopify's,
checked against golden files rendered by Shopify's own Liquid. See
[Upgrading from 1.4.1 to 2.0](docs/MIGRATING-v2.md) for before-and-after
examples of every change below. 1.x is no longer supported once 2.0.0 is
published.

### Breaking

- `compile(template, variables)` returned a string; it now takes
  `(template, options)` and returns a function that renders the template. Use
  `render(template, variables)` for the 1.x behaviour. Variables passed to
  `compile()` throw `TypeError` only when a key isn't an option name, so
  `compile(template, {})` returns the function without an error.
- Output is HTML-escaped by default. Pass `{ escape: false }` for the 1.x
  behaviour, or wrap trusted HTML in `safe()`.
- Whitespace is printed as it is; the output is no longer trimmed.
- `0`, `false` and `NaN` print. Objects and arrays print as Liquid prints them,
  floats as Ruby prints them, and a date as its UTC ISO string. A function in
  the variables is called.
- Templates read only own properties of plain objects and `Map` keys, so a class
  instance's fields, an array's `length` and a `Set`'s `size` print nothing.
  Give a class `toLiquid()` to choose what templates read from it.
- Conditions follow Liquid: only `nil` and `false` are false, so `0`, `''` and
  `'false'` are true. Strings are no longer read as numbers, `''`, `[]`, `{}`
  and `false` no longer equal `nil`, and `nil` no longer equals `empty`.
- `true` and single-quoted strings in a condition are literals, not variable
  names, and `0` on either side of `<`, `>`, `<=` or `>=` compares as a number,
  so `0 < 1` is true.
- A literal output such as `{{ 0 }}` or `{{ "lit" }}` prints the literal instead
  of looking up a key, and a tag written without spaces, such as `{%if x%}`,
  runs instead of printing as text.
- A template that isn't valid, including `{% elseif %}`, throws
  `LiquidSyntaxError` instead of printing as text. So does a variable name that
  isn't a Liquid name, such as `items.0`, `prénom`, `first name` or `1st`; write
  `items[0]` for an index.
- Variables must be an object, `null` or left out; anything else throws
  `TypeError`.
- Default limits throw `LiquidLimitError` for a template that nests more than
  100 levels, runs more than 100,000 loop passes, grows past 10,000,000
  characters or does too much work.
- Requires Node 22.13 or later, up from 12.
- The package uses `exports`, with `dist/index.js` for ESM and `dist/index.cjs`
  for CommonJS, so only `@bloombug/liquidlite`, `@bloombug/liquidlite/core`,
  `@bloombug/liquidlite/filters` and `@bloombug/liquidlite/package.json` can be
  imported.
- The CommonJS exports are read-only getters, as ESM exports are, so
  `jest.spyOn()` and sinon can't replace them.

### Added

- `render(template, variables, options)` renders in one call and keeps the 256
  most recently used templates compiled, so rendering the same source again
  doesn't parse it again.
- Tags: `if`, `elsif`, `else`, `unless`, `case` and `when`, `for` with `else`,
  `limit`, `offset`, `offset: continue`, `reversed`, ranges, `forloop`, `break`
  and `continue`, `assign`, `capture`, `comment`, `raw` and inline `#` comments.
  Tags that aren't supported, such as `render` and `include`, throw a
  `LiquidSyntaxError`.
- Operators: `and`, `or`, `contains`, and comparisons against `blank`. `nil` and
  `empty` now compare as Liquid compares them.
- Whitespace control with `{{-`, `-}}`, `{%-` and `-%}`.
- Filters: every standard Shopify filter except `date`, plus `raw`. `sort` and
  `sort_natural` are stable.
- Custom filters through the `filters` option. A custom filter replaces a
  built-in of the same name, except the escaping filters.
- Numbers follow Ruby: integers stay exact past `Number.MAX_SAFE_INTEGER`,
  integer division rounds down, and floats print as Ruby prints them. `size` on
  a range longer than 2^53 gives its exact length.
- Class instances, the variables included, are read through their
  `toLiquid()`, or else their `toJSON()`. Variables can hold a `BigInt`, which
  keeps every digit.
- `safe()`, given a string or a browser `TrustedHTML`, marks HTML that prints
  without escaping. New types: `SafeHtml`, `Template`, `Options`, `Filter` and
  `Limits`. `Filter` rejects async filters and filters whose return type is
  `unknown`.
- `LiquidSyntaxError`, `LiquidRenderError` and `LiquidLimitError`, all extending
  `LiquidError`, with the line and column of the tag, output or filter at fault.
  An error in a filter names it, as in `Filter "divided_by": Divided by 0`.
- Resource limits through the `limits` option: `depth`, `iterations`, `length`
  and `work`, each with a default. A render started inside a filter shares the
  outer render's work and iterations, and a `LiquidLimitError` from it names in
  `max` the limit that stopped it. A `length` of `Infinity` allows the longest
  string the engine can hold.
- `compile<V>()` and `render<V>()` check variables against `V`, and the
  variables can be left out only when every key of `V` is optional.
- ESM and CommonJS builds with their own type declarations, and no runtime
  dependencies.
- `@bloombug/liquidlite/core`, the same API with only `escape`, `escape_once`,
  `h` and `raw` built in: 12.0 kB minified and brotlied, against 16.9 kB for the
  default import.
- `@bloombug/liquidlite/filters`, with every other filter under its Liquid name
  (`default` as `defaultTo`), and the groups `strings`, `arrays`, `math` and
  `all`. A filter from it passed in `filters` works as a built-in, under any
  name.
- Under `/core`, the error for an unknown filter says the built-in filters come
  from `@bloombug/liquidlite/filters`, unless a built-in filter was passed in.

### Removed

- `dist/liquidlite.js`, `dist/liquidlite.mjs` and their source maps. Import
  `@bloombug/liquidlite` instead of a file in `dist`.
- The `Variables` and `VariableValue` types. Pass the variables' type to
  `render<V>()` or `compile<V>()` instead.

### Security

- Output is escaped unless it comes from `safe()` or a `raw` filter, so
  variables can't inject HTML by default.
- Templates can't run code or read inherited properties such as `constructor` or
  `__proto__`: names are looked up as own properties only.
- The default limits stop templates that nest too deeply, loop too long, build
  huge strings or arrays, or do too much work, with a `LiquidLimitError`. The
  work limit is checked within an expression, after each operand, key and filter
  argument. Turning a range into an array costs work for each of its items, and
  rounding very large numbers costs as multiplying them does. See
  [SECURITY.md](SECURITY.md) for what is and isn't covered.

## [1.4.1] - 2023-07-10

### Fixed

- The published build includes the `nil` and `empty` support from 1.4.0, which
  its build left out.

## [1.4.0] - 2023-07-10

### Added

- `nil` and `empty` in conditions. `nil` matches `null`, `undefined`, `''` and
  `false`.

## [1.3.1] - 2023-07-07

### Removed

- Leftover code for `{% else %}`, which was never supported.

## [1.3.0] - 2023-07-07

### Added

- `{% if %}` with a single value and no comparison, true when the value is
  truthy.

## [1.2.4] - 2023-07-07

### Fixed

- `{% if %}` blocks written on one line render.

## [1.2.3] - 2023-07-06

No changes to the package.

## [1.2.2] - 2023-07-06

### Added

- Keywords and the supported Node version in package.json.

## [1.2.1] - 2023-07-06

### Fixed

- The published build includes the changes from 1.2.0, which its build left out.

## [1.2.0] - 2023-07-06

### Changed

- `compile()` is faster.
- A variable path that isn't in the variables renders nothing instead of
  throwing.

## [1.1.0] - 2023-07-06

First release as `@bloombug/liquidlite`.

### Added

- `compile(template, variables)`, with `{{ }}` output, object paths and
  `{% if %}` with `==`, `>`, `<`, `>=` and `<=`.
- A type argument on `compile()` for the variables.

[2.0.3]: https://github.com/rymacs/liquidlite/compare/v2.0.2...v2.0.3
[2.0.2]: https://github.com/rymacs/liquidlite/compare/v2.0.1...v2.0.2
[2.0.1]: https://github.com/rymacs/liquidlite/compare/v2.0.0...v2.0.1
[2.0.0]: https://github.com/rymacs/liquidlite/compare/v1.4.1...v2.0.0
[1.4.1]: https://github.com/rymacs/liquidlite/compare/v1.4.0...v1.4.1
[1.4.0]: https://github.com/rymacs/liquidlite/compare/v1.3.1...v1.4.0
[1.3.1]: https://github.com/rymacs/liquidlite/compare/v1.3.0...v1.3.1
[1.3.0]: https://github.com/rymacs/liquidlite/compare/v1.2.4...v1.3.0
[1.2.4]: https://github.com/rymacs/liquidlite/compare/v1.2.3...v1.2.4
[1.2.3]: https://github.com/rymacs/liquidlite/compare/v1.2.2...v1.2.3
[1.2.2]: https://github.com/rymacs/liquidlite/compare/v1.2.1...v1.2.2
[1.2.1]: https://github.com/rymacs/liquidlite/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/rymacs/liquidlite/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/rymacs/liquidlite/releases/tag/v1.1.0
