---
'@api-extractor-tools/eslint-plugin': patch
---

Fix `forgotten-export` to check the operand of `as const` and `<const>` assertions when walking inferred return types.
