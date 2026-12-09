---
'@api-extractor-tools/eslint-plugin': patch
---

Report exported references in the `incompatible-release-tags` rule. The rule now reads the release tag of an exported declaration from its export statement, checks overloads and ambient functions, and follows `typeof` queries and `extends` and `implements` clauses. When the file is linted with type information, references resolve through the type checker, so tags of declarations imported from the same package's other source files count too. As in API Extractor, function bodies, typed variable initializers, and private members are not checked, and a member with its own release tag is checked at that tag. The rule no longer fails on files that another parser reads.
