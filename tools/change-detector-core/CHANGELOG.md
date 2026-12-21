# @api-extractor-tools/change-detector-core

## 0.3.0

### Minor Changes

- [#267](https://github.com/mike-north/api-extractor-tools/pull/267) [`dd7b122`](https://github.com/mike-north/api-extractor-tools/commit/dd7b122ab2d2f44d198ccf789c1adfe0ae3d84c5) Thanks [@mike-north](https://github.com/mike-north)! - Declare the common supported Node.js range for all packages.

## 0.2.0

### Minor Changes

- [#233](https://github.com/mike-north/api-extractor-tools/pull/233) [`c242dc1`](https://github.com/mike-north/api-extractor-tools/commit/c242dc1cf6914f0106877ad2462b2e36ee96cded) Thanks [@mike-north](https://github.com/mike-north)! - Detect removals of static and instance class members that share a name, and detect removed overloads in methods, constructors, callable interfaces, and functions. Recommend a major release when overload order changes because TypeScript consumers can observe declaration order.

  Preserve duplicate overloads, predicate targets, and implicit return types during comparison. Resolve literal member keys consistently and distinguish static and instance members in reports. Same-name additions and moves retain their compatibility impact for subclasses.

  Resolve computed unique-symbol keys through TypeScript. Renaming a private alias preserves the member, and retargeting it to a different unique symbol reports the removal of the original member.

  Report paths now distinguish static and instance members, so paths for static members differ from earlier releases.

- [#234](https://github.com/mike-north/api-extractor-tools/pull/234) [`2774659`](https://github.com/mike-north/api-extractor-tools/commit/2774659a5a841d0da4325a65bb24ca4a77516a51) Thanks [@mike-north](https://github.com/mike-north)! - Detect breaking member removals in anonymous default classes, dotted and merged namespaces, and declarations exposed through CommonJS `export =` assignments.

  Resolve merged namespace declarations by TypeScript symbol and report CommonJS namespace members under their public aliases.

  Handle deep chains of private types referenced by public declarations without overflowing the call stack.

  Members exposed through `export =` are now reported under the path importers use, so their report paths differ from earlier releases.

### Patch Changes

- [#235](https://github.com/mike-north/api-extractor-tools/pull/235) [`ddca9ee`](https://github.com/mike-north/api-extractor-tools/commit/ddca9eeb0221717ba26e09bcc563f8f905ce7368) Thanks [@mike-north](https://github.com/mike-north)! - Render public API paths with GitHub-compatible delimiters and preserve the spelling of quoted aliases. Keep multiline names and explanations within their change entries.

- [#239](https://github.com/mike-north/api-extractor-tools/pull/239) [`3a9f870`](https://github.com/mike-north/api-extractor-tools/commit/3a9f870c8b3beeddd525a85fc96ff133fd2f4d99) Thanks [@mike-north](https://github.com/mike-north)! - Discover public API changes exposed through merged namespace aliases, private return types, and quoted ambient modules. Private interfaces exposed through literal indexed access types now compare only the selected member paths.

- [#238](https://github.com/mike-north/api-extractor-tools/pull/238) [`e52845f`](https://github.com/mike-north/api-extractor-tools/commit/e52845f12c390d3f86aa6cad14334e810b1a53d3) Thanks [@mike-north](https://github.com/mike-north)! - Ignore private binding names and unreachable implementation details while preserving changes to the public symbols they resolve to.

- [#220](https://github.com/mike-north/api-extractor-tools/pull/220) [`5eeffa9`](https://github.com/mike-north/api-extractor-tools/commit/5eeffa931d494845b887141e5ad3b0f9fa06f239) Thanks [@mike-north](https://github.com/mike-north)! - Compare declarations exposed through local export lists by their public names. Add a `throwOnError` option to file comparisons so release tooling can fail on declaration parse errors.

- [#235](https://github.com/mike-north/api-extractor-tools/pull/235) [`ddca9ee`](https://github.com/mike-north/api-extractor-tools/commit/ddca9eeb0221717ba26e09bcc563f8f905ce7368) Thanks [@mike-north](https://github.com/mike-north)! - Keep public API paths distinct in Markdown reports and release notes when names contain backticks, HTML entities, or line breaks. Release notes also show each added export's public path alongside its signature.

- [#235](https://github.com/mike-north/api-extractor-tools/pull/235) [`ddca9ee`](https://github.com/mike-north/api-extractor-tools/commit/ddca9eeb0221717ba26e09bcc563f8f905ce7368) Thanks [@mike-north](https://github.com/mike-north)! - Preserve spaces in Markdown path labels that contain every supported backtick delimiter. Format backtick-heavy paths and change explanations with linear output size and bounded memory.

- [#219](https://github.com/mike-north/api-extractor-tools/pull/219) [`1779355`](https://github.com/mike-north/api-extractor-tools/commit/177935515de6ce70f277a8eadcf8a4a272ef643b) Thanks [@mike-north](https://github.com/mike-north)! - Update the quick start to use `analyzeChanges`, `createASTComparisonReport`, and the current report formatters. Show how to run the examples in Node.js and bundle them for browsers with Vite.

- [#226](https://github.com/mike-north/api-extractor-tools/pull/226) [`121ecf1`](https://github.com/mike-north/api-extractor-tools/commit/121ecf1ef95b005e815600072afe01202f963ebc) Thanks [@mike-north](https://github.com/mike-north)! - Fix native Node.js ESM imports for change-detector-core and its subpaths,
  the TypeScript and Protobuf input processors, and the JSON Schema and
  OpenAPI plugins. Plugin discovery loads the matching entry point in Node.js.
  The extractor-lib ESM entry point supports running extractions with either a
  supplied or installed TypeScript compiler. Extractor-lib also ships declarations
  for its CommonJS entry point. Processor builds preserve prerelease versions in
  both module formats.

- [#224](https://github.com/mike-north/api-extractor-tools/pull/224) [`f95a7ec`](https://github.com/mike-north/api-extractor-tools/commit/f95a7ec71617ac4c2056d27c36786bacc1416448) Thanks [@mike-north](https://github.com/mike-north)! - Include changes to every namespace member in release recommendations and reports, including unexported declarations. Preserve descriptive TypeScript container signatures for processors and compare member changes separately from declaration headers. Heritage and type parameter comparisons ignore formatting and preserve literal types. When a declaration changes in several ways, classify each aspect under the selected policy and report the highest severity.

  Under the default policy, removing a private member has no release impact, removing a protected member is major, and adding a required interface member is major, including the first member and required call, construct, and index signatures. Optional interface member additions have no release impact. Adding the first runtime member to a namespace, switching between a field and an accessor, and retargeting a public alias to a different nominal declaration are major.

  JSON, text, and Markdown group visible rows by their own severity and preserve distinct public paths, including aliases with quoted names. Report duplicate edits to private namespace declarations once under their public alias, and distinguish shadowed local declarations from public aliases. At the nesting limit, summarize deeper changes at the closest displayed ancestor while keeping every change in report counts and semantic-release notes. Flattened changes retain all descendants regardless of the nesting limit. The demo counts changes displayed in the report, including forbidden changes as breaking, and distinguishes additions from modifications.

- [#237](https://github.com/mike-north/api-extractor-tools/pull/237) [`42f528b`](https://github.com/mike-north/api-extractor-tools/commit/42f528b9a29d0d992dbebce5adb1bf786d8bf0e8) Thanks [@mike-north](https://github.com/mike-north)! - Treat equivalent member name spellings, implicit and explicit public visibility,
  and whitespace in callable types as unchanged when comparing TypeScript APIs.
  Preserve breaking changes to parameter annotations, overload order, and property
  types when their declarations also contain spelling edits.
  Keep the original comparison when a computed member name depends on an
  expression other than a string or number literal.
  Require the full declaration and its resolved member types to agree before
  treating an edit as spelling-only. Use the original comparison for declarations
  with other changes.

- [#243](https://github.com/mike-north/api-extractor-tools/pull/243) [`6f7422d`](https://github.com/mike-north/api-extractor-tools/commit/6f7422dd545b7b5f999a0f641ad781f9819cfbfc) Thanks [@mike-north](https://github.com/mike-north)! - Recommend a major release when an exported class gains a required instance property or an abstract member.

- [#241](https://github.com/mike-north/api-extractor-tools/pull/241) [`279b65d`](https://github.com/mike-north/api-extractor-tools/commit/279b65d3d96f1c0df37fd2d064e0c80219cd3f6b) Thanks [@mike-north](https://github.com/mike-north)! - Classify widening readable value types, adding readonly properties, and changing namespace variables from let to const as breaking changes.

- [#242](https://github.com/mike-north/api-extractor-tools/pull/242) [`7dd509e`](https://github.com/mike-north/api-extractor-tools/commit/7dd509e95a6149fdf549598bd1f561b6e382bee0) Thanks [@mike-north](https://github.com/mike-north)! - Classify generic defaults, required type parameters, and variance changes from their effective TypeScript behavior.

- [#221](https://github.com/mike-north/api-extractor-tools/pull/221) [`c0a4710`](https://github.com/mike-north/api-extractor-tools/commit/c0a47105c2758c17b81d6cc03114ec0e81f681b4) Thanks [@mike-north](https://github.com/mike-north)! - Detect removals from local export lists, including exports with a different public name, and report incompatible changes to exported type aliases as breaking.

  Recognize local default and type-only exports, resolve export lists in Windows-style declaration paths, and preserve array elements, union members, and object properties when comparing aliases.

- [#225](https://github.com/mike-north/api-extractor-tools/pull/225) [`e8bfe92`](https://github.com/mike-north/api-extractor-tools/commit/e8bfe9234a71d3ac55cb48036bc55e4a35d4c70c) Thanks [@mike-north](https://github.com/mike-north)! - Reject malformed plugin capabilities before updating registry lookups and report the invalid field. Keep the existing plugin registered if a replacement fails and remove the original extension and format entries on a successful replacement.

## 0.1.0

### Minor Changes

- [#40](https://github.com/mike-north/api-extractor-tools/pull/40) [`bcb2112`](https://github.com/mike-north/api-extractor-tools/commit/bcb21120121c462987b4414328ef876c3661a7cb) Thanks [@mike-north](https://github.com/mike-north)! - Add isomorphic change-detector-core package for browser compatibility
  - Extract core comparison logic from change-detector into new change-detector-core package
  - change-detector-core works in both Node.js and browser environments (no fs dependency)
  - change-detector now delegates to change-detector-core for all comparison logic
  - Provides string-based API for in-memory TypeScript parsing and comparison
  - Includes comprehensive test suite (288 tests) covering all change detection scenarios
  - Consolidate change-detector tests to focus on file-based API and CLI (37 tests)

- [#80](https://github.com/mike-north/api-extractor-tools/pull/80) [`3631193`](https://github.com/mike-north/api-extractor-tools/commit/3631193c60fc8a3fc61495f984c7ac40f97ed5f4) Thanks [@copilot-swe-agent](https://github.com/apps/copilot-swe-agent)! - Add input processor plugin system and refactor TypeScript processing

  **Key Changes:**
  - Define plugin architecture with `InputProcessor` and `InputProcessorPlugin` interfaces in change-detector-core
  - Create `@api-extractor-tools/input-processor-typescript` package implementing the plugin interface
  - Document architectural decision to use `Map<string, ExportedSymbol>` as intermediate representation
  - Add comprehensive plugin development documentation

  **Architecture:**
  - Plugins convert various input formats (TypeScript, GraphQL, OpenAPI, etc.) into normalized `Map<string, ExportedSymbol>` representation
  - Plugin discovery via `package.json` keyword `"change-detector:input-processor-plugin"`
  - Isomorphic design enforced via TypeScript types (works in browser and Node.js)
  - TypeScript plugin extracts parsing logic into reusable plugin package

  **Benefits:**
  - Extensible architecture supports future input formats
  - Easy for plugin authors to implement custom processors
  - Type-safe plugin interface with strong TypeScript support
  - Maintains backward compatibility with existing APIs

  **Documentation:**
  - [PLUGIN_ARCHITECTURE.md](tools/change-detector-core/PLUGIN_ARCHITECTURE.md) - Architectural decisions and rationale
  - [PLUGIN_DEVELOPMENT.md](tools/change-detector-core/PLUGIN_DEVELOPMENT.md) - Plugin development guide
  - Updated DEVELOPMENT.md with plugin development section

- [#172](https://github.com/mike-north/api-extractor-tools/pull/172) [`c57752d`](https://github.com/mike-north/api-extractor-tools/commit/c57752dfd5c5577909062588ee4b39bd68dc19dd) Thanks [@mike-north](https://github.com/mike-north)! - feat: complete bidirectional transformation pipeline with Pattern Decompiler and Intent Synthesizer

  Implements Package 4 (Pattern Decompiler) and Package 5 (Intent Synthesizer) of the 8-package Progressive DSL System, completing the bidirectional transformation pipeline that enables seamless conversion between all three DSL representation levels.

  **Pattern Decompiler (Package 4)**:
  - Reverse-compiles dimensional rules back into pattern template representations
  - Provides confidence scoring for decompilation accuracy and reliability
  - Handles complex dimensional rule structures with multiple constraints
  - Enables round-trip transformation validation between pattern and dimensional levels

  **Intent Synthesizer (Package 5)**:
  - Synthesizes natural language intent expressions from pattern rules
  - Generates human-readable descriptions of complex rule logic
  - Supports multiple verbosity levels for different use cases
  - Maintains semantic accuracy while improving readability

  **Bidirectional Pipeline Completion**:
  - Full transformation support: Intent ↔ Pattern ↔ Dimensional
  - Confidence-based validation for transformation reliability
  - Comprehensive test coverage for all transformation paths
  - Demo examples showcasing real-world usage scenarios

  This implementation enables users to work at any DSL level while maintaining full interoperability, providing maximum flexibility for rule authoring and system integration.

- [#63](https://github.com/mike-north/api-extractor-tools/pull/63) [`652b3f0`](https://github.com/mike-north/api-extractor-tools/commit/652b3f0aa6687f2ee0cd5a2e182ed05763835da6) Thanks [@mike-north](https://github.com/mike-north)! - Add support for pluggable versioning policies.

  This change refactors the core change detection logic to separate API analysis from versioning policy application. This allows consumers to define custom policies for what constitutes a major, minor, or patch change.

  New features:
  - `VersioningPolicy` interface for custom classification logic.
  - `AnalyzedChange` type for raw change data before policy application.
  - `compareDeclarations` now accepts an optional `policy` parameter.
  - Exported `defaultPolicy` matching strict semantic versioning (existing behavior).

- [#95](https://github.com/mike-north/api-extractor-tools/pull/95) [`adaff6e`](https://github.com/mike-north/api-extractor-tools/commit/adaff6ed078dbb6b699ff7147e8f4fd23dddebe5) Thanks [@mike-north](https://github.com/mike-north)! - Add plugin discovery for Node.js environments

  This adds the ability to automatically discover change-detector plugins from node_modules directories:
  - `discoverPlugins()` - Scans for, loads, validates, and normalizes plugin packages
  - `scanForPlugins()` - Scans for plugin packages without loading them (faster for listing)

  Features:
  - Discovers packages by npm keyword (`change-detector:plugin`)
  - Supports legacy input processor plugins (`change-detector:input-processor-plugin`)
  - Automatically normalizes legacy plugins to the unified format
  - Handles scoped packages (@org/package)
  - Supports multiple search paths for monorepo setups
  - Validates plugins after loading (configurable)
  - Comprehensive error handling with detailed error messages

  Note: These functions require Node.js and will throw an error if called in browser environments.

- [#96](https://github.com/mike-north/api-extractor-tools/pull/96) [`db22164`](https://github.com/mike-north/api-extractor-tools/commit/db221647a1fb88a3464a85fa7890a9b516eee819) Thanks [@mike-north](https://github.com/mike-north)! - Add plugin registry for indexing and retrieving plugin capabilities

  This adds a central registry for managing change-detector plugins:
  - `createPluginRegistry()` - Creates a new registry instance
  - `register(plugin)` - Registers a plugin and indexes its capabilities
  - `unregister(pluginId)` - Removes a plugin and its capabilities
  - `getInputProcessor(id)` - Lookup by fully-qualified or shorthand ID
  - `getPolicy(id)` - Lookup policy by ID
  - `getReporter(id)` - Lookup reporter by ID
  - `getValidator(id)` - Lookup validator by ID
  - `findInputProcessorsForExtension(ext)` - Find processors by file extension
  - `findReportersForFormat(format)` - Find reporters by output format
  - `listInputProcessors()` / `listPolicies()` / `listReporters()` / `listValidators()` - List all capabilities

  Features:
  - Fully-qualified IDs: `pluginId:capabilityId` (e.g., `typescript:default`)
  - Shorthand resolution: `typescript` resolves to `typescript:default` when unambiguous
  - ID conflict handling with warnings (first-registered wins, force option available)
  - Case-insensitive extension and format lookups

- [#94](https://github.com/mike-north/api-extractor-tools/pull/94) [`49c7df9`](https://github.com/mike-north/api-extractor-tools/commit/49c7df990060b5c5a3a294c14f380d5f46fd25ba) Thanks [@mike-north](https://github.com/mike-north)! - Add plugin validation utilities for verifying plugin structure and metadata.

  New exports:
  - `validatePlugin()` - Validates a plugin conforms to the expected structure with detailed error reporting
  - `isValidPlugin()` - Type guard for checking if a value is a valid `ChangeDetectorPlugin`
  - `formatValidationErrors()` - Formats validation results into human-readable strings

  Validation covers:
  - Metadata validation (id format, name, semver version)
  - Capability validation (inputProcessors, policies, reporters, validators)
  - Factory function validation (createProcessor, createPolicy, etc.)
  - Duplicate ID detection within capability types
  - Extension format validation (must start with ".")
  - Reporter format validation (text, markdown, json, html, custom)

- [#172](https://github.com/mike-north/api-extractor-tools/pull/172) [`c57752d`](https://github.com/mike-north/api-extractor-tools/commit/c57752dfd5c5577909062588ee4b39bd68dc19dd) Thanks [@mike-north](https://github.com/mike-north)! - feat: complete Progressive DSL System implementation with legacy interface removal

  Introduces a comprehensive three-layer DSL system that revolutionizes API change detection rule authoring through progressive complexity abstraction. This implementation provides a complete solution for expressing change detection rules at multiple levels of sophistication.

  **Three-Layer DSL Architecture**:
  - **Level 1 (Intent-based)**: Natural language expressions for intuitive rule authoring - handles 80% of common use cases with phrases like "breaking removal" or "deprecated addition"
  - **Level 2 (Pattern-based)**: Template patterns with placeholders for structured rule definitions - addresses 15% of moderate complexity scenarios with expressions like "removed {target}"
  - **Level 3 (Dimensional)**: Full multi-dimensional classification system for complex edge cases - provides complete control for the remaining 5% of advanced scenarios

  **Advanced Intelligence Features**:
  - **Bidirectional Transformations**: Seamless conversion between all three DSL levels with confidence scoring to ensure transformation reliability
  - **Fuzzy Matching & Suggestions**: Intelligent intent recognition using Levenshtein distance algorithms for typo tolerance and smart suggestions
  - **Type-Safe Abstractions**: Discriminated unions prevent invalid dimension combinations and eliminate over-specification requirements
  - **Real-time Validation**: Live rule validation with contextual error messages and correction suggestions

  **Breaking Changes**:
  - **Legacy Builder Interface Removal**: Completely eliminates deprecated builder patterns in favor of the new fluent DSL API, requiring migration of existing rule definitions
  - **Simplified API Surface**: Streamlined interface removes complexity while maintaining full feature parity

  **Demo Site Integration**:
  - **IntentRuleEditor Component**: New natural language rule authoring interface with live preview capabilities
  - **Bidirectional Mode Switching**: Users can seamlessly toggle between intent-based and dimensional rule editors
  - **Interactive Examples**: Comprehensive demonstration of rule patterns across all DSL levels
  - **Real-time Validation Feedback**: Built-in validation with helpful error messages and intelligent suggestions

  **Developer Experience Improvements**:
  - **Fluent Builder API**: Modern, type-safe API design without legacy dependencies
  - **Comprehensive Documentation**: Complete examples and migration guides for all DSL levels
  - **Enhanced IDE Support**: Full TypeScript integration with intelligent autocomplete and error detection

  This implementation delivers a user-friendly yet powerful system that scales from simple natural language expressions to complex multi-dimensional rule classification, enabling developers to work at their preferred level of complexity while maintaining full system interoperability.

- [#172](https://github.com/mike-north/api-extractor-tools/pull/172) [`c57752d`](https://github.com/mike-north/api-extractor-tools/commit/c57752dfd5c5577909062588ee4b39bd68dc19dd) Thanks [@mike-north](https://github.com/mike-north)! - feat: implement Progressive DSL System foundation

  Adds a three-layer DSL system for expressing API change rules with progressive complexity:
  - **Level 1 (Intent-based)**: Natural language expressions like "breaking removal" for 80% of use cases
  - **Level 2 (Pattern-based)**: Template patterns with placeholders like "removed {target}" for 15% of use cases
  - **Level 3 (Dimensional)**: Full multi-dimensional classification for 5% of complex use cases

  Key improvements:
  - Prevents invalid dimension combinations through discriminated unions
  - Eliminates over-specification requirements in rule definitions
  - Provides bidirectional transformation between representation levels
  - Maintains backward compatibility with existing dimensional system

  This foundation (Package 1 of 8) provides comprehensive type definitions. Subsequent packages will implement parsing, compilation, and transformation capabilities.

- [#92](https://github.com/mike-north/api-extractor-tools/pull/92) [`adcb203`](https://github.com/mike-north/api-extractor-tools/commit/adcb2034837b7695b7dffa3966c2a7482ef4e1d9) Thanks [@mike-north](https://github.com/mike-north)! - Add unified plugin architecture interfaces for extensible change detection.

  This introduces a comprehensive plugin system that allows extending the change detector with custom input processors, versioning policies, reporters, and validators. Key additions:
  - `ChangeDetectorPlugin` - Main plugin container interface with metadata and optional capability arrays
  - `InputProcessorDefinition` - Transform various file formats (TypeScript, GraphQL, OpenAPI, etc.) into normalized symbols
  - `PolicyDefinition` - Custom versioning policies with optional context-aware classification
  - `ReporterDefinition` - Format comparison reports for various outputs (text, markdown, JSON, HTML)
  - `ValidatorDefinition` - Pre-comparison validation checks for quality enforcement
  - `PluginRegistry` - Environment-agnostic registration and lookup of capabilities
  - `PluginError` - Structured errors with error codes for programmatic handling
  - Discovery types for npm-based plugin loading in Node.js environments
  - Legacy adapter function for backward compatibility with existing plugins

### Patch Changes

- [#172](https://github.com/mike-north/api-extractor-tools/pull/172) [`c57752d`](https://github.com/mike-north/api-extractor-tools/commit/c57752dfd5c5577909062588ee4b39bd68dc19dd) Thanks [@mike-north](https://github.com/mike-north)! - feat: implement Intent Parser and Pattern Compiler for Progressive DSL System

  Implements Package 2 (Intent Parser) and Package 3 (Pattern Compiler) of the 8-package Progressive DSL System, adding full functionality to previously stubbed implementations.

  **Intent Parser (Package 2)**:
  - Parses natural language intent expressions into pattern-based rules
  - Provides fuzzy matching for user intent with confidence scoring
  - Suggests corrections for unrecognized or ambiguous intents
  - Supports bidirectional transformation between intent and pattern representations

  **Pattern Compiler (Package 3)**:
  - Compiles pattern templates with placeholders into dimensional rules
  - Validates pattern syntax and parameter substitution
  - Integrates with the existing classification system for rule evaluation
  - Maintains compatibility with the current dimensional rule structure

  These implementations enable the DSL system to process user input through the complete transformation pipeline: Intent → Pattern → Dimensional rules, providing a user-friendly interface while maintaining the power of the underlying classification engine.

- [#90](https://github.com/mike-north/api-extractor-tools/pull/90) [`4d9dcb4`](https://github.com/mike-north/api-extractor-tools/commit/4d9dcb498d68e101222373316f93d8af8b0e61cb) Thanks [@mike-north](https://github.com/mike-north)! - Fix detection of changes in nested namespace members. The `getNamespaceSignature` function now recursively processes nested namespaces to capture all member changes. Previously, adding/removing/modifying members in nested namespaces like `Outer.Inner.helper()` would go undetected.

- [#91](https://github.com/mike-north/api-extractor-tools/pull/91) [`754226c`](https://github.com/mike-north/api-extractor-tools/commit/754226cfaab348c1cf958f36bca730c1ea0389d7) Thanks [@mike-north](https://github.com/mike-north)! - Fix structural comparison for equivalent utility types like `Pick` and `Omit`. The parser now correctly expands mapped types to their structural form when TypeScript can resolve them, enabling proper equality detection for structurally equivalent utility type expressions (e.g., `Pick<T, "a" | "b">` vs `Omit<T, "c">` when they produce the same result type).

- [#97](https://github.com/mike-north/api-extractor-tools/pull/97) [`ae6a0b9`](https://github.com/mike-north/api-extractor-tools/commit/ae6a0b9043f980e16d28f64dd23ef5e005160488) Thanks [@mike-north](https://github.com/mike-north)! - Update documentation for unified plugin architecture

  This updates all plugin documentation to reflect the new unified plugin architecture:
  - **PLUGIN_ARCHITECTURE.md**: Complete rewrite documenting the unified `ChangeDetectorPlugin` interface with all four capability types (input processors, policies, reporters, validators), plugin discovery keywords, registry usage, and ID resolution
  - **PLUGIN_DEVELOPMENT.md**: Complete rewrite with comprehensive examples for each capability type, multi-capability plugins, testing patterns, migration guide, and best practices
  - **README.md**: Added Plugin System section with overview of capabilities, usage examples, and links to detailed documentation

## 0.1.0-alpha.2

### Minor Changes

- [#172](https://github.com/mike-north/api-extractor-tools/pull/172) [`c57752d`](https://github.com/mike-north/api-extractor-tools/commit/c57752dfd5c5577909062588ee4b39bd68dc19dd) Thanks [@mike-north](https://github.com/mike-north)! - feat: complete bidirectional transformation pipeline with Pattern Decompiler and Intent Synthesizer

  Implements Package 4 (Pattern Decompiler) and Package 5 (Intent Synthesizer) of the 8-package Progressive DSL System, completing the bidirectional transformation pipeline that enables seamless conversion between all three DSL representation levels.

  **Pattern Decompiler (Package 4)**:
  - Reverse-compiles dimensional rules back into pattern template representations
  - Provides confidence scoring for decompilation accuracy and reliability
  - Handles complex dimensional rule structures with multiple constraints
  - Enables round-trip transformation validation between pattern and dimensional levels

  **Intent Synthesizer (Package 5)**:
  - Synthesizes natural language intent expressions from pattern rules
  - Generates human-readable descriptions of complex rule logic
  - Supports multiple verbosity levels for different use cases
  - Maintains semantic accuracy while improving readability

  **Bidirectional Pipeline Completion**:
  - Full transformation support: Intent ↔ Pattern ↔ Dimensional
  - Confidence-based validation for transformation reliability
  - Comprehensive test coverage for all transformation paths
  - Demo examples showcasing real-world usage scenarios

  This implementation enables users to work at any DSL level while maintaining full interoperability, providing maximum flexibility for rule authoring and system integration.

- [#172](https://github.com/mike-north/api-extractor-tools/pull/172) [`c57752d`](https://github.com/mike-north/api-extractor-tools/commit/c57752dfd5c5577909062588ee4b39bd68dc19dd) Thanks [@mike-north](https://github.com/mike-north)! - feat: complete Progressive DSL System implementation with legacy interface removal

  Introduces a comprehensive three-layer DSL system that revolutionizes API change detection rule authoring through progressive complexity abstraction. This implementation provides a complete solution for expressing change detection rules at multiple levels of sophistication.

  **Three-Layer DSL Architecture**:
  - **Level 1 (Intent-based)**: Natural language expressions for intuitive rule authoring - handles 80% of common use cases with phrases like "breaking removal" or "deprecated addition"
  - **Level 2 (Pattern-based)**: Template patterns with placeholders for structured rule definitions - addresses 15% of moderate complexity scenarios with expressions like "removed {target}"
  - **Level 3 (Dimensional)**: Full multi-dimensional classification system for complex edge cases - provides complete control for the remaining 5% of advanced scenarios

  **Advanced Intelligence Features**:
  - **Bidirectional Transformations**: Seamless conversion between all three DSL levels with confidence scoring to ensure transformation reliability
  - **Fuzzy Matching & Suggestions**: Intelligent intent recognition using Levenshtein distance algorithms for typo tolerance and smart suggestions
  - **Type-Safe Abstractions**: Discriminated unions prevent invalid dimension combinations and eliminate over-specification requirements
  - **Real-time Validation**: Live rule validation with contextual error messages and correction suggestions

  **Breaking Changes**:
  - **Legacy Builder Interface Removal**: Completely eliminates deprecated builder patterns in favor of the new fluent DSL API, requiring migration of existing rule definitions
  - **Simplified API Surface**: Streamlined interface removes complexity while maintaining full feature parity

  **Demo Site Integration**:
  - **IntentRuleEditor Component**: New natural language rule authoring interface with live preview capabilities
  - **Bidirectional Mode Switching**: Users can seamlessly toggle between intent-based and dimensional rule editors
  - **Interactive Examples**: Comprehensive demonstration of rule patterns across all DSL levels
  - **Real-time Validation Feedback**: Built-in validation with helpful error messages and intelligent suggestions

  **Developer Experience Improvements**:
  - **Fluent Builder API**: Modern, type-safe API design without legacy dependencies
  - **Comprehensive Documentation**: Complete examples and migration guides for all DSL levels
  - **Enhanced IDE Support**: Full TypeScript integration with intelligent autocomplete and error detection

  This implementation delivers a user-friendly yet powerful system that scales from simple natural language expressions to complex multi-dimensional rule classification, enabling developers to work at their preferred level of complexity while maintaining full system interoperability.

- [#172](https://github.com/mike-north/api-extractor-tools/pull/172) [`c57752d`](https://github.com/mike-north/api-extractor-tools/commit/c57752dfd5c5577909062588ee4b39bd68dc19dd) Thanks [@mike-north](https://github.com/mike-north)! - feat: implement Progressive DSL System foundation

  Adds a three-layer DSL system for expressing API change rules with progressive complexity:
  - **Level 1 (Intent-based)**: Natural language expressions like "breaking removal" for 80% of use cases
  - **Level 2 (Pattern-based)**: Template patterns with placeholders like "removed {target}" for 15% of use cases
  - **Level 3 (Dimensional)**: Full multi-dimensional classification for 5% of complex use cases

  Key improvements:
  - Prevents invalid dimension combinations through discriminated unions
  - Eliminates over-specification requirements in rule definitions
  - Provides bidirectional transformation between representation levels
  - Maintains backward compatibility with existing dimensional system

  This foundation (Package 1 of 8) provides comprehensive type definitions. Subsequent packages will implement parsing, compilation, and transformation capabilities.

### Patch Changes

- [#172](https://github.com/mike-north/api-extractor-tools/pull/172) [`c57752d`](https://github.com/mike-north/api-extractor-tools/commit/c57752dfd5c5577909062588ee4b39bd68dc19dd) Thanks [@mike-north](https://github.com/mike-north)! - feat: implement Intent Parser and Pattern Compiler for Progressive DSL System

  Implements Package 2 (Intent Parser) and Package 3 (Pattern Compiler) of the 8-package Progressive DSL System, adding full functionality to previously stubbed implementations.

  **Intent Parser (Package 2)**:
  - Parses natural language intent expressions into pattern-based rules
  - Provides fuzzy matching for user intent with confidence scoring
  - Suggests corrections for unrecognized or ambiguous intents
  - Supports bidirectional transformation between intent and pattern representations

  **Pattern Compiler (Package 3)**:
  - Compiles pattern templates with placeholders into dimensional rules
  - Validates pattern syntax and parameter substitution
  - Integrates with the existing classification system for rule evaluation
  - Maintains compatibility with the current dimensional rule structure

  These implementations enable the DSL system to process user input through the complete transformation pipeline: Intent → Pattern → Dimensional rules, providing a user-friendly interface while maintaining the power of the underlying classification engine.

## 0.1.0-alpha.1

### Minor Changes

- [#80](https://github.com/mike-north/api-extractor-tools/pull/80) [`3631193`](https://github.com/mike-north/api-extractor-tools/commit/3631193c60fc8a3fc61495f984c7ac40f97ed5f4) Thanks [@copilot-swe-agent](https://github.com/apps/copilot-swe-agent)! - Add input processor plugin system and refactor TypeScript processing

  **Key Changes:**
  - Define plugin architecture with `InputProcessor` and `InputProcessorPlugin` interfaces in change-detector-core
  - Create `@api-extractor-tools/input-processor-typescript` package implementing the plugin interface
  - Document architectural decision to use `Map<string, ExportedSymbol>` as intermediate representation
  - Add comprehensive plugin development documentation

  **Architecture:**
  - Plugins convert various input formats (TypeScript, GraphQL, OpenAPI, etc.) into normalized `Map<string, ExportedSymbol>` representation
  - Plugin discovery via `package.json` keyword `"change-detector:input-processor-plugin"`
  - Isomorphic design enforced via TypeScript types (works in browser and Node.js)
  - TypeScript plugin extracts parsing logic into reusable plugin package

  **Benefits:**
  - Extensible architecture supports future input formats
  - Easy for plugin authors to implement custom processors
  - Type-safe plugin interface with strong TypeScript support
  - Maintains backward compatibility with existing APIs

  **Documentation:**
  - [PLUGIN_ARCHITECTURE.md](tools/change-detector-core/PLUGIN_ARCHITECTURE.md) - Architectural decisions and rationale
  - [PLUGIN_DEVELOPMENT.md](tools/change-detector-core/PLUGIN_DEVELOPMENT.md) - Plugin development guide
  - Updated DEVELOPMENT.md with plugin development section

- [#63](https://github.com/mike-north/api-extractor-tools/pull/63) [`652b3f0`](https://github.com/mike-north/api-extractor-tools/commit/652b3f0aa6687f2ee0cd5a2e182ed05763835da6) Thanks [@mike-north](https://github.com/mike-north)! - Add support for pluggable versioning policies.

  This change refactors the core change detection logic to separate API analysis from versioning policy application. This allows consumers to define custom policies for what constitutes a major, minor, or patch change.

  New features:
  - `VersioningPolicy` interface for custom classification logic.
  - `AnalyzedChange` type for raw change data before policy application.
  - `compareDeclarations` now accepts an optional `policy` parameter.
  - Exported `defaultPolicy` matching strict semantic versioning (existing behavior).

- [#95](https://github.com/mike-north/api-extractor-tools/pull/95) [`adaff6e`](https://github.com/mike-north/api-extractor-tools/commit/adaff6ed078dbb6b699ff7147e8f4fd23dddebe5) Thanks [@mike-north](https://github.com/mike-north)! - Add plugin discovery for Node.js environments

  This adds the ability to automatically discover change-detector plugins from node_modules directories:
  - `discoverPlugins()` - Scans for, loads, validates, and normalizes plugin packages
  - `scanForPlugins()` - Scans for plugin packages without loading them (faster for listing)

  Features:
  - Discovers packages by npm keyword (`change-detector:plugin`)
  - Supports legacy input processor plugins (`change-detector:input-processor-plugin`)
  - Automatically normalizes legacy plugins to the unified format
  - Handles scoped packages (@org/package)
  - Supports multiple search paths for monorepo setups
  - Validates plugins after loading (configurable)
  - Comprehensive error handling with detailed error messages

  Note: These functions require Node.js and will throw an error if called in browser environments.

- [#96](https://github.com/mike-north/api-extractor-tools/pull/96) [`db22164`](https://github.com/mike-north/api-extractor-tools/commit/db221647a1fb88a3464a85fa7890a9b516eee819) Thanks [@mike-north](https://github.com/mike-north)! - Add plugin registry for indexing and retrieving plugin capabilities

  This adds a central registry for managing change-detector plugins:
  - `createPluginRegistry()` - Creates a new registry instance
  - `register(plugin)` - Registers a plugin and indexes its capabilities
  - `unregister(pluginId)` - Removes a plugin and its capabilities
  - `getInputProcessor(id)` - Lookup by fully-qualified or shorthand ID
  - `getPolicy(id)` - Lookup policy by ID
  - `getReporter(id)` - Lookup reporter by ID
  - `getValidator(id)` - Lookup validator by ID
  - `findInputProcessorsForExtension(ext)` - Find processors by file extension
  - `findReportersForFormat(format)` - Find reporters by output format
  - `listInputProcessors()` / `listPolicies()` / `listReporters()` / `listValidators()` - List all capabilities

  Features:
  - Fully-qualified IDs: `pluginId:capabilityId` (e.g., `typescript:default`)
  - Shorthand resolution: `typescript` resolves to `typescript:default` when unambiguous
  - ID conflict handling with warnings (first-registered wins, force option available)
  - Case-insensitive extension and format lookups

- [#94](https://github.com/mike-north/api-extractor-tools/pull/94) [`49c7df9`](https://github.com/mike-north/api-extractor-tools/commit/49c7df990060b5c5a3a294c14f380d5f46fd25ba) Thanks [@mike-north](https://github.com/mike-north)! - Add plugin validation utilities for verifying plugin structure and metadata.

  New exports:
  - `validatePlugin()` - Validates a plugin conforms to the expected structure with detailed error reporting
  - `isValidPlugin()` - Type guard for checking if a value is a valid `ChangeDetectorPlugin`
  - `formatValidationErrors()` - Formats validation results into human-readable strings

  Validation covers:
  - Metadata validation (id format, name, semver version)
  - Capability validation (inputProcessors, policies, reporters, validators)
  - Factory function validation (createProcessor, createPolicy, etc.)
  - Duplicate ID detection within capability types
  - Extension format validation (must start with ".")
  - Reporter format validation (text, markdown, json, html, custom)

- [#92](https://github.com/mike-north/api-extractor-tools/pull/92) [`adcb203`](https://github.com/mike-north/api-extractor-tools/commit/adcb2034837b7695b7dffa3966c2a7482ef4e1d9) Thanks [@mike-north](https://github.com/mike-north)! - Add unified plugin architecture interfaces for extensible change detection.

  This introduces a comprehensive plugin system that allows extending the change detector with custom input processors, versioning policies, reporters, and validators. Key additions:
  - `ChangeDetectorPlugin` - Main plugin container interface with metadata and optional capability arrays
  - `InputProcessorDefinition` - Transform various file formats (TypeScript, GraphQL, OpenAPI, etc.) into normalized symbols
  - `PolicyDefinition` - Custom versioning policies with optional context-aware classification
  - `ReporterDefinition` - Format comparison reports for various outputs (text, markdown, JSON, HTML)
  - `ValidatorDefinition` - Pre-comparison validation checks for quality enforcement
  - `PluginRegistry` - Environment-agnostic registration and lookup of capabilities
  - `PluginError` - Structured errors with error codes for programmatic handling
  - Discovery types for npm-based plugin loading in Node.js environments
  - Legacy adapter function for backward compatibility with existing plugins

### Patch Changes

- [#90](https://github.com/mike-north/api-extractor-tools/pull/90) [`4d9dcb4`](https://github.com/mike-north/api-extractor-tools/commit/4d9dcb498d68e101222373316f93d8af8b0e61cb) Thanks [@mike-north](https://github.com/mike-north)! - Fix detection of changes in nested namespace members. The `getNamespaceSignature` function now recursively processes nested namespaces to capture all member changes. Previously, adding/removing/modifying members in nested namespaces like `Outer.Inner.helper()` would go undetected.

- [#91](https://github.com/mike-north/api-extractor-tools/pull/91) [`754226c`](https://github.com/mike-north/api-extractor-tools/commit/754226cfaab348c1cf958f36bca730c1ea0389d7) Thanks [@mike-north](https://github.com/mike-north)! - Fix structural comparison for equivalent utility types like `Pick` and `Omit`. The parser now correctly expands mapped types to their structural form when TypeScript can resolve them, enabling proper equality detection for structurally equivalent utility type expressions (e.g., `Pick<T, "a" | "b">` vs `Omit<T, "c">` when they produce the same result type).

- [#97](https://github.com/mike-north/api-extractor-tools/pull/97) [`ae6a0b9`](https://github.com/mike-north/api-extractor-tools/commit/ae6a0b9043f980e16d28f64dd23ef5e005160488) Thanks [@mike-north](https://github.com/mike-north)! - Update documentation for unified plugin architecture

  This updates all plugin documentation to reflect the new unified plugin architecture:
  - **PLUGIN_ARCHITECTURE.md**: Complete rewrite documenting the unified `ChangeDetectorPlugin` interface with all four capability types (input processors, policies, reporters, validators), plugin discovery keywords, registry usage, and ID resolution
  - **PLUGIN_DEVELOPMENT.md**: Complete rewrite with comprehensive examples for each capability type, multi-capability plugins, testing patterns, migration guide, and best practices
  - **README.md**: Added Plugin System section with overview of capabilities, usage examples, and links to detailed documentation

## 0.1.0-alpha.0

### Minor Changes

- [#40](https://github.com/mike-north/api-extractor-tools/pull/40) [`bcb2112`](https://github.com/mike-north/api-extractor-tools/commit/bcb21120121c462987b4414328ef876c3661a7cb) Thanks [@mike-north](https://github.com/mike-north)! - Add isomorphic change-detector-core package for browser compatibility
  - Extract core comparison logic from change-detector into new change-detector-core package
  - change-detector-core works in both Node.js and browser environments (no fs dependency)
  - change-detector now delegates to change-detector-core for all comparison logic
  - Provides string-based API for in-memory TypeScript parsing and comparison
  - Includes comprehensive test suite (288 tests) covering all change detection scenarios
  - Consolidate change-detector tests to focus on file-based API and CLI (37 tests)
