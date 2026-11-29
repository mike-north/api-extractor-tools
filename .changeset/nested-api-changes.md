---
'@api-extractor-tools/change-detector-core': patch
'@api-extractor-tools/change-detector': patch
'@api-extractor-tools/change-detector-semantic-release-plugin': patch
'@api-extractor-tools/changeset-change-detector': patch
---

Include changes to every namespace member in release recommendations and reports, including unexported declarations. Compare members, inferred signatures, and enum values directly. At the nesting limit, report changes on the deepest displayed ancestor with the highest applicable severity.

Under the default policy, removing a private member has no release impact, removing a protected member is major, and adding a required interface member is major. This includes the first member and required call, construct, and index signatures.

JSON, text, and Markdown group changes by visible severity and preserve distinct public paths, including aliases with quoted names. Semantic-release notes count the entries in their sections, and the demo distinguishes additions from modifications.
