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

## Scope: the ESM surface

Only what an ESM consumer sees is checked. CommonJS declarations are second
class: the `require` condition is ignored and no CommonJS declaration file is
examined. Each package must have a supported shape, otherwise it is reported as
unexamined with the reason, never as clean:

- a `types` or `typings` field, or an `exports` map whose subpaths resolve in
  import mode through the `types`, `import` and `default` conditions (in manifest
  order);
- unsupported, and reported by name: `typesVersions` without an `exports` map,
  wildcard subpaths, other export conditions, string or array `exports`, no `.`
  entry, no ESM declarations, and declaration files missing from disk.
