---
'@api-extractor-tools/change-detector-core': patch
'@api-extractor-tools/change-detector': patch
'@api-extractor-tools/change-detector-semantic-release-plugin': patch
'@api-extractor-tools/changeset-change-detector': patch
---

Include changes to every namespace member in release recommendations and reports, including unexported declarations. Preserve descriptive TypeScript container signatures for processors and compare member changes separately from declaration headers. Heritage and type parameter comparisons ignore formatting and preserve literal types. When a declaration changes in several ways, classify each aspect under the selected policy and report the highest severity.

Under the default policy, removing a private member has no release impact, removing a protected member is major, and adding a required interface member is major, including the first member and required call, construct, and index signatures. Optional interface member additions have no release impact. Adding the first runtime member to a namespace, switching between a field and an accessor, and retargeting a public alias to a different nominal declaration are major. Renaming a private binding behind a stable top-level export, spelling out `public` on a public class member, and quoting an equivalent enum member name have no release impact.

JSON, text, and Markdown group visible rows by their own severity and preserve distinct public paths, including aliases with quoted names. Markdown reports and semantic-release notes render these paths literally, including backticks and HTML entities. Report duplicate edits to private namespace declarations once under their public alias, and distinguish shadowed local declarations from public aliases. At the nesting limit, summarize deeper changes at the closest displayed ancestor while keeping every change in report counts and semantic-release notes. Flattened changes retain all descendants regardless of the nesting limit. The demo counts changes displayed in the report, including forbidden changes as breaking, and distinguishes additions from modifications.
