---
'@api-extractor-tools/change-detector-core': patch
'@api-extractor-tools/change-detector': patch
'@api-extractor-tools/change-detector-semantic-release-plugin': patch
'@api-extractor-tools/changeset-change-detector': patch
---

Include changes to every namespace member in release recommendations and reports, including unexported declarations. Preserve descriptive TypeScript container signatures for processors and compare member changes separately from declaration headers. Heritage comparison ignores formatting and preserves literal types.

Under the default policy, removing a private member has no release impact, removing a protected member is major, and adding a required interface member is major. This includes the first member and required call, construct, and index signatures.

JSON, text, and Markdown group visible rows by their own severity and preserve distinct public paths, including aliases with quoted names. At the nesting limit, summarize deeper changes at the closest displayed ancestor while keeping every change in report counts and semantic-release notes. The demo counts changes displayed in the report, including forbidden changes as breaking, and distinguishes additions from modifications.
