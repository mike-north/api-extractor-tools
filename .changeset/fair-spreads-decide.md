---
'@api-extractor-tools/eslint-plugin': patch
---

Avoid forgotten export reports for unreachable operands in supported literal short-circuit return and yield expressions when type information and strict null checks are available. Regex literals and non-null assertions retain checks of both operands; const assertions and `satisfies` preserve literal classification.

Respect the program's effective strict null checks setting, including TypeScript 6's strict-by-default behavior.
