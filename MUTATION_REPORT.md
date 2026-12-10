# Mutation testing

**The 13 package suites detected 56.87% of 16,435 source mutations.** They
killed 9,237 mutants outright (56.20%). Another 110 timed out. The largest
opportunity is in the core package, where 2,082 mutants survived. Its built-in
policies alone account for 211. Start by checking which rule classified a
change as well as the bump it produced. For example, clearing the narrowing
rule's `type` aspect survived (#49). A fallback can still return `major`.

## Package results

Cold runs used production source at `f95a7ec71617ac4c2056d27c36786bacc1416448`
on macOS with Node 20.19.4, pnpm 10.25.0, Vitest 4.0.15 and StrykerJS 9.6.1.
Time is the reported elapsed time per package, including instrumentation,
coverage collection and mutant execution. The total sums those times and
excludes the workspace build. The normalizer used six workers and overlapped
the first package runs. The other packages used eight workers each.

| Package                                 |      Score |    Killed |  Survived | No coverage | Timeout |   min:sec | A test to prioritize                                                                                                      |
| --------------------------------------- | ---------: | --------: | --------: | ----------: | ------: | --------: | ------------------------------------------------------------------------------------------------------------------------- |
| change-detector                         |     29.30% |        46 |        10 |         101 |       0 |      0:23 | Simulate `EACCES` opening a declaration and assert the read-error diagnostic.                                             |
| change-detector-core                    |     58.39% |     3,875 |     2,082 |         707 |      39 |     25:54 | Assert the matched rule for type narrowing under the default policy.                                                      |
| change-detector-semantic-release-plugin |     61.26% |       408 |       216 |          42 |       0 |      2:05 | With 11 breaking changes, expect ten explanations and an overflow count of one.                                           |
| changeset-change-detector               |     45.13% |       431 |       166 |         358 |       0 |      2:41 | Give an ignored package the only analysis error. Verify generation succeeds for the changed package.                      |
| declaration-file-normalizer             |     56.02% |       427 |       190 |         150 |       6 |      4:39 | Normalize a named tuple with an unsorted union. Check both the label and sorted member type.                              |
| demo-site                               |     31.13% |       523 |       751 |         408 |       1 |     12:13 | Select a different extractor example and verify the editor receives its source.                                           |
| eslint-plugin                           |     63.69% |     1,096 |       477 |         150 |       4 |      3:02 | Check that the plugin's exported metadata contains a valid semantic version.                                              |
| extractor-lib                           |     70.62% |     1,086 |       242 |         233 |      56 |      7:58 | Check that the compiler's lib listing includes `lib.dom.d.ts` and excludes `typescript.js`.                               |
| input-processor-protobuf                |     70.91% |       195 |        68 |          12 |       0 |      0:39 | Assert the service signature places `stream` on the correct side for request-only and response-only streaming.            |
| input-processor-typescript              |     78.38% |        29 |         8 |           0 |       0 |      0:18 | Omit the filename and expect the source map for an export to name `input.d.ts`.                                           |
| module-declaration-merger               |     59.34% |       607 |       173 |         245 |       3 |      6:56 | Merge an imported `X` into a rollup already declaring `X`, `X_0` and `X_1`. Compile the result to check alias allocation. |
| plugin-json-schema                      |     71.96% |       231 |        54 |          36 |       0 |      0:32 | Process a schema with properties and no explicit type. Expect an interface symbol.                                        |
| plugin-openapi                          |     57.61% |       283 |       172 |          37 |       1 |      0:46 | Give a property a two-value enum. Check for both literals and their union separator in the signature.                     |
| **Overall**                             | **56.87%** | **9,237** | **4,609** |   **2,479** | **110** | **68:06** |                                                                                                                           |

## Weakest files with surviving mutations

Thirteen files tied at 0%. Ranked by undetected count, the bottom ten were
the demo extractor (241), merger CLI (170), changeset CLI (167), change-detector
CLI (98), Gruvbox themes (88), normalizer CLI (70), rule options (55),
extractor examples (25), core DSL type utilities (15) and export linkages (6).

The table gives the ten lowest-scoring files with a surviving mutation and at least
one completed test on that survivor. Ties use the larger number of survivors
first. Mutant IDs are local to each package's JSON report. Eight additional
files scored zero entirely through lack of coverage, as detailed below.

| File                                                                                                           |  Score | Survived | Example mutation and the assertion to add                                                                                                                                                                                                                        |
| -------------------------------------------------------------------------------------------------------------- | -----: | -------: | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [demo-site/themes/gruvbox.ts](tools/demo-site/src/themes/gruvbox.ts#L27)                                       |  0.00% |       88 | #1374 clears the light theme's base. Capture theme registration and expect `gruvbox-light` to extend Monaco's `vs` base.                                                                                                                                         |
| [demo-site/constants/rule-options.ts](tools/demo-site/src/constants/rule-options.ts#L36)                       |  0.00% |       55 | #1233 empties the target-label map. Open the target selector, choose “Return Type” and assert the stored value is `return-type`.                                                                                                                                 |
| [demo-site/examples/extractor-examples.ts](tools/demo-site/src/examples/extractor-examples.ts#L12)             |  0.00% |       25 | #1299 clears the first example's source. Compile “Simple Function” and verify its declarations export `greet` and `VERSION`.                                                                                                                                     |
| [demo-site/components/ExportLinkages.tsx](tools/demo-site/src/components/ExportLinkages.tsx#L26)               |  0.00% |        6 | #771 removes the rendered name for every match. Supply versions with only `Widget` in common and assert the list contains exactly `Widget`.                                                                                                                      |
| [demo-site/lib/minimal-lib.ts](tools/demo-site/src/lib/minimal-lib.ts#L9)                                      |  0.00% |        1 | #1371 empties the browser compiler's library. Use it as the sole lib and typecheck a call to `string[].map` with no diagnostics.                                                                                                                                 |
| [demo-site/components/IntentRuleEditor.tsx](tools/demo-site/src/components/IntentRuleEditor.tsx#L30)           |  3.82% |       94 | #1013 clears the quick-select suggestions. Choose “Safe addition” and assert the rule change callback receives `safe addition`.                                                                                                                                  |
| [core/ast/parser/metadata-extraction.ts](tools/change-detector-core/src/ast/parser/metadata-extraction.ts#L62) |  5.97% |       22 | #2552 returns early even with a leading comment. Pass a node immediately after a TSDoc deprecation comment and assert its deprecated flag and raw comment.                                                                                                       |
| [core/index.ts](tools/change-detector-core/src/index.ts#L434)                                                  |  7.89% |        1 | #5352 removes the explicit nested-change default. This is equivalent because the differ supplies the same default. Spend the test on uncovered #5358 instead. Parse an exported function with `parseDeclarationString` and assert its symbol kind is `function`. |
| [demo-site/components/DtsEditor.tsx](tools/demo-site/src/components/DtsEditor.tsx#L23)                         | 13.04% |       16 | #750 reverses the theme check. Render with each theme and assert the editor receives `gruvbox-light` and `gruvbox-dark` respectively.                                                                                                                            |
| [core/ast/reporter/text-reporter.ts](tools/change-detector-core/src/ast/reporter/text-reporter.ts#L45)         | 17.69% |       80 | #2976 disables the two-location branch. Format a change that moved lines with locations enabled and assert both old and new locations appear in order on the same line.                                                                                          |

For a tenth behavior-changing survivor to target, the next file is
`demo-site/src/components/DemoSettingsMenu.tsx` (19.19%). Mutant #649 makes
the outside-click check always false. Open the menu, send a `mousedown` on
the document body and assert the settings button's expanded state becomes false.

## Reproducing the baseline

Use the Node version in `.node-version` and the pnpm version in `package.json`.
From the workspace root, run these commands in order.

```sh
pnpm install --frozen-lockfile
pnpm test:mutation --force
```

The script builds the workspace dependencies and the package entry points used by
integration tests. Each package then runs in a sandbox with its own Vitest
configuration. To iterate, use `pnpm test:mutation` or, after building the
workspace, select one package.

```sh
pnpm --filter @api-extractor-tools/plugin-openapi exec stryker run ../../stryker.config.mjs
```

Each package writes mutant locations, replacements and outcomes to
`reports/mutation/mutation.json`. The adjacent `incremental.json` lets later
runs reuse previous outcomes. The 13 incremental files totaled 23.2 MiB and
contain copies of source and test data, so they are gitignored. Force a fresh run after
changing dependencies, fixtures, shared test setup or the mutation configuration,
and when recording a baseline for comparison.

On the same source, a workspace rerun reused all 16,435 outcomes. Each
package reproduced the same mutant locations, operators, replacements and
statuses. This checks cache reuse. A fresh run is required to measure timing
variation independently.

To check the counts behind the workspace score after a full run, pool the
statuses from the package reports.

```sh
jq -s '[.[].files[].mutants[].status] | group_by(.) | map({(.[0]): length}) | add' tools/*/reports/mutation/mutation.json
```

## What the score measures

The scope is executable source under each package's `src/`, including the
private demo site. Declarations, generated version modules, fixtures, tests and
build output are excluded from mutation. The private workspace root provides
build and packaging checks and has no product source directory. Vitest selects
related tests and records which ones execute each mutant. The DSL performance benchmarks run in
the ordinary suite because instrumentation changes their timing and heap use.

**Score = (killed + timeout) / (killed + timeout + survived + no coverage).**
The overall score uses pooled counts. A survivor produced no reported failure
when activated. No coverage means the instrumented expression was never
observed by the runner. A timeout counts as detected under the standard score and is listed
separately because it provides weaker evidence than a failing assertion.

Of the 110 timeouts, 43 explicitly hit the execution-count limit. The other
67 have no such indication. The reports also classify 16 mutants as survived
with zero completed tests (10 ESLint, five core, one demo). They are included
in the published scores. Treat those outcomes as inconclusive when choosing
assertions to add.

Tests that spawn a built CLI, import a published entry point in a child process
or exercise a package only through a downstream consumer can catch regressions
outside this measurement. Type assertions also run separately. In particular,
interpret zero source coverage for a CLI alongside its subprocess tests.

Four `src/cli.ts` entry points account for 505 uncovered mutants across
`module-declaration-merger` (170), `changeset-change-detector` (167),
`change-detector` (98) and `declaration-file-normalizer` (70). Before adding
more CLI cases, make one existing case per package exercise the instrumented
entry point. Check that `--dry-run` preserves file bytes in the merger and
normalizer, that `--strict` reaches changeset validation, and that `--json`
produces parseable output for a declaration comparison.

In the demo, all 241 `ExtractorDemo.tsx` mutants had no coverage. Render that
component, choose a different example and verify that its source appears in
the editor. Then compile it and assert on the declaration output. The single
mutant in the demo's `main.tsx` also had no coverage.

The remaining wholly uncovered files are core's `dsl/dsl-types/utilities.ts`
(15) and `plugin-types/errors.ts` (5). Exercise each rule type guard with a
matching and nonmatching rule, and check that a constructed `PluginError`
retains its error code, plugin ID and cause.

## Recommendation

Keep mutation testing as an opt-in package check. For CI, start with a
non-blocking nightly run that publishes the per-package JSON reports and
restores each package's incremental cache. Key the cache on the runtime,
lockfile and mutation configuration. Run a forced baseline periodically so
changes to shared helpers and workspace dependencies get exercised.

Defer a score threshold until repeated cold runs on the same runner establish
the variation from timeouts and the CLI measurement gaps are addressed. At
that point, use a floor per package so an improvement in a large package
cannot hide a regression in a smaller one.
