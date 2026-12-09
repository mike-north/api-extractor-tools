---
'@api-extractor-tools/eslint-plugin': patch
---

Check only the declaration-file signature in the `forgotten-export` rule. Types used inside function bodies, typed variable and property initializers, static blocks, and private members are no longer reported. Type parameters that shadow a module-level name are ignored, and declarations inside functions no longer count as forgotten exports. For a function without a return type annotation, the rule checks the parts of its returned and yielded expressions that decide the inferred type, such as `as` assertions, object and array literals, and nested function signatures. Without type information it cannot follow a returned variable, so `const h: Hidden = …; return h` is left to API Extractor.

`incompatible-release-tags` uses the same walk: it now checks a private constructor parameter property, a private constructor's public parameter properties, and the inferred return type of an unannotated function, and it no longer checks typed class property initializers, static blocks, or decorators.
