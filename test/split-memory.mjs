import { render } from '../src/index.ts';

const double =
  '{% for i in (1..19) %}{% assign x = x | append: x %}{% endfor %}';
let template = `{% assign x = ",,,,,,,,,," %}${double}{% assign x = x | append: "z" %}`;
for (let i = 0; i < 200; i++) template += `{% assign p${i} = x | split: "," %}`;
try {
  render(template, {});
  console.log('rendered');
} catch (error) {
  console.log(error instanceof Error ? error.name : 'unknown');
}
