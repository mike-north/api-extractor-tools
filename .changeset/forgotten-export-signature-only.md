---
'@api-extractor-tools/eslint-plugin': patch
---

Check only the declaration-file signature in the `forgotten-export` rule. Types used inside function bodies, typed variable and property initializers, and private members are no longer reported, type parameters that shadow a module-level name are ignored, and declarations inside functions no longer count as forgotten exports.
