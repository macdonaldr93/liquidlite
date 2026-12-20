import * as core from '../src/core.ts';
import { all } from '../src/filters/entry.ts';
import { isPlainObject } from '../src/values.ts';

/**
 * The options with every filter built in, as the default entry has them.
 * Options that aren't an object, and filters that aren't, pass through as
 * they are, so they fail as they would.
 */
function withAll(options: unknown): core.Options {
  if (options === undefined) return { filters: all };
  if (!isPlainObject(options)) return options as core.Options;
  const { filters } = options;
  if (filters === undefined) return { ...options, filters: all };
  return isPlainObject(filters)
    ? { ...options, filters: { ...all, ...filters } }
    : options;
}

export function compile<V extends object = object>(
  template: string,
  options?: core.Options
): core.Template<V> {
  return core.compile<V>(template, withAll(options));
}

export function render(
  template: string,
  variables?: object | null,
  options?: core.Options
): string {
  return core.render(template, variables, withAll(options));
}
