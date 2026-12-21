# @api-extractor-tools/change-detector

## 0.2.0

### Minor Changes

- [#267](https://github.com/mike-north/api-extractor-tools/pull/267) [`dd7b122`](https://github.com/mike-north/api-extractor-tools/commit/dd7b122ab2d2f44d198ccf789c1adfe0ae3d84c5) Thanks [@mike-north](https://github.com/mike-north)! - Declare the common supported Node.js range for all packages.

### Patch Changes

- Updated dependencies [[`dd7b122`](https://github.com/mike-north/api-extractor-tools/commit/dd7b122ab2d2f44d198ccf789c1adfe0ae3d84c5), [`39be38b`](https://github.com/mike-north/api-extractor-tools/commit/39be38b6315c328f6076ae6285e2f5eadb8209a2)]:
  - @api-extractor-tools/change-detector-core@0.3.0
  - @api-extractor-tools/input-processor-typescript@0.2.0

## 0.1.1

### Patch Changes

- [#220](https://github.com/mike-north/api-extractor-tools/pull/220) [`5eeffa9`](https://github.com/mike-north/api-extractor-tools/commit/5eeffa931d494845b887141e5ad3b0f9fa06f239) Thanks [@mike-north](https://github.com/mike-north)! - Compare declarations exposed through local export lists by their public names. Add a `throwOnError` option to file comparisons so release tooling can fail on declaration parse errors.

- [#214](https://github.com/mike-north/api-extractor-tools/pull/214) [`3b72c50`](https://github.com/mike-north/api-extractor-tools/commit/3b72c5064000152bb7f19210157a885139ca04b5) Thanks [@mike-north](https://github.com/mike-north)! - Fail declaration comparisons when an input file is missing, unreadable, or cannot be parsed. The CLI reports the error on stderr and exits with status 1. Identical valid inputs still return a successful report with no changes.

  Changeset validation reports failed declaration comparisons as package errors.

- [#224](https://github.com/mike-north/api-extractor-tools/pull/224) [`f95a7ec`](https://github.com/mike-north/api-extractor-tools/commit/f95a7ec71617ac4c2056d27c36786bacc1416448) Thanks [@mike-north](https://github.com/mike-north)! - Include changes to every namespace member in release recommendations and reports, including unexported declarations. Preserve descriptive TypeScript container signatures for processors and compare member changes separately from declaration headers. Heritage and type parameter comparisons ignore formatting and preserve literal types. When a declaration changes in several ways, classify each aspect under the selected policy and report the highest severity.

  Under the default policy, removing a private member has no release impact, removing a protected member is major, and adding a required interface member is major, including the first member and required call, construct, and index signatures. Optional interface member additions have no release impact. Adding the first runtime member to a namespace, switching between a field and an accessor, and retargeting a public alias to a different nominal declaration are major.

  JSON, text, and Markdown group visible rows by their own severity and preserve distinct public paths, including aliases with quoted names. Report duplicate edits to private namespace declarations once under their public alias, and distinguish shadowed local declarations from public aliases. At the nesting limit, summarize deeper changes at the closest displayed ancestor while keeping every change in report counts and semantic-release notes. Flattened changes retain all descendants regardless of the nesting limit. The demo counts changes displayed in the report, including forbidden changes as breaking, and distinguishes additions from modifications.

- [#223](https://github.com/mike-north/api-extractor-tools/pull/223) [`21ccd05`](https://github.com/mike-north/api-extractor-tools/commit/21ccd05b40461d8b3143cfa1825bf346efa24e1d) Thanks [@mike-north](https://github.com/mike-north)! - Restore each package's published TypeScript declarations when checking its API report after a cached build.

- [#221](https://github.com/mike-north/api-extractor-tools/pull/221) [`c0a4710`](https://github.com/mike-north/api-extractor-tools/commit/c0a47105c2758c17b81d6cc03114ec0e81f681b4) Thanks [@mike-north](https://github.com/mike-north)! - Detect removals from local export lists, including exports with a different public name, and report incompatible changes to exported type aliases as breaking.

  Recognize local default and type-only exports, resolve export lists in Windows-style declaration paths, and preserve array elements, union members, and object properties when comparing aliases.

- Updated dependencies [[`ddca9ee`](https://github.com/mike-north/api-extractor-tools/commit/ddca9eeb0221717ba26e09bcc563f8f905ce7368), [`3a9f870`](https://github.com/mike-north/api-extractor-tools/commit/3a9f870c8b3beeddd525a85fc96ff133fd2f4d99), [`e52845f`](https://github.com/mike-north/api-extractor-tools/commit/e52845f12c390d3f86aa6cad14334e810b1a53d3), [`5eeffa9`](https://github.com/mike-north/api-extractor-tools/commit/5eeffa931d494845b887141e5ad3b0f9fa06f239), [`ddca9ee`](https://github.com/mike-north/api-extractor-tools/commit/ddca9eeb0221717ba26e09bcc563f8f905ce7368), [`ddca9ee`](https://github.com/mike-north/api-extractor-tools/commit/ddca9eeb0221717ba26e09bcc563f8f905ce7368), [`c242dc1`](https://github.com/mike-north/api-extractor-tools/commit/c242dc1cf6914f0106877ad2462b2e36ee96cded), [`2774659`](https://github.com/mike-north/api-extractor-tools/commit/2774659a5a841d0da4325a65bb24ca4a77516a51), [`1779355`](https://github.com/mike-north/api-extractor-tools/commit/177935515de6ce70f277a8eadcf8a4a272ef643b), [`121ecf1`](https://github.com/mike-north/api-extractor-tools/commit/121ecf1ef95b005e815600072afe01202f963ebc), [`f95a7ec`](https://github.com/mike-north/api-extractor-tools/commit/f95a7ec71617ac4c2056d27c36786bacc1416448), [`42f528b`](https://github.com/mike-north/api-extractor-tools/commit/42f528b9a29d0d992dbebce5adb1bf786d8bf0e8), [`6f7422d`](https://github.com/mike-north/api-extractor-tools/commit/6f7422dd545b7b5f999a0f641ad781f9819cfbfc), [`279b65d`](https://github.com/mike-north/api-extractor-tools/commit/279b65d3d96f1c0df37fd2d064e0c80219cd3f6b), [`7dd509e`](https://github.com/mike-north/api-extractor-tools/commit/7dd509e95a6149fdf549598bd1f561b6e382bee0), [`c0a4710`](https://github.com/mike-north/api-extractor-tools/commit/c0a47105c2758c17b81d6cc03114ec0e81f681b4), [`e8bfe92`](https://github.com/mike-north/api-extractor-tools/commit/e8bfe9234a71d3ac55cb48036bc55e4a35d4c70c)]:
  - @api-extractor-tools/change-detector-core@0.2.0
  - @api-extractor-tools/input-processor-typescript@0.1.1

## 0.1.0

### Minor Changes

- [#40](https://github.com/mike-north/api-extractor-tools/pull/40) [`bcb2112`](https://github.com/mike-north/api-extractor-tools/commit/bcb21120121c462987b4414328ef876c3661a7cb) Thanks [@mike-north](https://github.com/mike-north)! - Add isomorphic change-detector-core package for browser compatibility
  - Extract core comparison logic from change-detector into new change-detector-core package
  - change-detector-core works in both Node.js and browser environments (no fs dependency)
  - change-detector now delegates to change-detector-core for all comparison logic
  - Provides string-based API for in-memory TypeScript parsing and comparison
  - Includes comprehensive test suite (288 tests) covering all change detection scenarios
  - Consolidate change-detector tests to focus on file-based API and CLI (37 tests)

- [#24](https://github.com/mike-north/api-extractor-tools/pull/24) [`ded787a`](https://github.com/mike-north/api-extractor-tools/commit/ded787af71230fac2d050bc67407fbbcec3860c0) Thanks [@mike-north](https://github.com/mike-north)! - Added detection for parameter order changes when types are identical.

  When function parameters with the same types are reordered (e.g., `setSize(width, height)` → `setSize(height, width)`), this is now correctly detected as a breaking change. Previously, these changes went undetected because the normalized type signatures were identical.

  The detection uses a generic approach based on:
  - Exact name matching at different positions (high confidence)
  - Edit distance / similarity scoring to distinguish benign renames from reordering (medium confidence)
  - Cross-position matching where new names resemble old names from other positions

  The analysis provides rich, actionable feedback including:
  - Confidence levels (high/medium/low)
  - Per-position similarity scores and interpretations
  - Human-readable summaries describing what was detected

  New exports: `ParameterInfo`, `ParameterPositionAnalysis`, `ParameterOrderAnalysis`, `ReorderingConfidence`, `extractParameterInfo`, `detectParameterReordering`, `editDistance`, `nameSimilarity`, `interpretNameChange`

- [#98](https://github.com/mike-north/api-extractor-tools/pull/98) [`5d2eb2e`](https://github.com/mike-north/api-extractor-tools/commit/5d2eb2ed5a70beeda6503733e5b6e84ffa4f42c8) Thanks [@mike-north](https://github.com/mike-north)! - Migrate TypeScript input processor to unified plugin format

  **@api-extractor-tools/input-processor-typescript:**
  - Migrated from legacy `InputProcessorPlugin` to unified `ChangeDetectorPlugin` interface
  - Added `change-detector:plugin` keyword to package.json for plugin discovery
  - Kept `change-detector:input-processor-plugin` keyword for backward compatibility
  - Added `legacyPlugin` export for backward compatibility (deprecated)
  - Added comprehensive tests for unified plugin format including registry integration

  **@api-extractor-tools/change-detector:**
  - Added `@api-extractor-tools/input-processor-typescript` as a dependency for batteries-included TypeScript support
  - Re-exported `typescriptPlugin` for convenient access to the TypeScript input processor

  This completes the migration of the TypeScript input processor to the unified plugin architecture (Issue #88).

### Patch Changes

- [#26](https://github.com/mike-north/api-extractor-tools/pull/26) [`8a2d70a`](https://github.com/mike-north/api-extractor-tools/commit/8a2d70a9e2c42e70b0560e68e34c5cddde9204ba) Thanks [@mike-north](https://github.com/mike-north)! - Fixed angle bracket tracking in optional parameter detection to properly handle generic types.

  The `stripTopLevelParamOptionalMarkers` function now:
  - Tracks angle brackets at all nesting depths (not just outside parentheses), correctly handling generic types in parameter lists like `Array<string>`
  - Checks `angleDepth === 0` before identifying optional markers, preventing incorrect stripping of `?` operators from conditional types like `<T extends Foo ? Bar : Baz>`

  This improves accuracy when detecting optional parameter changes in functions with complex generic type signatures.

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

- [#25](https://github.com/mike-north/api-extractor-tools/pull/25) [`79c856f`](https://github.com/mike-north/api-extractor-tools/commit/79c856f50c0fa1abb6ae2ace72b15f2ff4b3aed7) Thanks [@mike-north](https://github.com/mike-north)! - Classify required→optional parameter changes as non-breaking and add workspace scripts for Vitest changed-tests.

- [#32](https://github.com/mike-north/api-extractor-tools/pull/32) [`2cc315d`](https://github.com/mike-north/api-extractor-tools/commit/2cc315db1c494f802f8d6d56c30da4609f07c62b) Thanks [@mike-north](https://github.com/mike-north)! - Downgrade TypeScript dependency from ^5.9.3 to 5.8.3 for compatibility

- Updated dependencies [[`bcb2112`](https://github.com/mike-north/api-extractor-tools/commit/bcb21120121c462987b4414328ef876c3661a7cb), [`3631193`](https://github.com/mike-north/api-extractor-tools/commit/3631193c60fc8a3fc61495f984c7ac40f97ed5f4), [`c57752d`](https://github.com/mike-north/api-extractor-tools/commit/c57752dfd5c5577909062588ee4b39bd68dc19dd), [`c57752d`](https://github.com/mike-north/api-extractor-tools/commit/c57752dfd5c5577909062588ee4b39bd68dc19dd), [`4d9dcb4`](https://github.com/mike-north/api-extractor-tools/commit/4d9dcb498d68e101222373316f93d8af8b0e61cb), [`754226c`](https://github.com/mike-north/api-extractor-tools/commit/754226cfaab348c1cf958f36bca730c1ea0389d7), [`652b3f0`](https://github.com/mike-north/api-extractor-tools/commit/652b3f0aa6687f2ee0cd5a2e182ed05763835da6), [`adaff6e`](https://github.com/mike-north/api-extractor-tools/commit/adaff6ed078dbb6b699ff7147e8f4fd23dddebe5), [`ae6a0b9`](https://github.com/mike-north/api-extractor-tools/commit/ae6a0b9043f980e16d28f64dd23ef5e005160488), [`db22164`](https://github.com/mike-north/api-extractor-tools/commit/db221647a1fb88a3464a85fa7890a9b516eee819), [`49c7df9`](https://github.com/mike-north/api-extractor-tools/commit/49c7df990060b5c5a3a294c14f380d5f46fd25ba), [`c57752d`](https://github.com/mike-north/api-extractor-tools/commit/c57752dfd5c5577909062588ee4b39bd68dc19dd), [`c57752d`](https://github.com/mike-north/api-extractor-tools/commit/c57752dfd5c5577909062588ee4b39bd68dc19dd), [`5d2eb2e`](https://github.com/mike-north/api-extractor-tools/commit/5d2eb2ed5a70beeda6503733e5b6e84ffa4f42c8), [`adcb203`](https://github.com/mike-north/api-extractor-tools/commit/adcb2034837b7695b7dffa3966c2a7482ef4e1d9)]:
  - @api-extractor-tools/change-detector-core@0.1.0
  - @api-extractor-tools/input-processor-typescript@0.1.0

## 0.1.0-alpha.2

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

- Updated dependencies [[`c57752d`](https://github.com/mike-north/api-extractor-tools/commit/c57752dfd5c5577909062588ee4b39bd68dc19dd), [`c57752d`](https://github.com/mike-north/api-extractor-tools/commit/c57752dfd5c5577909062588ee4b39bd68dc19dd), [`c57752d`](https://github.com/mike-north/api-extractor-tools/commit/c57752dfd5c5577909062588ee4b39bd68dc19dd), [`c57752d`](https://github.com/mike-north/api-extractor-tools/commit/c57752dfd5c5577909062588ee4b39bd68dc19dd)]:
  - @api-extractor-tools/change-detector-core@0.1.0-alpha.2
  - @api-extractor-tools/input-processor-typescript@0.1.0-alpha.2

## 0.1.0-alpha.1

### Minor Changes

- [#98](https://github.com/mike-north/api-extractor-tools/pull/98) [`5d2eb2e`](https://github.com/mike-north/api-extractor-tools/commit/5d2eb2ed5a70beeda6503733e5b6e84ffa4f42c8) Thanks [@mike-north](https://github.com/mike-north)! - Migrate TypeScript input processor to unified plugin format

  **@api-extractor-tools/input-processor-typescript:**
  - Migrated from legacy `InputProcessorPlugin` to unified `ChangeDetectorPlugin` interface
  - Added `change-detector:plugin` keyword to package.json for plugin discovery
  - Kept `change-detector:input-processor-plugin` keyword for backward compatibility
  - Added `legacyPlugin` export for backward compatibility (deprecated)
  - Added comprehensive tests for unified plugin format including registry integration

  **@api-extractor-tools/change-detector:**
  - Added `@api-extractor-tools/input-processor-typescript` as a dependency for batteries-included TypeScript support
  - Re-exported `typescriptPlugin` for convenient access to the TypeScript input processor

  This completes the migration of the TypeScript input processor to the unified plugin architecture (Issue #88).

### Patch Changes

- Updated dependencies [[`3631193`](https://github.com/mike-north/api-extractor-tools/commit/3631193c60fc8a3fc61495f984c7ac40f97ed5f4), [`4d9dcb4`](https://github.com/mike-north/api-extractor-tools/commit/4d9dcb498d68e101222373316f93d8af8b0e61cb), [`754226c`](https://github.com/mike-north/api-extractor-tools/commit/754226cfaab348c1cf958f36bca730c1ea0389d7), [`652b3f0`](https://github.com/mike-north/api-extractor-tools/commit/652b3f0aa6687f2ee0cd5a2e182ed05763835da6), [`adaff6e`](https://github.com/mike-north/api-extractor-tools/commit/adaff6ed078dbb6b699ff7147e8f4fd23dddebe5), [`ae6a0b9`](https://github.com/mike-north/api-extractor-tools/commit/ae6a0b9043f980e16d28f64dd23ef5e005160488), [`db22164`](https://github.com/mike-north/api-extractor-tools/commit/db221647a1fb88a3464a85fa7890a9b516eee819), [`49c7df9`](https://github.com/mike-north/api-extractor-tools/commit/49c7df990060b5c5a3a294c14f380d5f46fd25ba), [`5d2eb2e`](https://github.com/mike-north/api-extractor-tools/commit/5d2eb2ed5a70beeda6503733e5b6e84ffa4f42c8), [`adcb203`](https://github.com/mike-north/api-extractor-tools/commit/adcb2034837b7695b7dffa3966c2a7482ef4e1d9)]:
  - @api-extractor-tools/change-detector-core@0.1.0-alpha.1
  - @api-extractor-tools/input-processor-typescript@0.1.0-alpha.1

## 0.1.0-alpha.0

### Minor Changes

- [#40](https://github.com/mike-north/api-extractor-tools/pull/40) [`bcb2112`](https://github.com/mike-north/api-extractor-tools/commit/bcb21120121c462987b4414328ef876c3661a7cb) Thanks [@mike-north](https://github.com/mike-north)! - Add isomorphic change-detector-core package for browser compatibility
  - Extract core comparison logic from change-detector into new change-detector-core package
  - change-detector-core works in both Node.js and browser environments (no fs dependency)
  - change-detector now delegates to change-detector-core for all comparison logic
  - Provides string-based API for in-memory TypeScript parsing and comparison
  - Includes comprehensive test suite (288 tests) covering all change detection scenarios
  - Consolidate change-detector tests to focus on file-based API and CLI (37 tests)

- [#24](https://github.com/mike-north/api-extractor-tools/pull/24) [`ded787a`](https://github.com/mike-north/api-extractor-tools/commit/ded787af71230fac2d050bc67407fbbcec3860c0) Thanks [@mike-north](https://github.com/mike-north)! - Added detection for parameter order changes when types are identical.

  When function parameters with the same types are reordered (e.g., `setSize(width, height)` → `setSize(height, width)`), this is now correctly detected as a breaking change. Previously, these changes went undetected because the normalized type signatures were identical.

  The detection uses a generic approach based on:
  - Exact name matching at different positions (high confidence)
  - Edit distance / similarity scoring to distinguish benign renames from reordering (medium confidence)
  - Cross-position matching where new names resemble old names from other positions

  The analysis provides rich, actionable feedback including:
  - Confidence levels (high/medium/low)
  - Per-position similarity scores and interpretations
  - Human-readable summaries describing what was detected

  New exports: `ParameterInfo`, `ParameterPositionAnalysis`, `ParameterOrderAnalysis`, `ReorderingConfidence`, `extractParameterInfo`, `detectParameterReordering`, `editDistance`, `nameSimilarity`, `interpretNameChange`

### Patch Changes

- [#26](https://github.com/mike-north/api-extractor-tools/pull/26) [`8a2d70a`](https://github.com/mike-north/api-extractor-tools/commit/8a2d70a9e2c42e70b0560e68e34c5cddde9204ba) Thanks [@mike-north](https://github.com/mike-north)! - Fixed angle bracket tracking in optional parameter detection to properly handle generic types.

  The `stripTopLevelParamOptionalMarkers` function now:
  - Tracks angle brackets at all nesting depths (not just outside parentheses), correctly handling generic types in parameter lists like `Array<string>`
  - Checks `angleDepth === 0` before identifying optional markers, preventing incorrect stripping of `?` operators from conditional types like `<T extends Foo ? Bar : Baz>`

  This improves accuracy when detecting optional parameter changes in functions with complex generic type signatures.

- [#25](https://github.com/mike-north/api-extractor-tools/pull/25) [`79c856f`](https://github.com/mike-north/api-extractor-tools/commit/79c856f50c0fa1abb6ae2ace72b15f2ff4b3aed7) Thanks [@mike-north](https://github.com/mike-north)! - Classify required→optional parameter changes as non-breaking and add workspace scripts for Vitest changed-tests.

- [#32](https://github.com/mike-north/api-extractor-tools/pull/32) [`2cc315d`](https://github.com/mike-north/api-extractor-tools/commit/2cc315db1c494f802f8d6d56c30da4609f07c62b) Thanks [@mike-north](https://github.com/mike-north)! - Downgrade TypeScript dependency from ^5.9.3 to 5.8.3 for compatibility

- Updated dependencies [[`bcb2112`](https://github.com/mike-north/api-extractor-tools/commit/bcb21120121c462987b4414328ef876c3661a7cb)]:
  - @api-extractor-tools/change-detector-core@0.1.0-alpha.0
