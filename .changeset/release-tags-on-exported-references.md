---
'@api-extractor-tools/eslint-plugin': patch
---

Report exported references in the `incompatible-release-tags` rule. The rule now reads the release tag of an exported declaration from its export statement, follows `typeof` queries and `extends` and `implements` clauses, and, when the file is linted with type information, reads the tags of declarations imported from the project's other source files.
