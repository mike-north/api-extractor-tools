---
'@api-extractor-tools/eslint-plugin': patch
---

Publish type declarations that resolve for consumers. The rule types no longer import `@typescript-eslint/utils/dist/ts-eslint`, a path that package's exports map hides, so `import plugin from '@api-extractor-tools/eslint-plugin'` type-checks under `NodeNext` resolution without `skipLibCheck`.

Export the `PluginConfigs` type that `ApiExtractorEslintPlugin` refers to, so the alpha declaration rollup is complete.
