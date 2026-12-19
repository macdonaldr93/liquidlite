export interface ScalingCase {
  title: string;
  template: string;
  variables: Record<string, unknown>;
}

const LINE = '<p>Hello {{ name }} and {{ obj.a.b }}!</p>';
const LINES = Array<string>(10_000).fill(LINE).join('\n');
const variables = {
  name: 'Ryan',
  flag: true,
  off: false,
  obj: { a: { b: 'x' } },
};

/** Template shapes whose time grew with the square of their size in 1.4.1. */
export const SCALING: ScalingCase[] = [
  {
    title: '1.4.1 scaling: 10,000 lines of text and outputs',
    template: LINES,
    variables,
  },
  {
    title: '1.4.1 scaling: the same lines inside a true if',
    template: `{% if flag %}\n${LINES}\n{% endif %}`,
    variables,
  },
  {
    title: '1.4.1 scaling: the same lines inside a false if',
    template: `{% if off %}\n${LINES}\n{% endif %}`,
    variables,
  },
  {
    title: '1.4.1 scaling: 10,000 outputs on one line',
    template: `${'x '.repeat(10)}${'{{ name }} '.repeat(10_000)}`,
    variables,
  },
  {
    title: '1.4.1 scaling: a 100,000-character line inside a false if',
    template: `{% if off %}\n${'a'.repeat(100_000)}\n{% endif %}`,
    variables,
  },
  {
    title: '1.4.1 scaling: 100 nested true ifs around 1,000 characters',
    template: `${'{% if flag %}\n'.repeat(100)}${'b'.repeat(1000)}\n${'{% endif %}\n'.repeat(100)}`,
    variables,
  },
  {
    title: '1.4.1 scaling: a 100,000-character value, printed twice',
    template: '<p>{{ big }}</p>{{ big }}',
    variables: { big: 'z'.repeat(100_000) },
  },
];
