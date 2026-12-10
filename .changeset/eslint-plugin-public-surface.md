---
'@api-extractor-tools/eslint-plugin': minor
---

Publish a minimal public API. The default-exported plugin object, its `ApiExtractorEslintPlugin` and `PluginConfigs` types, and named `configs` and `meta` exports are now `@public`, so the package's public declaration file is no longer empty. The plugin's `configs` and `rules` are typed with ESLint's own types (`Linter.Config`, `ESLint.Plugin['rules']`), so the plugin can be passed to `defineConfig` and `plugins: { … }` without casts. The types import from `eslint`, which ships its own types from ESLint 9; ESLint 8 users need `@types/eslint@9`, because version 8 of those types gives `Linter.Config` the legacy eslintrc shape.

Everything else, including the named `rules` export, the rule option types and the TSDoc helpers, stays `@alpha`.
