# Benchmarks

## Renderer design

**Decision: the 2.0 renderer walks the node tree at render time.** Compiling
the tree into nested closures was no faster once compiled, slower when a
template is parsed on every call, and 180 bytes larger after compression.
Closures needed to be at least 1.2× faster compiled once, and no slower cold,
to be chosen.

Both variants were prototypes of the same subset: outputs with a filter chain
(`upcase`, `append`, `escape`), HTML escaping unless the chain has `escape`,
`if`/`elsif`/`else` with comparisons, and `for` with `forloop.index`. They
shared the parser, lookups (own properties only) and filters, and built output
with `+=`. Before timing, both produced byte-identical output for every data
set.

Fixtures:

- **Card:** a 47-line product card, rendered with 64 data sets per call.
- **Collection:** a `for` over 50 products, each with `if`/`elsif` and three
  filtered outputs, rendered with 8 data sets per call.

"Compiled once" renders a template prepared ahead of time. "Cold" parses,
compiles and renders on every call. liquidjs 10.31.0, with
`outputEscape: 'escape'`, is shown for reference: `renderSync` on a parsed
template, and `parseAndRenderSync`.

Calls per second, higher is better, mean of 3 runs. "Relative to tree"
divides by the tree row for the same fixture and mode.

| Variant  | Fixture    | Mode          | Calls/s | Relative to tree |
| -------- | ---------- | ------------- | ------: | ---------------: |
| Tree     | Card       | Compiled once |  14,100 |            1.00× |
| Closures | Card       | Compiled once |  14,200 |            1.01× |
| liquidjs | Card       | Compiled once |   1,730 |            0.12× |
| Tree     | Card       | Cold          |   1,920 |            1.00× |
| Closures | Card       | Cold          |   1,700 |            0.89× |
| liquidjs | Card       | Cold          |     294 |            0.15× |
| Tree     | Collection | Compiled once |   8,010 |            1.00× |
| Closures | Collection | Compiled once |   8,010 |            1.00× |
| liquidjs | Collection | Compiled once |   1,330 |            0.17× |
| Tree     | Collection | Cold          |   6,800 |            1.00× |
| Closures | Collection | Cold          |   6,590 |            0.97× |
| liquidjs | Collection | Cold          |   1,150 |            0.17× |

Size, with esbuild 0.28.2 (`--bundle --minify --format=esm`) and brotli:

| Variant  | Minified |  Brotli |
| -------- | -------: | ------: |
| Tree     |  3,575 B | 1,580 B |
| Closures |  4,056 B | 1,760 B |

Both variants rendered a template nested 1,000 `if` tags deep without a stack
overflow. 2.0 caps nesting at 1,000.

Method: tinybench 6.2.5, one second per task after a 200 ms warm-up, three
runs. Every row agreed within 6% between runs, except closures cold on the
collection, within 13%. Machine: Apple M5 Pro, 48 GB, macOS 27.0.1, Node
v24.20.0. Measured on 2026-12-18.
