import { writeFileSync } from 'node:fs';

const count = 200;
// Fixed, so rerunning the script reproduces the same cases.
let seed = 20261218;

/** A uniform float in [0, 1), from mulberry32. */
function random() {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), seed | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
}

/** @param {number} length */
function digits(length) {
  return Array.from({ length }, () => Math.floor(random() * 10)).join('');
}

/** A decimal literal: up to 7 integer digits and 0 to 10 places. */
function decimal() {
  const sign = random() < 0.3 ? '-' : '';
  const whole = String(Number(digits(1 + Math.floor(random() * 7))));
  const places = Math.floor(random() * 11);
  return places === 0 ? sign + whole : `${sign}${whole}.${digits(places)}`;
}

/** A divisor that isn't zero. */
function divisor() {
  for (;;) {
    const text = decimal();
    if (Number(text) !== 0) return text;
  }
}

/**
 * plus, minus, times and divided_by on random decimals, for
 * `npm run shopify:golden` to record Shopify's answers to once.
 */
const cases = Array.from({ length: count }, (_, index) => {
  const a = decimal();
  const b = divisor();
  return {
    id: `math-random.${index + 1}`,
    template: ['plus', 'minus', 'times', 'divided_by']
      .map((filter) => `{{ ${a} | ${filter}: ${b} }}`)
      .join('|'),
  };
});

writeFileSync(
  new URL('../../test/shopify/cases/math-random.json', import.meta.url),
  `${JSON.stringify(cases, null, 2)}\n`
);
