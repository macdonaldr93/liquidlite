# Benchmarks

Speed benchmarks for `@bloombug/liquidlite`, next to liquidjs, Handlebars and
Shopify's own Ruby gem. They don't run in CI.

## Running

You need Node 22.19 or later (24.11 or later on Node 24), which runs the
TypeScript files directly.

```shell
npm ci
npm run bench       # builds, then runs vitest bench
npm run bench:ruby  # Shopify's Ruby gem, if Ruby is set up
```

`npm run bench` builds first and loads the library from `dist/index.js`, so it
measures the code that ships, not `src/`. liquidjs and Handlebars come from
`node_modules`. A full run takes about two and a half minutes and ends with a
summary of every row and its ratio to liquidjs.

To run some groups only, pass a name filter:

```shell
npx vitest bench --run --config vitest.bench.config.ts -t "card|listing"
```

### Ruby

`npm run bench:ruby` times the same fixtures with Shopify's liquid gem 5.14.1.
It needs Ruby 3.3 and a one-time setup in `bench/ruby`:

```shell
cd bench/ruby
bundle config set --local path vendor/bundle
bundle config set --local with c   # leave this out to skip liquid-c
bundle install
```

## What's measured

Each fixture in `fixtures/` is a Liquid template, its data as JSON, the same
page written for Handlebars, and the output Shopify's gem printed for it.

| Fixture  | What it is                                                                                 |
| -------- | ------------------------------------------------------------------------------------------ |
| card     | A 46-line product card: outputs, filters, `if`, `elsif`, `unless` and a short loop         |
| listing  | A collection page: `for` over 100 products, with nested `if` and `forloop`                 |
| page     | An order page with 24 line items: `assign`, `capture` and `case`, totals worked out inline |
| document | A 7.9 kB shipping and returns guide: mostly text, with 24 outputs and two `if`s            |

Every call renders the whole page once. For each fixture, these rows run:

| Row                             | One call does                                                   |
| ------------------------------- | --------------------------------------------------------------- |
| liquidlite compiled once        | renders a template from `compile()`, made before timing         |
| liquidlite render(), cached     | `render(source, variables)`; the template is in render's cache  |
| liquidlite compile() every call | `compile(source)(variables)`, which never caches, so it parses  |
| liquidjs compiled once          | `renderSync()` on a template from `parse()`, made before timing |
| liquidjs parseAndRenderSync     | `parseAndRenderSync(source, variables)`, with its cache off     |
| Handlebars compiled once        | renders a template from `Handlebars.compile()`                  |

Rows are timed with [vitest bench](https://vitest.dev/guide/benchmarking)
(tinybench underneath): two seconds of samples after half a second of warm-up.

### Cross-check

Before timing a fixture, the run checks that every engine prints the same
page, and fails if one doesn't:

- liquidlite with `escape: false` against liquidjs with its defaults, and
  against Shopify's recorded output, exactly;
- liquidlite with escaping on against liquidjs with `outputEscape: 'escape'`,
  once each engine's entities are written the same way;
- Handlebars against liquidlite, with and without escaping, once runs of
  whitespace are collapsed, since Handlebars drops lines that hold only a
  block tag.

Shopify's output is recorded once, so the benchmark never needs Ruby. After
changing a fixture, run `node bench/record.mjs` to record it again; it uses
the Ruby setup in `scripts/shopify`.

### Escaping

Every timed row escapes HTML: liquidlite by default, liquidjs with
`outputEscape: 'escape'` and Handlebars by default. They don't escape quite
alike:

- liquidlite escapes `& < > " '`, writing `"` as `&quot;` and `'` as `&#39;`.
- liquidjs writes `"` as `&#34;`. It also escapes the result of an `escape`
  filter, and a captured value, a second time, so `A&B` prints as
  `A&amp;amp;B`. The fixtures use neither, so the pages still match.
- Handlebars writes `'` as `&#x27;`, and escapes `=` and `` ` `` too.

Shopify's gem has no output escaping, so the Ruby rows print unescaped.

### Handlebars templates

The Handlebars templates are written by hand, with helpers in
`handlebars.ts` for the filters and comparisons. Handlebars has no `assign`
or `capture`, so the order page's totals come from one helper written in
JavaScript, the way a Handlebars app would prepare them. That's why
Handlebars is fastest on that fixture: it skips work the Liquid engines do
in the template.

### 1.4.1 scaling cases

Version 1.4.1 took time that grew with the square of the template's size for
some shapes of template. These rows keep those shapes, at the largest size
1.4.1 was measured at, so a change that brings the problem back shows up.
Nesting stops at 100 levels, the default depth limit. Both engines parse on
every call, as 1.4.1 did. The cases are:

- 10,000 lines of `<p>Hello {{ name }} and {{ obj.a.b }}!</p>`, no tags;
- the same lines inside a true `if`;
- the same lines inside a false `if`;
- 10,000 outputs on one line;
- a 100,000-character line inside a false `if`;
- 100 nested true `if`s around 1,000 characters;
- a 100,000-character value, printed twice.

## Results

Apple M5 Pro, macOS 27.0.1, Node v24.20.0, liquidjs 10.31.0, Handlebars
4.7.10. Measured on 2026-12-19.

Calls per second, higher is better, the mean of two full runs. Every row
agreed within 5% between the runs. The ratio divides by liquidjs's
compiled-once row for the compiled and cached rows, and by its
`parseAndRenderSync` row for rows that parse on every call.

| Fixture  | Row                             | Calls/s | vs liquidjs |
| -------- | ------------------------------- | ------: | ----------: |
| card     | liquidlite compiled once        | 240,000 |       3.68× |
| card     | liquidlite render(), cached     | 239,000 |       3.67× |
| card     | liquidlite compile() every call |  61,400 |       4.66× |
| card     | liquidjs compiled once          |  65,200 |       1.00× |
| card     | liquidjs parseAndRenderSync     |  13,200 |       1.00× |
| card     | Handlebars compiled once        | 216,000 |       3.32× |
| listing  | liquidlite compiled once        |   9,660 |       6.14× |
| listing  | liquidlite render(), cached     |   9,560 |       6.08× |
| listing  | liquidlite compile() every call |   9,060 |       6.06× |
| listing  | liquidjs compiled once          |   1,570 |       1.00× |
| listing  | liquidjs parseAndRenderSync     |   1,490 |       1.00× |
| listing  | Handlebars compiled once        |   7,040 |       4.48× |
| page     | liquidlite compiled once        |  25,300 |       4.01× |
| page     | liquidlite render(), cached     |  25,400 |       4.03× |
| page     | liquidlite compile() every call |  16,600 |       4.39× |
| page     | liquidjs compiled once          |   6,310 |       1.00× |
| page     | liquidjs parseAndRenderSync     |   3,770 |       1.00× |
| page     | Handlebars compiled once        |  50,000 |       7.93× |
| document | liquidlite compiled once        | 623,000 |       4.83× |
| document | liquidlite render(), cached     | 603,000 |       4.68× |
| document | liquidlite compile() every call | 121,000 |       9.64× |
| document | liquidjs compiled once          | 129,000 |       1.00× |
| document | liquidjs parseAndRenderSync     |  12,600 |       1.00× |
| document | Handlebars compiled once        | 515,000 |       3.99× |

The 1.4.1 scaling cases, both engines parsing on every call:

| Case                                     | liquidlite | liquidjs | vs liquidjs |
| ---------------------------------------- | ---------: | -------: | ----------: |
| 10,000 lines of text and outputs         |        240 |     5.39 |         44× |
| the same lines inside a true `if`        |        224 |     5.27 |         43× |
| the same lines inside a false `if`       |        304 |     9.16 |         33× |
| 10,000 outputs on one line               |        598 |     26.5 |         23× |
| a 100,000-character line in a false `if` |    248,000 |    1,490 |        166× |
| 100 nested true `if`s                    |     34,000 |    5,890 |        5.8× |
| a 100,000-character value, twice         |    146,000 |  123,000 |       1.19× |

Shopify's liquid gem 5.14.1 on Ruby 3.3.0, from `npm run bench:ruby`, the
mean of two runs. These print unescaped, so compare them with care against
the escaped rows above.

| Fixture  | Engine                      | Compiled once | Parsed every call |
| -------- | --------------------------- | ------------: | ----------------: |
| card     | liquid, YJIT off            |        18,900 |             3,350 |
| card     | liquid, YJIT on             |        51,000 |             6,850 |
| card     | liquid-c (patched), YJIT on |        83,800 |            21,500 |
| listing  | liquid, YJIT off            |           503 |               466 |
| listing  | liquid, YJIT on             |         1,770 |             1,540 |
| listing  | liquid-c (patched), YJIT on |         2,120 |             1,990 |
| page     | liquid, YJIT off            |         1,940 |             1,080 |
| page     | liquid, YJIT on             |         6,450 |             2,590 |
| page     | liquid-c (patched), YJIT on |         9,310 |             5,230 |
| document | liquid, YJIT off            |        36,800 |             6,330 |
| document | liquid, YJIT on             |       114,000 |            12,900 |
| document | liquid-c (patched), YJIT on |       205,000 |            51,200 |

liquid-c 4.2.0 doesn't run with liquid 5.14 as released: liquid 5.14 passes
a keyword argument that liquid-c's parser hook doesn't accept. `bench.rb`
redefines that hook with the keyword added, and checks that liquid-c compiled
each template and printed the recorded output.

## Renderer design

The renderer walks the parsed tree on every render. A version that compiled
the tree into nested closures was no faster on compiled templates, slower
when parsing on every call, and 180 bytes larger after compression, so the
tree walker was kept.

## Caveats

- Numbers depend on the machine, the Node version and what else is running.
  Compare rows from the same run, not across machines.
- Microbenchmarks run hot, monomorphic code with the same data every call.
  Real pages vary, and will see smaller differences.
- The cached `render()` row renders the same template every call, so it
  always finds it in the cache. A site with more templates than the cache
  holds will see some calls that parse.
