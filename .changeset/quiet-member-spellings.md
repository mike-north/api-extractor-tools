---
'@api-extractor-tools/change-detector-core': patch
---

Treat equivalent member name spellings, implicit and explicit public visibility,
and whitespace in callable types as unchanged when comparing TypeScript APIs.
Preserve breaking changes to parameter annotations, overload order, and property
types when their declarations also contain spelling edits.
