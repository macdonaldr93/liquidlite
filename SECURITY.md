# Security policy

## Supported versions

| Version | Supported |
| ------- | --------- |
| 2.x     | Yes       |
| 1.x     | No        |

Support for 1.x ended when 2.0.0 was published. See the
[migration guide](docs/MIGRATING-v2.md) for upgrading.

## Security model

Templates are treated as untrusted; the code that renders them is not.

- **Escaping is on by default.** Every output is HTML-escaped unless it comes
  from `safe()` or the template asks for `raw`. Turning `escape` off, or
  wrapping a value in `safe()`, makes it your job to know the HTML is safe.
  Escaping protects against HTML in your variables, not against the
  template's author: a template can write any HTML itself, or print a
  variable with `raw`. Treat a template from someone you don't trust as you
  would their HTML.
- **Resource limits are on by default.** `depth`, `iterations`, `length` and
  `work` stop a template that nests too deeply, loops too long, builds huge
  values or does too much work, with a `LiquidLimitError`. Raising a limit
  gives every template that much more room.
- **Memory has no limit of its own.** The limits count characters, items and
  work, not bytes. Lowering `length` caps every string, range and template,
  and the array items filters make in one render. Lowering `work` caps the
  text a render can make in all. The limits don't count the variables you
  pass in, so size that data yourself. For a hard cap on memory, render in a
  child process started with `--max-old-space-size`: running out ends that
  process, not yours. A worker thread's `resourceLimits` isn't enough, as one
  large allocation can still end the whole process.
- **Templates can't run code or reach prototypes.** Names are looked up as own
  properties only, so a template can't read `constructor`, `__proto__` or
  anything else inherited.
- **Host code is trusted.** Custom filters, getters, `toLiquid()` and
  `toJSON()` methods on the variables you pass in run as ordinary JavaScript.
  The limits can't stop one that loops forever, and nothing stops one that
  leaks data. A custom filter's result is still escaped unless it returns
  `safe()`.

A way for a template alone to get around any of these is a vulnerability.

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub's
[private vulnerability reporting](https://github.com/macdonaldr93/liquidlite/security/advisories/new),
not in a public issue. Include the version, a description of the problem and,
if you can, a small example that reproduces it. You'll get a reply when the
report has been looked at, and credit in the advisory if you'd like it.
