---
'@api-extractor-tools/eslint-plugin': patch
---

Fix `forgotten-export` so it reports unexported types in inferred return types when the returned value uses a const assertion.
