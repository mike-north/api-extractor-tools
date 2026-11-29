import type * as ts from 'typescript'
import type { AnalyzableNode } from '../types.js'

export function exportPath(name: string, parent?: string): string {
  if (/^[$_\p{ID_Start}][$\p{ID_Continue}\u200c\u200d]*$/u.test(name)) {
    return parent ? `${parent}.${name}` : name
  }
  return `${parent ?? ''}[${JSON.stringify(name)}]`
}

export function resolveExport(
  symbol: ts.Symbol,
  checker: ts.TypeChecker,
  tsModule: typeof ts,
) {
  let typeOnly = false
  const alias = (symbol.flags & tsModule.SymbolFlags.Alias) !== 0
  const target = alias ? checker.getAliasedSymbol(symbol) : symbol
  const seen = new Set<ts.Symbol>()
  while (symbol.flags & tsModule.SymbolFlags.Alias && !seen.has(symbol)) {
    seen.add(symbol)
    typeOnly ||=
      symbol
        .getDeclarations()
        ?.some((decl) =>
          tsModule.isExportSpecifier(decl)
            ? decl.isTypeOnly || decl.parent.parent.isTypeOnly
            : tsModule.isImportEqualsDeclaration(decl) && decl.isTypeOnly,
        ) ?? false
    const next = checker.getImmediateAliasedSymbol(symbol)
    if (!next) break
    symbol = next
  }
  return {
    target,
    alias,
    typeOnly: typeOnly && (target.flags & tsModule.SymbolFlags.Value) !== 0,
  }
}

/** Resolves inferred signatures and enum values directly from their declarations. */
export function bindDeclarations(
  roots: Iterable<AnalyzableNode>,
  sourceFile: ts.SourceFile,
  checker: ts.TypeChecker,
  tsModule: typeof ts,
): void {
  const byName = new Map<number, AnalyzableNode>()
  function index(node: AnalyzableNode): void {
    const ast = node.astNode
    const name = ast && ('id' in ast ? ast.id : 'key' in ast ? ast.key : ast)
    if (name) byName.set(name.range[0], node)
    for (const child of node.children.values()) index(child)
  }
  for (const node of roots) {
    if (!node.parent) index(node)
  }

  const namespaces: Array<{ node: AnalyzableNode; symbol: ts.Symbol }> = []
  function visit(declaration: ts.Node): void {
    const name = (declaration as ts.NamedDeclaration).name
    const node = name && byName.get(name.getStart(sourceFile))
    if (node) {
      const flags = tsModule.TypeFormatFlags.NoTruncation
      if (tsModule.isEnumMember(declaration)) {
        const value = checker.getConstantValue(declaration)
        if (value !== undefined) node.typeInfo.signature = JSON.stringify(value)
        else if (!declaration.initializer) {
          node.typeInfo.signature = `member ${declaration.parent.members.indexOf(declaration)}`
        }
      } else if (
        tsModule.isVariableDeclaration(declaration) ||
        tsModule.isPropertyDeclaration(declaration) ||
        tsModule.isParameter(declaration)
      ) {
        if (!declaration.type) {
          const type = checker.getTypeAtLocation(declaration)
          node.typeInfo.signature = checker.typeToString(type, undefined, flags)
        }
      } else if (
        tsModule.isFunctionDeclaration(declaration) ||
        tsModule.isMethodDeclaration(declaration) ||
        tsModule.isGetAccessorDeclaration(declaration)
      ) {
        if (
          !declaration.type &&
          declaration.body &&
          node.typeInfo.callSignatures?.length === 1
        ) {
          const signature = checker.getSignatureFromDeclaration(declaration)
          if (signature) {
            node.typeInfo.signature = tsModule.isGetAccessorDeclaration(
              declaration,
            )
              ? checker.typeToString(
                  signature.getReturnType(),
                  undefined,
                  flags,
                )
              : checker.signatureToString(signature, undefined, flags)
          }
        }
      } else if (tsModule.isModuleDeclaration(declaration)) {
        const symbol = checker.getSymbolAtLocation(declaration.name)
        if (symbol) namespaces.push({ node, symbol })
      }
    }
    tsModule.forEachChild(declaration, visit)
  }
  visit(sourceFile)

  // Keep all declarations and give aliased declarations their public paths.
  for (const { node, symbol } of namespaces) {
    const entries = checker.getExportsOfModule(symbol)
    const names = new Set(entries.map((entry) => entry.getName()))
    for (const entry of entries) {
      const { target, typeOnly } = resolveExport(entry, checker, tsModule)
      const decl = target
        .getDeclarations()
        ?.find((decl) => decl.getSourceFile() === sourceFile)
      const localName = decl && tsModule.getNameOfDeclaration(decl)
      const local = localName && byName.get(localName.getStart(sourceFile))
      if (!local) continue

      const name = entry.getName()
      const modifiers = new Set([...local.modifiers, 'exported'] as const)
      if (typeOnly) modifiers.add('type-only-export')

      const previous = node.children.get(name)
      if (previous && previous !== local) {
        // A public alias may have the same name as a different local declaration.
        let key = `\0${name}`
        while (names.has(key) || node.children.has(key)) key = `\0${key}`
        node.children.set(key, previous)
      }
      if (local.parent === node.path && !names.has(local.name))
        node.children.delete(local.name)
      node.children.set(name, { ...local, name, modifiers })
    }
  }
}
