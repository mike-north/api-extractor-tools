# workspace-check

Check a pnpm workspace for incompatible release tags across package boundaries
and nominal types duplicated by bundling. The checker follows declaration
exports and aliases and reads API Extractor models and declaration rollups.

Run `pnpm build` before checking a workspace:

```sh
workspace-check release-tags --root .
workspace-check --root . --sarif results.sarif --strict
```

Text output is the default. Use `--format sarif` to print SARIF 2.1.0 instead.
Errors cause exit status 1. Incompatible release tags are warnings unless
`--strict` is supplied; split nominal identities are errors. Text output ends
with the number of packages examined and the number left unexamined.

The library exports `runWorkspaceCheck({ root, strict })`, which returns a
SARIF log. Its run properties record examined and unexamined package counts and
reasons. Missing or undecidable declarations produce error-level unexamined
findings; a run with no packages to inspect is also an error.
