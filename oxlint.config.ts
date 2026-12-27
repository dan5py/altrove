import { defineConfig } from 'oxlint'

import { blankLines, testBlankLines } from './lint/blank-lines.js'

export default defineConfig({
  plugins: ['eslint', 'typescript', 'unicorn', 'oxc', 'import', 'node', 'jsdoc'],
  jsPlugins: [
    { name: 'stylistic', specifier: '@stylistic/eslint-plugin' },
    { name: 'altrove', specifier: './lint/plugin.js' },
  ],
  categories: { correctness: 'error', suspicious: 'error' },
  env: { node: true },

  rules: {
    // Its fix, together with the one of the types, turns the import of a value into `import type`
    'import/no-duplicates': 'off',
    'no-shadow': 'off',

    // Fixed by `pnpm fix`
    curly: ['error', 'multi-line'],
    'import/consistent-type-specifier-style': 'error',
    'no-else-return': 'error',
    'no-var': 'error',
    'object-shorthand': 'error',
    'prefer-const': ['error', { ignoreReadBeforeAssign: true }],
    'altrove/blank-line-before-comment': 'error',
    'altrove/blank-line-between-groups': 'error',
    'altrove/import-type-last': 'error',
    'altrove/prefer-template': 'error',
    'altrove/top-level-function': 'error',
    'stylistic/padding-line-between-statements': ['error', ...blankLines],
    'typescript/consistent-type-imports': 'error',

    // To fix by hand
    eqeqeq: ['error', 'always', { null: 'ignore' }],
    'import/no-cycle': 'error',
    'max-depth': ['error', 3],
    'max-lines': ['error', { max: 400, skipBlankLines: true, skipComments: true }],
    'max-params': ['error', { max: 4 }],
    'no-console': ['error', { allow: ['error', 'info'] }],
    'no-duplicate-imports': ['error', { allowSeparateTypeImports: true }],
    'no-nested-ternary': 'error',
    'no-param-reassign': 'error',
    'altrove/explained-disables': 'error',
    'altrove/full-names': 'error',
    'altrove/max-function-lines': ['error', 60],
    'altrove/max-operators': ['error', 3],
    'typescript/ban-ts-comment': 'error',
    'typescript/no-explicit-any': 'error',

    'unicorn/error-message': 'error',
    'unicorn/no-instanceof-array': 'error',
    'unicorn/no-new-array': 'error',
    'unicorn/prefer-includes': 'error',
    'unicorn/prefer-node-protocol': 'error',
    'unicorn/prefer-number-properties': 'error',
    'unicorn/prefer-string-starts-ends-with': 'error',
    'unicorn/prefer-type-error': 'error',
    'unicorn/throw-new-error': 'error',
  },

  overrides: [
    {
      files: ['**/test/**'],
      rules: {
        // `t` is the context that node:test gives to a test
        'altrove/full-names': ['error', ['t']],
        'altrove/max-function-lines': 'off',
        'max-lines': 'off',
        'stylistic/padding-line-between-statements': ['error', ...testBlankLines],
        'unicorn/consistent-function-scoping': 'off',
      },
    },
  ],

  options: { reportUnusedDisableDirectives: 'error' },
})
