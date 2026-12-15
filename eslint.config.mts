import * as eslint from '@eslint/js'
import { defineConfig } from 'eslint/config'
import { fileURLToPath } from 'node:url'

// The workspace's own plugin, loaded from source so linting needs no build.
import apiExtractorPlugin from './tools/eslint-plugin/src/index.ts'
import * as tsdocPlugin from 'eslint-plugin-tsdoc'
import tseslint from 'typescript-eslint'

export default defineConfig(
  eslint.configs.recommended,
  tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
      },
    },
    plugins: {
      tsdoc: tsdocPlugin,
    },
    rules: {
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
