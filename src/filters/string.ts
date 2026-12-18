// String filters. Each takes the text of its input and arguments, as `{{ }}`
// would show them inside other text.
import { checkLength, toText } from '../values.ts';

export const append = (input: unknown, string: unknown): string =>
  toText(input) + toText(string);

export const newlineToBr = (input: unknown): string =>
  checkLength(toText(input)).replace(/\r?\n/g, '<br />\n');
