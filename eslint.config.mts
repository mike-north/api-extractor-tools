import * as eslintComments from '@eslint-community/eslint-plugin-eslint-comments'
import * as eslint from '@eslint/js'
import { defineConfig } from 'eslint/config'
import { fileURLToPath } from 'node:url'

import * as tsdocPlugin from 'eslint-plugin-tsdoc'
import tseslint from 'typescript-eslint'

// Violations that predate the strict rule sets are recorded per package in
// tools/<package>/eslint-suppressions.json, so the rules apply in full to new code. After fixing
// suppressed violations, run `pnpm exec eslint src test --prune-suppressions` in that package;
// lint fails while a suppression outlives its violations.
export default defineConfig(
  eslint.configs.recommended,
  tseslint.configs.strictTypeChecked,
  tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
      },
    },
    // A disable directive that no longer suppresses anything is an error, so stale ones get removed.
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    plugins: {
      tsdoc: tsdocPlugin,
      '@eslint-community/eslint-comments': eslintComments,
    },
    rules: {
      // Every disable directive explains why the rule does not apply there.
      '@eslint-community/eslint-comments/require-description': [
        'error',
        { ignore: ['eslint-enable'] },
      ],
      '@eslint-community/eslint-comments/no-unused-disable': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
        },
      ],
      'tsdoc/syntax': 'warn',
    },
  },
  {
    files: ['tools/extractor-lib/test/types.test-d.ts'],
    languageOptions: {
      parserOptions: {
        projectService: false,
        project: './tools/extractor-lib/test/tsconfig.json',
        tsconfigRootDir: fileURLToPath(new URL('.', import.meta.url)),
      },
    },
  },
  {
    // Ignore test files, config files, and demo-site from type-aware linting
    ignores: ['**/vitest.config.*', 'commitlint.config.cjs'],
  },
)
