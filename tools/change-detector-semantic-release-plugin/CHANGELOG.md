# @api-extractor-tools/change-detector-semantic-release-plugin

## 0.2.0

### Minor Changes

- [#267](https://github.com/mike-north/api-extractor-tools/pull/267) [`dd7b122`](https://github.com/mike-north/api-extractor-tools/commit/dd7b122ab2d2f44d198ccf789c1adfe0ae3d84c5) Thanks [@mike-north](https://github.com/mike-north)! - Declare the common supported Node.js range for all packages.

### Patch Changes

- Updated dependencies [[`dd7b122`](https://github.com/mike-north/api-extractor-tools/commit/dd7b122ab2d2f44d198ccf789c1adfe0ae3d84c5), [`dd7b122`](https://github.com/mike-north/api-extractor-tools/commit/dd7b122ab2d2f44d198ccf789c1adfe0ae3d84c5)]:
  - @api-extractor-tools/changeset-change-detector@0.2.0
  - @api-extractor-tools/change-detector@0.2.0

## 0.1.1

### Patch Changes

- [#235](https://github.com/mike-north/api-extractor-tools/pull/235) [`ddca9ee`](https://github.com/mike-north/api-extractor-tools/commit/ddca9eeb0221717ba26e09bcc563f8f905ce7368) Thanks [@mike-north](https://github.com/mike-north)! - Render public API paths with GitHub-compatible delimiters and preserve the spelling of quoted aliases. Keep multiline names and explanations within their change entries.

- [#235](https://github.com/mike-north/api-extractor-tools/pull/235) [`ddca9ee`](https://github.com/mike-north/api-extractor-tools/commit/ddca9eeb0221717ba26e09bcc563f8f905ce7368) Thanks [@mike-north](https://github.com/mike-north)! - Keep public API paths distinct in Markdown reports and release notes when names contain backticks, HTML entities, or line breaks. Release notes also show each added export's public path alongside its signature.

- [#235](https://github.com/mike-north/api-extractor-tools/pull/235) [`ddca9ee`](https://github.com/mike-north/api-extractor-tools/commit/ddca9eeb0221717ba26e09bcc563f8f905ce7368) Thanks [@mike-north](https://github.com/mike-north)! - Preserve spaces in Markdown path labels that contain every supported backtick delimiter. Format backtick-heavy paths and change explanations with linear output size and bounded memory.

- [#224](https://github.com/mike-north/api-extractor-tools/pull/224) [`f95a7ec`](https://github.com/mike-north/api-extractor-tools/commit/f95a7ec71617ac4c2056d27c36786bacc1416448) Thanks [@mike-north](https://github.com/mike-north)! - Include changes to every namespace member in release recommendations and reports, including unexported declarations. Preserve descriptive TypeScript container signatures for processors and compare member changes separately from declaration headers. Heritage and type parameter comparisons ignore formatting and preserve literal types. When a declaration changes in several ways, classify each aspect under the selected policy and report the highest severity.

  Under the default policy, removing a private member has no release impact, removing a protected member is major, and adding a required interface member is major, including the first member and required call, construct, and index signatures. Optional interface member additions have no release impact. Adding the first runtime member to a namespace, switching between a field and an accessor, and retargeting a public alias to a different nominal declaration are major.

  JSON, text, and Markdown group visible rows by their own severity and preserve distinct public paths, including aliases with quoted names. Report duplicate edits to private namespace declarations once under their public alias, and distinguish shadowed local declarations from public aliases. At the nesting limit, summarize deeper changes at the closest displayed ancestor while keeping every change in report counts and semantic-release notes. Flattened changes retain all descendants regardless of the nesting limit. The demo counts changes displayed in the report, including forbidden changes as breaking, and distinguishes additions from modifications.

- [#223](https://github.com/mike-north/api-extractor-tools/pull/223) [`21ccd05`](https://github.com/mike-north/api-extractor-tools/commit/21ccd05b40461d8b3143cfa1825bf346efa24e1d) Thanks [@mike-north](https://github.com/mike-north)! - Restore each package's published TypeScript declarations when checking its API report after a cached build.

- [#220](https://github.com/mike-north/api-extractor-tools/pull/220) [`5eeffa9`](https://github.com/mike-north/api-extractor-tools/commit/5eeffa931d494845b887141e5ad3b0f9fa06f239) Thanks [@mike-north](https://github.com/mike-north)! - Resolve release baselines per package using reachable SemVer tags and read historical declarations from the Git repository root, including for relocated packages. Recognize CommonJS and ESM declaration filenames and surface invalid refs, missing declarations, and parse failures. Strict Changesets validation and changeset generation fail when an included package cannot be analyzed.

- [#221](https://github.com/mike-north/api-extractor-tools/pull/221) [`c0a4710`](https://github.com/mike-north/api-extractor-tools/commit/c0a47105c2758c17b81d6cc03114ec0e81f681b4) Thanks [@mike-north](https://github.com/mike-north)! - Detect removals from local export lists, including exports with a different public name, and report incompatible changes to exported type aliases as breaking.

  Recognize local default and type-only exports, resolve export lists in Windows-style declaration paths, and preserve array elements, union members, and object properties when comparing aliases.

- Updated dependencies [[`5eeffa9`](https://github.com/mike-north/api-extractor-tools/commit/5eeffa931d494845b887141e5ad3b0f9fa06f239), [`3b72c50`](https://github.com/mike-north/api-extractor-tools/commit/3b72c5064000152bb7f19210157a885139ca04b5), [`f95a7ec`](https://github.com/mike-north/api-extractor-tools/commit/f95a7ec71617ac4c2056d27c36786bacc1416448), [`21ccd05`](https://github.com/mike-north/api-extractor-tools/commit/21ccd05b40461d8b3143cfa1825bf346efa24e1d), [`5eeffa9`](https://github.com/mike-north/api-extractor-tools/commit/5eeffa931d494845b887141e5ad3b0f9fa06f239), [`c0a4710`](https://github.com/mike-north/api-extractor-tools/commit/c0a47105c2758c17b81d6cc03114ec0e81f681b4)]:
  - @api-extractor-tools/change-detector@0.1.1
  - @api-extractor-tools/changeset-change-detector@0.1.1

## 0.1.0

### Minor Changes

- [#34](https://github.com/mike-north/api-extractor-tools/pull/34) [`00418db`](https://github.com/mike-north/api-extractor-tools/commit/00418db84345097d5bbc050740be13db23df4be4) Thanks [@mike-north](https://github.com/mike-north)! - Add new change-detector-semantic-release-plugin package that validates and enhances semantic-release version bumping.

  This plugin integrates change-detector with semantic-release to ensure that commit-derived version bumps match actual API changes detected in TypeScript declaration files.

  Features:
  - Version bump validation: Fail releases if commits understate the required bump
  - Override mode: Use API analysis to determine version, ignoring commits
  - Advisory mode: Warn about mismatches but proceed with release
  - Enhanced release notes: Automatically add API change details to release notes
  - Smart baseline detection: Uses last release tag, main branch, or custom refs
  - Programmatic API for custom integrations

### Patch Changes

- [#52](https://github.com/mike-north/api-extractor-tools/pull/52) [`2c7a0c8`](https://github.com/mike-north/api-extractor-tools/commit/2c7a0c854604848c470ee25a08508cd06842ffb5) Thanks [@mike-north](https://github.com/mike-north)! - Add validation error when package.json has both `types` and `typings` fields. Using both is redundant and confusing - only `types` should be used (the `typings` field is deprecated).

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

- Updated dependencies [[`bcb2112`](https://github.com/mike-north/api-extractor-tools/commit/bcb21120121c462987b4414328ef876c3661a7cb), [`ded787a`](https://github.com/mike-north/api-extractor-tools/commit/ded787af71230fac2d050bc67407fbbcec3860c0), [`8a2d70a`](https://github.com/mike-north/api-extractor-tools/commit/8a2d70a9e2c42e70b0560e68e34c5cddde9204ba), [`d77d4d1`](https://github.com/mike-north/api-extractor-tools/commit/d77d4d1657641e16dc98736b88ece121c3d27563), [`79c856f`](https://github.com/mike-north/api-extractor-tools/commit/79c856f50c0fa1abb6ae2ace72b15f2ff4b3aed7), [`5d2eb2e`](https://github.com/mike-north/api-extractor-tools/commit/5d2eb2ed5a70beeda6503733e5b6e84ffa4f42c8), [`2cc315d`](https://github.com/mike-north/api-extractor-tools/commit/2cc315db1c494f802f8d6d56c30da4609f07c62b)]:
  - @api-extractor-tools/change-detector@0.1.0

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

- Updated dependencies [[`d77d4d1`](https://github.com/mike-north/api-extractor-tools/commit/d77d4d1657641e16dc98736b88ece121c3d27563)]:
  - @api-extractor-tools/change-detector@0.1.0-alpha.2

## 0.1.0-alpha.1

### Patch Changes

- Updated dependencies [[`5d2eb2e`](https://github.com/mike-north/api-extractor-tools/commit/5d2eb2ed5a70beeda6503733e5b6e84ffa4f42c8)]:
  - @api-extractor-tools/change-detector@0.1.0-alpha.1

## 0.1.0-alpha.0

### Minor Changes

- [#34](https://github.com/mike-north/api-extractor-tools/pull/34) [`00418db`](https://github.com/mike-north/api-extractor-tools/commit/00418db84345097d5bbc050740be13db23df4be4) Thanks [@mike-north](https://github.com/mike-north)! - Add new change-detector-semantic-release-plugin package that validates and enhances semantic-release version bumping.

  This plugin integrates change-detector with semantic-release to ensure that commit-derived version bumps match actual API changes detected in TypeScript declaration files.

  Features:
  - Version bump validation: Fail releases if commits understate the required bump
  - Override mode: Use API analysis to determine version, ignoring commits
  - Advisory mode: Warn about mismatches but proceed with release
  - Enhanced release notes: Automatically add API change details to release notes
  - Smart baseline detection: Uses last release tag, main branch, or custom refs
  - Programmatic API for custom integrations

### Patch Changes

- [#52](https://github.com/mike-north/api-extractor-tools/pull/52) [`2c7a0c8`](https://github.com/mike-north/api-extractor-tools/commit/2c7a0c854604848c470ee25a08508cd06842ffb5) Thanks [@mike-north](https://github.com/mike-north)! - Add validation error when package.json has both `types` and `typings` fields. Using both is redundant and confusing - only `types` should be used (the `typings` field is deprecated).

- Updated dependencies [[`bcb2112`](https://github.com/mike-north/api-extractor-tools/commit/bcb21120121c462987b4414328ef876c3661a7cb), [`ded787a`](https://github.com/mike-north/api-extractor-tools/commit/ded787af71230fac2d050bc67407fbbcec3860c0), [`8a2d70a`](https://github.com/mike-north/api-extractor-tools/commit/8a2d70a9e2c42e70b0560e68e34c5cddde9204ba), [`79c856f`](https://github.com/mike-north/api-extractor-tools/commit/79c856f50c0fa1abb6ae2ace72b15f2ff4b3aed7), [`2cc315d`](https://github.com/mike-north/api-extractor-tools/commit/2cc315db1c494f802f8d6d56c30da4609f07c62b)]:
  - @api-extractor-tools/change-detector@0.1.0-alpha.0
