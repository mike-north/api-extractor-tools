---
'@api-extractor-tools/eslint-plugin': patch
---

Check only the declaration-file signature in the `forgotten-export` rule. Types used inside function bodies, typed variable and property initializers, static blocks, and private members are no longer reported; an unannotated function's returned expressions still are, since they decide its return type. Type parameters that shadow a module-level name are ignored, and declarations inside functions no longer count as forgotten exports.

`incompatible-release-tags` now checks the type of a private constructor parameter property, which stays in the constructor's signature, and an unannotated function's returned expressions. It no longer checks typed class property initializers, static blocks, or decorators.
