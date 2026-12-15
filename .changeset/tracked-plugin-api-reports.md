---
'@api-extractor-tools/input-processor-protobuf': patch
'@api-extractor-tools/input-processor-typescript': patch
'@api-extractor-tools/plugin-json-schema': patch
'@api-extractor-tools/plugin-openapi': patch
---

Tag the deprecated legacy plugin exports `@alpha`, matching the `InputProcessorPlugin` type they use, and check each package's API against a tracked API Extractor report.
