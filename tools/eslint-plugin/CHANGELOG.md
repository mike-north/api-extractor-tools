# @api-extractor-tools/eslint-plugin

## 0.4.0

### Minor Changes

- [#267](https://github.com/mike-north/api-extractor-tools/pull/267) [`dd7b122`](https://github.com/mike-north/api-extractor-tools/commit/dd7b122ab2d2f44d198ccf789c1adfe0ae3d84c5) Thanks [@mike-north](https://github.com/mike-north)! - Declare the common supported Node.js range for all packages.

## 0.3.3

### Patch Changes

- [#262](https://github.com/mike-north/api-extractor-tools/pull/262) [`88355c0`](https://github.com/mike-north/api-extractor-tools/commit/88355c055fdc43fc4ddc641d89e9d4029dafe91b) Thanks [@mike-north](https://github.com/mike-north)! - Check default exports and local export lists for forgotten exports using the same signature traversal as inline exports.

- [#263](https://github.com/mike-north/api-extractor-tools/pull/263) [`be58dd1`](https://github.com/mike-north/api-extractor-tools/commit/be58dd1c0a56bd06d25999a33600272fd6415e32) Thanks [@mike-north](https://github.com/mike-north)! - Avoid forgotten export reports for unreachable operands in supported literal short-circuit return and yield expressions when type information and strict null checks are available. Regex literals and non-null assertions retain checks of both operands; const assertions and `satisfies` preserve literal classification.

  Respect the program's effective strict null checks setting, including TypeScript 6's strict-by-default behavior.

- [#265](https://github.com/mike-north/api-extractor-tools/pull/265) [`3231bc1`](https://github.com/mike-north/api-extractor-tools/commit/3231bc1b759886d923496c815f2cd39483c9011f) Thanks [@mike-north](https://github.com/mike-north)! - Check top-level default-exported interfaces that are not merged with other declarations for forgotten exports.

## 0.3.2

### Patch Changes

- [#258](https://github.com/mike-north/api-extractor-tools/pull/258) [`cd9f930`](https://github.com/mike-north/api-extractor-tools/commit/cd9f930341391a2bfb695210b4e5ef2c875f2a11) Thanks [@mike-north](https://github.com/mike-north)! - Fix `forgotten-export` to check the operand of `as const` and `<const>` assertions when walking inferred return types.

## 0.3.1

### Patch Changes

- [#256](https://github.com/mike-north/api-extractor-tools/pull/256) [`32d407e`](https://github.com/mike-north/api-extractor-tools/commit/32d407ede4d608c3df907f023108333e2c988196) Thanks [@mike-north](https://github.com/mike-north)! - Report the installed package version in ESLint's plugin metadata. TypeScript projects using ES modules can access `plugin.rules` and use the plugin in their ESLint configuration.

## 0.3.0

### Minor Changes

- [#254](https://github.com/mike-north/api-extractor-tools/pull/254) [`cf1f955`](https://github.com/mike-north/api-extractor-tools/commit/cf1f9550949682a553fa4ba61842644fe2516fb7) Thanks [@mike-north](https://github.com/mike-north)! - Publish a minimal public API. The default-exported plugin object, its `ApiExtractorEslintPlugin` and `PluginConfigs` types, and named `configs` and `meta` exports are now `@public`, so the package's public declaration file is no longer empty. The plugin's `configs` and `rules` are typed with ESLint's own types (`Linter.Config`, `ESLint.Plugin['rules']`), so the plugin can be passed to `defineConfig` and `plugins: { … }` without casts. The types import from `eslint`, which ships its own types from ESLint 9; ESLint 8 users need `@types/eslint@9`, because version 8 of those types gives `Linter.Config` the legacy eslintrc shape.

  Everything else, including the named `rules` export, the rule option types and the TSDoc helpers, stays `@alpha`.

## 0.2.1

### Patch Changes

- [#251](https://github.com/mike-north/api-extractor-tools/pull/251) [`4061aef`](https://github.com/mike-north/api-extractor-tools/commit/4061aefdc66b38c9ba0a3ea86596d09bc16ba677) Thanks [@mike-north](https://github.com/mike-north)! - Check only the declaration-file signature in the `forgotten-export` rule. Types used inside function bodies, typed variable and property initializers, static blocks, and private members are no longer reported. Type parameters that shadow a module-level name are ignored, and declarations inside functions no longer count as forgotten exports. For a function without a return type annotation, the rule checks the parts of its returned and yielded expressions that decide the inferred type, such as `as` assertions, object and array literals, and nested function signatures. Without type information it cannot follow a returned variable, so `const h: Hidden = …; return h` is left to API Extractor.

  `incompatible-release-tags` shares the walk, without the return-value inference: it now checks a private constructor parameter property and a private constructor's public parameter properties, and it no longer checks typed class property initializers, static blocks, or decorators.

## 0.2.0

1.0.1 was published by mistake and will be unpublished; 0.2.0 has the same code. 1.0.0 never reached npm.

### Minor Changes

- [#217](https://github.com/mike-north/api-extractor-tools/pull/217) [`7ed8f4c`](https://github.com/mike-north/api-extractor-tools/commit/7ed8f4cdae2d22e37e8e83a80854fdf6aa7bef33) Thanks [@mike-north](https://github.com/mike-north)! - Install `@typescript-eslint/utils` with the ESLint plugin so the package loads in production installs. The plugin now requires Node.js `^18.18.0 || ^20.9.0 || >=21.1.0` and ESLint `^8.57.0 || ^9.0.0`.

### Patch Changes

- [#246](https://github.com/mike-north/api-extractor-tools/pull/246) [`d8ed15c`](https://github.com/mike-north/api-extractor-tools/commit/d8ed15c89ceab30e6ca8d9191573fe3ce94f499b) Thanks [@mike-north](https://github.com/mike-north)! - Accept TypeScript 6.0 as a peer. The plugin now requires `@typescript-eslint/utils` `^8.58.0`, the first release that supports TypeScript `<6.1.0`.

- [#215](https://github.com/mike-north/api-extractor-tools/pull/215) [`12d1db1`](https://github.com/mike-north/api-extractor-tools/commit/12d1db16d9f03989564cb7ce1f91b3bcbe579413) Thanks [@mike-north](https://github.com/mike-north)! - Recognize source entry points in the `package-documentation` rule when `package.json` points to compiled files. Honor separate CommonJS, ESM, and declaration output directories, and resolve conditional and wildcard exports.

- [#223](https://github.com/mike-north/api-extractor-tools/pull/223) [`21ccd05`](https://github.com/mike-north/api-extractor-tools/commit/21ccd05b40461d8b3143cfa1825bf346efa24e1d) Thanks [@mike-north](https://github.com/mike-north)! - Restore each package's published TypeScript declarations when checking its API report after a cached build.

- [#245](https://github.com/mike-north/api-extractor-tools/pull/245) [`6dcfdd7`](https://github.com/mike-north/api-extractor-tools/commit/6dcfdd72e4777cfbb5365d6a0853158a8cf987e1) Thanks [@mike-north](https://github.com/mike-north)! - Report exported references in the `incompatible-release-tags` rule. The rule now reads the release tag of an exported declaration from its export statement, checks overloads and ambient functions, and follows `typeof` queries and `extends` and `implements` clauses. When the file is linted with type information, references resolve through the type checker, so tags of declarations imported from the same package's other source files count too. As in API Extractor, function bodies, typed variable initializers, and private members are not checked, and a member with its own release tag is checked at that tag. The rule no longer fails on files that another parser reads.

- [#245](https://github.com/mike-north/api-extractor-tools/pull/245) [`6dcfdd7`](https://github.com/mike-north/api-extractor-tools/commit/6dcfdd72e4777cfbb5365d6a0853158a8cf987e1) Thanks [@mike-north](https://github.com/mike-north)! - Publish type declarations that resolve for consumers. The rule types no longer import `@typescript-eslint/utils/dist/ts-eslint`, a path that package's exports map hides, so `import plugin from '@api-extractor-tools/eslint-plugin'` type-checks under `NodeNext` resolution without `skipLibCheck`.

  Export the `PluginConfigs` type that `ApiExtractorEslintPlugin` refers to, so the alpha declaration rollup is complete.

## 0.1.1

### Patch Changes

- [#209](https://github.com/mike-north/api-extractor-tools/pull/209) [`647e7a1`](https://github.com/mike-north/api-extractor-tools/commit/647e7a12bdf9753ec21256d376efe50706243cd9) Thanks [@mike-north](https://github.com/mike-north)! - Fix the CommonJS-to-ESM interop "double-default" issue so ESM consumers can
  access `configs`, `rules`, and `meta` directly from the default import.

## 0.1.0

### Minor Changes

- [#49](https://github.com/mike-north/api-extractor-tools/pull/49) [`f30c449`](https://github.com/mike-north/api-extractor-tools/commit/f30c449e69eb052722b15e38863ef23312523c6b) Thanks [@mike-north](https://github.com/mike-north)! - feat: add ESLint plugin for API Extractor authoring-time feedback

  New ESLint plugin providing authoring-time feedback aligned with API Extractor validations:
  - `api-extractor/missing-release-tag`: Detects exported symbols missing release tags (@public, @beta, @alpha, @internal)
  - `api-extractor/override-keyword`: Requires TypeScript `override` keyword when @override TSDoc tag is present
  - `api-extractor/package-documentation`: Ensures entry point files have @packageDocumentation comment

  Features:
  - Auto-discovery of api-extractor.json configuration
  - Severity levels read from API Extractor config
  - Sharable 'recommended' config for both flat and legacy ESLint formats
  - Auto-fix support for override-keyword rule

- [#204](https://github.com/mike-north/api-extractor-tools/pull/204) [`3accc97`](https://github.com/mike-north/api-extractor-tools/commit/3accc97733d1b21eb7bbbe82b122a347e9b5ea76) Thanks [@mike-north](https://github.com/mike-north)! - fix: enforce @packageDocumentation only on package barrel files

  The `package-documentation` rule now automatically detects whether a file is a package entry point by examining the nearest `package.json`. Barrel files are required to have the `@packageDocumentation` tag, and non-barrel files report an error if the tag is present. Previously the rule required the tag on every file regardless of whether it was an entry point.

### Patch Changes

- [#182](https://github.com/mike-north/api-extractor-tools/pull/182) [`d77d4d1`](https://github.com/mike-north/api-extractor-tools/commit/d77d4d1657641e16dc98736b88ece121c3d27563) Thanks [@mike-north](https://github.com/mike-north)! - Integrate declaration-file-normalizer into build pipelines and add comprehensive test coverage.

  **Test Coverage Improvements:**
  - Added comprehensive test suite for declaration-file-normalizer (64 tests total)
  - Improved coverage from 8.39% to 67.97%
  - Coverage breakdown:
    - index.ts: 96.77% statements, 92.3% branch coverage
    - normalizer.ts: 100% coverage
    - parser.ts: 86.56% statements, 66.66% branch coverage
    - writer.ts: 90.9% statements, 66.66% branch coverage
  - Added test suites for parser, writer, index orchestration, and CLI

  **Build Pipeline Integration:**
  - Integrated declaration-file-normalizer into build pipeline for all packages using API Extractor
  - Build flow is now: `tsc → declaration-file-normalizer → api-extractor`
  - This ensures stable union/intersection type ordering in API reports across builds

  **Configuration:**
  - Fixed vitest.config.mts to properly track index.ts coverage

## 0.1.0-alpha.2

### Minor Changes

- [#204](https://github.com/mike-north/api-extractor-tools/pull/204) [`3accc97`](https://github.com/mike-north/api-extractor-tools/commit/3accc97733d1b21eb7bbbe82b122a347e9b5ea76) Thanks [@mike-north](https://github.com/mike-north)! - fix: enforce @packageDocumentation only on package barrel files

  The `package-documentation` rule now automatically detects whether a file is a package entry point by examining the nearest `package.json`. Barrel files are required to have the `@packageDocumentation` tag, and non-barrel files report an error if the tag is present. Previously the rule required the tag on every file regardless of whether it was an entry point.

## 0.1.0-alpha.1

### Patch Changes

- [#182](https://github.com/mike-north/api-extractor-tools/pull/182) [`d77d4d1`](https://github.com/mike-north/api-extractor-tools/commit/d77d4d1657641e16dc98736b88ece121c3d27563) Thanks [@mike-north](https://github.com/mike-north)! - Integrate declaration-file-normalizer into build pipelines and add comprehensive test coverage.

  **Test Coverage Improvements:**
  - Added comprehensive test suite for declaration-file-normalizer (64 tests total)
  - Improved coverage from 8.39% to 67.97%
  - Coverage breakdown:
    - index.ts: 96.77% statements, 92.3% branch coverage
    - normalizer.ts: 100% coverage
    - parser.ts: 86.56% statements, 66.66% branch coverage
    - writer.ts: 90.9% statements, 66.66% branch coverage
  - Added test suites for parser, writer, index orchestration, and CLI

  **Build Pipeline Integration:**
  - Integrated declaration-file-normalizer into build pipeline for all packages using API Extractor
  - Build flow is now: `tsc → declaration-file-normalizer → api-extractor`
  - This ensures stable union/intersection type ordering in API reports across builds

  **Configuration:**
  - Fixed vitest.config.mts to properly track index.ts coverage

## 0.1.0-alpha.0

### Minor Changes

- [#49](https://github.com/mike-north/api-extractor-tools/pull/49) [`f30c449`](https://github.com/mike-north/api-extractor-tools/commit/f30c449e69eb052722b15e38863ef23312523c6b) Thanks [@mike-north](https://github.com/mike-north)! - feat: add ESLint plugin for API Extractor authoring-time feedback

  New ESLint plugin providing authoring-time feedback aligned with API Extractor validations:
  - `api-extractor/missing-release-tag`: Detects exported symbols missing release tags (@public, @beta, @alpha, @internal)
  - `api-extractor/override-keyword`: Requires TypeScript `override` keyword when @override TSDoc tag is present
  - `api-extractor/package-documentation`: Ensures entry point files have @packageDocumentation comment

  Features:
  - Auto-discovery of api-extractor.json configuration
  - Severity levels read from API Extractor config
  - Sharable 'recommended' config for both flat and legacy ESLint formats
  - Auto-fix support for override-keyword rule
