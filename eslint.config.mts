import * as eslintComments from '@eslint-community/eslint-plugin-eslint-comments'
import * as eslint from '@eslint/js'
import { defineConfig } from 'eslint/config'
import { fileURLToPath } from 'node:url'

// The workspace's own plugin, loaded from source so linting needs no build.
import apiExtractorPlugin from './tools/eslint-plugin/src/index.ts'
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
    // Package sources are what API Extractor reports on. Every exported declaration states its
    // release tag, so each module documents whether it is public API or internal.
    files: ['tools/*/src/**/*.ts'],
    ignores: ['tools/demo-site/**'],
    plugins: { '@api-extractor-tools': apiExtractorPlugin },
    rules: {
      '@api-extractor-tools/missing-release-tag': 'error',
      '@api-extractor-tools/override-keyword': 'error',
      '@api-extractor-tools/incompatible-release-tags': 'error',
      '@api-extractor-tools/extra-release-tag': 'error',
      '@api-extractor-tools/public-on-private-member': 'error',
      '@api-extractor-tools/public-on-non-exported': 'error',
      '@api-extractor-tools/valid-enum-type': 'error',
      // Checked per file, this rule would force internal modules to export their private helper
      // types. API Extractor reports forgotten exports at each package entry point instead.
      '@api-extractor-tools/forgotten-export': 'off',
      // Several packages keep a @packageDocumentation comment on non-barrel modules, and the rule
      // finds entry points from the built files that package.json names. Moving those comments is
      // separate documentation work.
      '@api-extractor-tools/package-documentation': 'off',
    },
  },
  {
    // These modules implement the @enumType tag and name it in code spans, which valid-enum-type
    // does not skip yet.
    files: [
      'tools/eslint-plugin/src/**/*.ts',
      'tools/change-detector-core/src/tsdoc-utils.ts',
    ],
    rules: { '@api-extractor-tools/valid-enum-type': 'off' },
  },
  {
    files: ['tools/extractor-lib/tests/types.test-d.ts'],
    languageOptions: {
      parserOptions: {
        projectService: false,
        project: './tools/extractor-lib/tests/tsconfig.json',
        tsconfigRootDir: fileURLToPath(new URL('.', import.meta.url)),
      },
    },
  },
  {
    // Ignore test files, config files, and demo-site from type-aware linting
    ignores: ['**/vitest.config.*', 'commitlint.config.cjs'],
  },
)
