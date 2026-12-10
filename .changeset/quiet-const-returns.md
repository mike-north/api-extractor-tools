---
'@api-extractor-tools/eslint-plugin': patch
---

Fix `forgotten-export` to report unexported types preserved by const assertions and object literal spreads in inferred return types. Skip the right operand of a logical expression when a literal left operand short-circuits it.
