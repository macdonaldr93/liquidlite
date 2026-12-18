// String filters. Each takes the text of its input and arguments, as `{{ }}`
// would show them inside other text.
import { isTooLong, limitError, toText } from '../values.ts';

export const append = (input: unknown, string: unknown): string =>
  toText(input) + toText(string);

export function newlineToBr(input: unknown): string {
  const text = toText(input);
  if (isTooLong(text)) throw limitError('length');
  return text.replace(/\r?\n/g, '<br />\n');
}
