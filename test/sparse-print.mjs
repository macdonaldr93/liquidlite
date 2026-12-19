import { render } from '../src/index.ts';

const sparse = new Array(2 ** 32 - 1);
const filters = { pass: () => [sparse] };
/** @type {[string, object][]} */
const cases = [
  ['{{ x }}', { x: [sparse] }],
  ['{{ x }}', { x: sparse }],
  ['{{ "a" | append: x }}', { x: [sparse] }],
  ['{{ 1 | pass }}', {}],
];
for (const [template, variables] of cases) {
  try {
    render(template, variables, { filters });
    console.log('rendered');
  } catch (error) {
    console.log(error instanceof Error ? error.name : 'unknown');
  }
}
