# Performance

How fast `@bloombug/liquidlite` renders, next to liquidjs, Handlebars and
Shopify's Ruby gem. The benchmarks live in
[`bench/`](../bench/README.md), with every table, the fixtures and the
method, and anyone can rerun them.

## Summary

- **3.7–6.1× faster than liquidjs on a compiled template.** Across four
  pages, a product card (`card`), a 100-product listing (`listing`), an
  order page (`page`) and a long text page (`document`), a template from
  `compile()` renders 3.7× to 6.1× as many times a second as liquidjs's
  `renderSync()`.
- **`render()` costs nothing extra once a template is cached.** The cached
  `render()` row is within 4% of the compiled-once row on every page.
- **Parsing every call is 4.4–9.6× faster than liquidjs.**
  `compile(source)(variables)` against liquidjs's `parseAndRenderSync`.
- **Faster than Handlebars on three of four pages.** Handlebars wins the
  order page (`page`) because its totals come from a JavaScript helper, so
  it skips the `assign` and `capture` work the Liquid engines do.
- **Faster than the Ruby gem with liquid-c.** On the same pages, a compiled
  template renders 2.7–4.6× as often as liquid 5.14.1 with liquid-c and
  YJIT, which doesn't escape its output.
- **No quadratic slowdowns.** Template shapes that took time growing with
  the square of their size in 1.4.1 are kept as benchmarks. liquidlite
  parses and renders them 1.2× to 166× faster than liquidjs.

| Page     | liquidlite compiled | liquidjs compiled | Handlebars | vs liquidjs |
| -------- | ------------------: | ----------------: | ---------: | ----------: |
| card     |             240,000 |            65,200 |    216,000 |       3.68× |
| listing  |               9,660 |             1,570 |      7,040 |       6.14× |
| page     |              25,300 |             6,310 |     50,000 |       4.01× |
| document |             623,000 |           129,000 |    515,000 |       4.83× |

Calls per second, higher is better. Apple M5 Pro, macOS 27.0.1, Node
v24.20.0, liquidjs 10.31.0, Handlebars 4.7.10, measured on 2026-12-19. Every
timed row escapes HTML.

## Bundle size

Minified and brotlied, measured by `npm run size` with
[size-limit](https://github.com/ai/size-limit), which fails CI if an entry
grows past its cap.

| Import                                    | Size    |
| ----------------------------------------- | ------- |
| `@bloombug/liquidlite`, ESM               | 16.9 kB |
| `@bloombug/liquidlite`, CommonJS          | 17.4 kB |
| `@bloombug/liquidlite/core`               | 12.0 kB |
| `/core` with `upcase`, `truncate`, `join` | 12.7 kB |
| `/core` with `strings`                    | 14.6 kB |

## Method

- **What ships.** `npm run bench` builds first and loads liquidlite from
  `dist/index.js`, not `src/`.
- **Same output.** Before timing a page, the run checks that every engine
  prints the same page, and that liquidlite matches the output Shopify's gem
  recorded for it. A difference fails the run.
- **Timing.** [vitest bench](https://vitest.dev/guide/benchmarking): two
  seconds of samples after half a second of warm-up. The tables show the
  mean of two full runs, which agreed within 5%.

## Running the benchmarks

You need Node 22.19 or later (24.11 or later on Node 24).

```shell
git clone https://github.com/macdonaldr93/liquidlite.git
cd liquidlite
npm ci
npm run bench       # about two and a half minutes
```

It builds first. To run some pages only:

```shell
npx vitest bench --run --config vitest.bench.config.ts -t "card|listing"
```

`npm run bench:ruby` times the same pages with Shopify's gem. It needs Ruby
3.3 and a one-time setup; see [Ruby](../bench/README.md#ruby).

Expect different numbers on other machines. Compare rows from the same run;
the ratios between them are what carry over.
