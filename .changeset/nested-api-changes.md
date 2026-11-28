---
'@api-extractor-tools/change-detector-core': patch
'@api-extractor-tools/change-detector': patch
'@api-extractor-tools/change-detector-semantic-release-plugin': patch
'@api-extractor-tools/changeset-change-detector': patch
---

Include nested API changes in release recommendations and reports. Namespace exports use their public aliases, and types exposed through exported signatures are tracked even if they are unexported. Changes confined to members are classified on those members. Under the default policy, removing a private member has no release impact, removing a protected member is major, and adding a required interface member is major, including the first member and call, construct, or index signatures.

JSON, text, and Markdown reports honor the same depth limit and display each change once. Semantic-release notes show changes to members and exports in separate sections and derive their summary counts from the entries shown.
