---
'@api-extractor-tools/change-detector-core': patch
---

Detect removals of static and instance class members that share a name, and detect removed overloads in methods, constructors, callable interfaces, and functions. Recommend a major release when overload order changes because TypeScript consumers can observe declaration order.

Preserve duplicate overloads, predicate targets, and implicit return types during comparison. Resolve literal member keys consistently and distinguish static and instance members in reports. Same-name additions and moves retain their compatibility impact for subclasses.

Resolve computed unique-symbol keys through TypeScript. Renaming a private alias preserves the member, and retargeting it to a different unique symbol reports the removal of the original member.
