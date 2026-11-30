---
'@api-extractor-tools/change-detector-core': patch
---

Detect breaking member removals in anonymous default classes, dotted and merged namespaces, and declarations exposed through CommonJS `export =` assignments.

Resolve merged namespace declarations by TypeScript symbol and report CommonJS namespace members under their public aliases.

Handle deep chains of private types referenced by public declarations without overflowing the call stack.
