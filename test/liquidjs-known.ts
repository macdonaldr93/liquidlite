import { LiquidRenderError, LiquidSyntaxError } from '../src/index.ts';
import type { FuzzCase } from './arbitraries.ts';

export type Outcome = { output: string } | { error: unknown };

/** A case, cut down as far as it goes, where we and liquidjs differ. */
export interface Mismatch extends FuzzCase {
  ours: Outcome;
  liquidjs: Outcome;
}

/**
 * A way liquidjs differs from Shopify. `golden` names a Shopify golden case
 * that shows Shopify's answer, which ours matches; `matches` recognises a
 * mismatch of this kind.
 */
export interface KnownDifference {
  id: string;
  description: string;
  golden: string;
  matches: (mismatch: Mismatch) => boolean;
}

function outputOf(outcome: Outcome): string | undefined {
  return 'output' in outcome ? outcome.output : undefined;
}

/** Our render error's message, without its position. */
function renderError({ ours }: Mismatch): string | undefined {
  if (!('error' in ours) || !(ours.error instanceof LiquidRenderError)) {
    return undefined;
  }
  return ours.error.message.replace(/ at line \d+, column \d+$/, '');
}

/** Whether liquidjs printed something where we raised `message`. */
function raisesOnly(message: RegExp) {
  return (mismatch: Mismatch): boolean =>
    outputOf(mismatch.liquidjs) !== undefined &&
    message.test(renderError(mismatch) ?? '');
}

function usesFilter(template: string, names: string): boolean {
  return new RegExp(`\\|\\s*(${names})\\b`).test(template);
}

function isSyntaxError(outcome: Outcome): boolean {
  return 'error' in outcome && outcome.error instanceof LiquidSyntaxError;
}

/** Whether we printed where liquidjs threw. */
function liquidjsThrows({ ours, liquidjs }: Mismatch): boolean {
  return 'output' in ours && 'error' in liquidjs;
}

function bothPrint({ ours, liquidjs }: Mismatch): boolean {
  return 'output' in ours && 'output' in liquidjs;
}

/** Whether `output` holds an array's inspect form, maybe URL or base64 encoded. */
function showsArray(output: string): boolean {
  if (/\[|%5B/.test(output)) return true;
  try {
    return atob(output.replaceAll('-', '+').replaceAll('_', '/')).includes('[');
  } catch {
    return false;
  }
}

/**
 * Whether a for loop may run over a string: its collection is a string
 * variable, a property of one, or a local the template sets.
 */
function mayLoopOverText({ template, variables }: Mismatch): boolean {
  for (const [, path] of template.matchAll(
    /\{%-?\s*for\s+\w+\s+in\s+([\w.]+)/g
  )) {
    const [root, ...keys] = path.split('.');
    if (!(root in variables)) {
      if (new RegExp(`{%-?\\s*(assign|capture)\\s+${root}\\b`).test(template))
        return true;
      continue;
    }
    let value: unknown = variables[root];
    for (const key of keys) {
      value = (value as Record<string, unknown> | null)?.[key];
    }
    if (typeof value === 'string') return true;
  }
  return false;
}

/** Whether a replace or remove filter's pattern may be empty text. */
function replacesEmptyPattern({ template, variables }: Mismatch): boolean {
  const patterns = [
    ...template.matchAll(/\|\s*(?:replace|remove)\w*:\s*([^,|}]+)/g),
  ].map((match) => match[1].trim());
  return patterns.some((text) => {
    if (/^(?:''|"")$/.test(text)) return true;
    if (/^['"\d-]/.test(text)) return false;
    const value = variables[text.split(/[.[]/)[0]];
    return value === undefined || value === null || value === '';
  });
}

const PROPERTY_FILTERS =
  'map|where|find|find_index|has|reject|sum|uniq|compact|sort|sort_natural';
const MATH_FILTERS =
  'plus|minus|times|divided_by|modulo|at_least|at_most|round|ceil|floor|abs';

export const KNOWN: readonly KnownDifference[] = [
  {
    id: 'hash-output',
    description: 'liquidjs prints a hash as [object Object]',
    golden: 'output.hash',
    matches: ({ liquidjs }) =>
      outputOf(liquidjs)?.includes('[object Object]') === true,
  },
  {
    id: 'range-output',
    description: "liquidjs prints a range's items rather than first..last",
    golden: 'for.range-output',
    matches: ({ ours }) => /-?\d+\.\.-?\d+/.test(outputOf(ours) ?? ''),
  },
  {
    id: 'big-integer',
    description: 'liquidjs reads integers past 2^53 as floats',
    golden: 'numbers.big-literals',
    matches: ({ template, variables }) =>
      /\d{16}/.test(template) || JSON.stringify(variables).includes('$bigint'),
  },
  {
    id: 'whole-float',
    description: 'liquidjs prints a whole float such as 2.0 without its .0',
    golden: 'numbers.whole-floats',
    matches: ({ ours, liquidjs }) => {
      function dropZeros(outcome: Outcome) {
        return outputOf(outcome)?.replaceAll(/(\d)\.0/g, '$1');
      }
      return (
        dropZeros(ours) !== undefined && dropZeros(ours) === dropZeros(liquidjs)
      );
    },
  },
  {
    id: 'lookups',
    description:
      'liquidjs reads first, last, size and indexes of strings, numbers and hashes its own way',
    golden: 'lookup.string',
    matches: ({ template }) => /\.(?:first|last|size)\b|\w\[/.test(template),
  },
  {
    id: 'size-of-number',
    description:
      "liquidjs gives a number's size as 0; Shopify gives its byte size, 8",
    golden: 'expression.size-of-size',
    matches: ({ template, ours }) =>
      /\|\s*size\b|\.size\b/.test(template) &&
      (outputOf(ours) ?? '').includes('8'),
  },
  {
    id: 'nested-offset-continue',
    description:
      'liquidjs restarts offset: continue for each pass of an enclosing loop',
    golden: 'for.offset-continue-nested',
    matches: ({ template }) =>
      /\{%-?\s*for\b[^%]*%\}.*\{%-?\s*for\b[^%]+offset:\s*continue/s.test(
        template
      ),
  },
  {
    id: 'case-nil',
    description: 'liquidjs never matches case nil with a missing value',
    golden: 'variables.case-nil-when-missing',
    matches: ({ template }) => /\{%-?\s*case\s+nil\b/.test(template),
  },
  {
    id: 'utf16-size',
    description:
      'liquidjs counts and cuts an astral character as two UTF-16 units',
    golden: 'lookup.string-astral',
    matches: ({ template, variables }) =>
      /[\u{10000}-\u{10FFFF}]/u.test(template + JSON.stringify(variables)),
  },
  {
    id: 'escape-once-quote',
    description: 'liquidjs escapes a double quote as &#34; in escape_once',
    golden: 'escape.once-entities',
    matches: ({ template }) => usesFilter(template, 'escape_once'),
  },
  {
    id: 'contains-empty',
    description:
      'liquidjs reads empty as an empty value on the left of contains',
    golden: 'control.empty-contains-string',
    matches: ({ template }) => /\bempty\s+contains\b/.test(template),
  },
  {
    id: 'array-as-text',
    description:
      "liquidjs joins an array given to a string filter; Shopify uses the array's inspect form",
    golden: 'escape.append-values',
    matches: (mismatch) =>
      bothPrint(mismatch) && showsArray(outputOf(mismatch.ours) ?? ''),
  },
  {
    id: 'text-as-number',
    description:
      'liquidjs reads text, arrays and booleans as numbers its own way in math filters',
    golden: 'math.to-number',
    matches: (mismatch) =>
      bothPrint(mismatch) && usesFilter(mismatch.template, MATH_FILTERS),
  },
  {
    id: 'property-filters',
    description:
      'liquidjs reads properties of values that are not hashes its own way',
    golden: 'array.uniq-property-strings',
    matches: (mismatch) =>
      bothPrint(mismatch) && usesFilter(mismatch.template, PROPERTY_FILTERS),
  },
  {
    id: 'replace-empty-pattern',
    description:
      'liquidjs replaces or removes nothing for an empty or missing pattern',
    golden: 'string.replace-empty',
    matches: replacesEmptyPattern,
  },
  {
    id: 'blank-with-comment',
    description:
      'liquidjs keeps the whitespace of a block that holds only whitespace and comments',
    golden: 'control.blank-with-comment',
    matches: ({ template }) => /\{%-?\s*(?:comment|#)/.test(template),
  },
  {
    id: 'truncate-lengths',
    description:
      'liquidjs truncates to a length shorter than the ellipsis its own way',
    golden: 'string.truncate-lengths',
    matches: ({ template }) => usesFilter(template, 'truncate|truncatewords'),
  },
  {
    id: 'missing-filters',
    description:
      'liquidjs has no base64_url_safe_encode or base64_url_safe_decode',
    golden: 'string.base64-url-safe-decode',
    matches: ({ template }) =>
      usesFilter(template, 'base64_url_safe_encode|base64_url_safe_decode'),
  },
  {
    id: 'compare-unlike',
    description:
      'liquidjs orders unlike values, such as arrays, as JavaScript does; Shopify finds them unequal',
    golden: 'compare.array-order',
    matches: (mismatch) =>
      bothPrint(mismatch) &&
      /\{%-?\s*(?:if|elsif|unless)\b[^%]*[<>]/.test(mismatch.template),
  },
  {
    id: 'when-matches-twice',
    description:
      'liquidjs renders a when once; Shopify renders it once for each value that matches',
    golden: 'variables.case-value-listed-twice',
    matches: ({ template }) => /\{%-?\s*when\b[^%]*(?:,|\bor\b)/.test(template),
  },
  {
    id: 'for-over-text',
    description: 'liquidjs applies limit, offset and reversed to a string',
    golden: 'for.string-ignores-attributes',
    matches: mayLoopOverText,
  },
  {
    id: 'blank-body',
    description:
      'liquidjs keeps the whitespace of a block that holds only whitespace',
    golden: 'control.blank-with-comment',
    matches: ({ ours, liquidjs }) => {
      function strip(outcome: Outcome) {
        return outputOf(outcome)?.replaceAll(/\s+/g, '');
      }
      return strip(ours) !== undefined && strip(ours) === strip(liquidjs);
    },
  },
  {
    id: 'empty-output',
    description: 'liquidjs rejects an output with no expression',
    golden: 'escape.empty-output',
    matches: (mismatch) =>
      liquidjsThrows(mismatch) && /\{\{-?\s*-?\}\}/.test(mismatch.template),
  },
  {
    id: 'repeated-else',
    description:
      'liquidjs rejects or skips a second else; Shopify renders each else',
    golden: 'variables.case-else-twice',
    matches: ({ template }) =>
      (template.match(/\{%-?\s*else\b/g) ?? []).length > 1,
  },
  {
    id: 'end-tag-markup',
    description: 'liquidjs rejects markup after else or an end tag',
    golden: 'for.else-arguments-ignored',
    matches: (mismatch) =>
      liquidjsThrows(mismatch) &&
      /\{%-?\s*(?:else|end\w+)\b(?!\s*-?%\})/.test(mismatch.template),
  },
  {
    id: 'comment-markup',
    description: 'liquidjs rejects broken tags inside a comment',
    golden: 'tokenize.comment-invalid-tags-inside',
    matches: (mismatch) =>
      liquidjsThrows(mismatch) && /\{%-?\s*comment\b/.test(mismatch.template),
  },
  {
    id: 'lenient-syntax',
    description: 'liquidjs renders some templates Shopify rejects as invalid',
    golden: 'expression.output-trailing-pipe',
    matches: ({ ours, liquidjs }) =>
      isSyntaxError(ours) && 'output' in liquidjs,
  },
  {
    id: 'concat-non-array',
    description: 'liquidjs concatenates a value that is not an array',
    golden: 'array.concat-string',
    matches: raisesOnly(/^Filter "concat": Argument must be an array$/),
  },
  {
    id: 'property-of-non-hash',
    description: 'liquidjs reads a property of an integer where Shopify raises',
    golden: 'array.has-on-integers',
    matches: raisesOnly(/^Filter "\w+": Can't select that property$/),
  },
  {
    id: 'compare-raises',
    description: 'liquidjs orders a string and a number where Shopify raises',
    golden: 'compare.string-number-order',
    matches: raisesOnly(/^Comparison of \w+ with \w+ failed$/),
  },
  {
    id: 'divide-by-zero',
    description: 'liquidjs divides by zero where Shopify raises',
    golden: 'math.divided-by-zero',
    matches: raisesOnly(/^Filter "\w+": Divided by 0$/),
  },
  {
    id: 'invalid-base64',
    description: 'liquidjs decodes base64 that Shopify rejects',
    golden: 'string.base64-decode-invalid-unpadded',
    matches: raisesOnly(/^Filter "base64_\w+": Invalid base64/),
  },
  {
    id: 'invalid-integer',
    description: 'liquidjs takes a length or count that is not an integer',
    golden: 'string.truncate-float-length',
    matches: raisesOnly(/^Filter "\w+": Invalid integer$/),
  },
  {
    id: 'round-places-range',
    description: 'liquidjs rounds to places that do not fit a C int',
    golden: 'math.round-places-too-big',
    matches: raisesOnly(
      /^Filter "round": Decimal places must be from -2147483648 to 2147483647$/
    ),
  },
  {
    id: 'sort-incompatible',
    description: 'liquidjs sorts values that Shopify cannot compare',
    golden: 'array.sort-property-mixed',
    matches: raisesOnly(/^Filter "sort": Can't sort mixed types$/),
  },
];
