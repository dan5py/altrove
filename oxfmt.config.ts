import { defineConfig } from 'oxfmt'

export default defineConfig({
  semi: false,
  singleQuote: true,
  trailingComma: 'es5',
  printWidth: 100,
  sortImports: {
    newlinesBetween: false,
    groups: [
      // They run in the order they are written, and before the others
      'side_effect',
      ['value-builtin', 'type-builtin'],
      ['value-external', 'type-external'],
      { newlinesBetween: true },
      ['value-parent', 'type-parent', 'value-sibling', 'type-sibling', 'value-index', 'type-index'],
      'unknown',
    ],
  },
  ignorePatterns: ['pnpm-lock.yaml'],
})
