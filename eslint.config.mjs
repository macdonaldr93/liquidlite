import js from '@eslint/js';
import stylistic from '@stylistic/eslint-plugin';
import vitest from '@vitest/eslint-plugin';
import prettier from 'eslint-config-prettier';
import { defineConfig } from 'eslint/config';
import regexp from 'eslint-plugin-regexp';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default defineConfig(
  {
    ignores: ['dist', 'coverage', 'docs'],
  },
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  tseslint.configs.stylisticTypeChecked,
  regexp.configs.recommended,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // Numbers print predictably; objects and nullish values are what this rule is for.
      '@typescript-eslint/restrict-template-expressions': [
        'error',
        { allowNumber: true },
      ],
      '@typescript-eslint/switch-exhaustiveness-check': [
        'error',
        { requireDefaultForNonUnion: true },
      ],
      curly: ['error', 'multi-line'],
      'no-else-return': ['error', { allowElseIf: false }],
      'object-shorthand': 'error',
      'logical-assignment-operators': [
        'error',
        'always',
        { enforceForIfStatements: true },
      ],
      'symbol-description': 'error',
      '@typescript-eslint/naming-convention': [
        'error',
        {
          selector: 'default',
          format: ['camelCase'],
          leadingUnderscore: 'allow',
        },
        {
          selector: 'variable',
          modifiers: ['const'],
          format: ['camelCase', 'UPPER_CASE', 'PascalCase'],
        },
        { selector: 'typeLike', format: ['PascalCase'] },
        { selector: 'parameter', modifiers: ['destructured'], format: null },
        // Filter names and template data follow Liquid's snake_case.
        {
          selector: [
            'objectLiteralProperty',
            'objectLiteralMethod',
            'typeProperty',
            'import',
          ],
          format: null,
        },
      ],
      'func-style': ['error', 'declaration'],
      // [\t-\r ] is ASCII whitespace, and shorter than listing it.
      'regexp/no-obscure-range': [
        'error',
        { allowed: ['alphanumeric', '\t-\r'] },
      ],
      '@typescript-eslint/strict-boolean-expressions': [
        'error',
        {
          allowString: false,
          allowNumber: false,
          allowNullableObject: true,
          allowNullableString: false,
          allowNullableNumber: false,
        },
      ],
    },
  },
  {
    files: ['src/**/*.ts'],
    ignores: ['src/**/*.test.ts'],
    rules: {
      'max-lines-per-function': [
        'error',
        { max: 30, skipBlankLines: true, skipComments: true },
      ],
      complexity: ['error', 15],
      'max-depth': ['error', 3],
      'max-params': ['error', 5],
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['node:*'], message: 'The library runs in browsers.' },
          ],
        },
      ],
    },
  },
  {
    files: [
      'scripts/**/*.mjs',
      'test/**/*.mjs',
      'bench/**/*.mjs',
      '*.config.*',
    ],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['src/**/*.test.ts', 'test/**', 'scripts/**/*.test.mjs'],
    extends: [vitest.configs.recommended],
    rules: {
      // A skipped test should fail CI, not just warn.
      'vitest/no-disabled-tests': 'error',
      // Property tests assert through fast-check, golden tests through
      // expectGolden and failure helpers through expect; all throw on failure.
      'vitest/expect-expect': [
        'error',
        {
          assertFunctionNames: [
            'expect',
            'expectTypeOf',
            'expectGolden',
            'fc.assert',
            'compileFailure',
            'limitFailure',
            'renderFailure',
          ],
        },
      ],
    },
  },
  prettier,
  {
    // Prettier keeps blank lines but never adds them, so lint enforces these.
    plugins: { '@stylistic': stylistic },
    rules: {
      '@stylistic/lines-between-class-members': [
        'error',
        'always',
        { exceptAfterSingleLine: true },
      ],
    },
  }
);
