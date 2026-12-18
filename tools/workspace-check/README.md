# workspace-check

Check API Extractor models for incompatible release tags across packages and
nominal types duplicated by bundling.

Run `pnpm build` before checking a workspace:

```sh
workspace-check release-tags --root .
workspace-check --root . --sarif results.sarif --strict
```

Text output is the default. Use `--format sarif` to print SARIF 2.1.0 instead.
Errors cause exit status 1. Incompatible release tags are warnings unless
`--strict` is supplied; split nominal identities are errors.

The library exports `runWorkspaceCheck({ root, strict })`, which returns a
SARIF log. Packages whose API models cannot be read are reported as unexamined.
