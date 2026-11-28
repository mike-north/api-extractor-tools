import { AST_NODE_TYPES } from '@typescript-eslint/typescript-estree'
import type * as ts from 'typescript'
import type { AnalyzableNode } from '../types.js'

export function resolveAlias(
  symbol: ts.Symbol,
  checker: ts.TypeChecker,
  tsModule: typeof ts,
): ts.Symbol {
  return symbol.flags & tsModule.SymbolFlags.Alias
    ? checker.getAliasedSymbol(symbol)
    : symbol
}

/** Projects the public exports and signature dependencies of a namespace. */
export function createNamespaceProjector(
  nodes: ReadonlyMap<string, AnalyzableNode>,
  sourceFile: ts.SourceFile,
  checker: ts.TypeChecker,
  tsModule: typeof ts,
): (node: AnalyzableNode, symbol: ts.Symbol) => AnalyzableNode {
  const nodesByNameOffset = new Map<number, AnalyzableNode>()
  for (const node of nodes.values()) {
    const ast = node.astNode
    if (ast && 'id' in ast && ast.id?.type === AST_NODE_TYPES.Identifier) {
      nodesByNameOffset.set(ast.id.range[0], node)
    }
  }

  function getLocalNode(symbol: ts.Symbol): AnalyzableNode | undefined {
    for (const declaration of symbol.getDeclarations() ?? []) {
      if (declaration.getSourceFile() !== sourceFile) continue
      const name = tsModule.getNameOfDeclaration(declaration)
      const node = name && nodesByNameOffset.get(name.getStart(sourceFile))
      if (node) return node
    }
    return undefined
  }

  return (node, symbol) => {
    if (node.kind !== 'namespace') return node

    const visited = new Set<AnalyzableNode>()
    const referenced = new Set<AnalyzableNode>()
    const exported = new Set<AnalyzableNode>()
    const namespaceExports = new Map<string, Map<string, AnalyzableNode>>()

    function visitSignature(part: ts.Node): void {
      if (
        tsModule.isBlock(part) ||
        tsModule.isClassStaticBlockDeclaration(part) ||
        (tsModule.canHaveModifiers(part) &&
          tsModule
            .getModifiers(part)
            ?.some(
              (modifier) =>
                modifier.kind === tsModule.SyntaxKind.PrivateKeyword,
            )) ||
        (tsModule.isClassElement(part) &&
          part.name &&
          tsModule.isPrivateIdentifier(part.name))
      ) {
        return
      }

      const reference = tsModule.isTypeReferenceNode(part)
        ? part.typeName
        : tsModule.isTypeQueryNode(part)
          ? part.exprName
          : tsModule.isExpressionWithTypeArguments(part) ||
              tsModule.isComputedPropertyName(part)
            ? part.expression
            : undefined
      if (reference) {
        const referenceSymbol = checker.getSymbolAtLocation(reference)
        if (referenceSymbol) {
          const resolved = resolveAlias(referenceSymbol, checker, tsModule)
          const local = getLocalNode(resolved)
          if (local) {
            referenced.add(local)
            visitDeclaration(local, resolved)
          }
        }
      }

      // Initializers belong to the implementation. Follow declaration types.
      const initializer =
        tsModule.isVariableDeclaration(part) ||
        tsModule.isPropertyDeclaration(part) ||
        tsModule.isParameter(part)
          ? part.initializer
          : undefined
      tsModule.forEachChild(part, (child) => {
        if (child !== initializer) visitSignature(child)
      })
    }

    function visitDeclaration(
      local: AnalyzableNode,
      resolved: ts.Symbol,
    ): void {
      if (visited.has(local)) return
      visited.add(local)
      if (local.kind === 'namespace') {
        const members = new Map<string, AnalyzableNode>()
        namespaceExports.set(local.path, members)
        for (const member of checker.getExportsOfModule(resolved)) {
          const target = resolveAlias(member, checker, tsModule)
          const child = getLocalNode(target)
          if (!child) continue
          members.set(member.getName(), child)
          exported.add(child)
          visitDeclaration(child, target)
        }
      } else {
        for (const declaration of resolved.getDeclarations() ?? []) {
          if (declaration.getSourceFile() === sourceFile) {
            visitSignature(declaration)
          }
        }
      }
    }

    visitDeclaration(node, symbol)

    // Retain the local paths of signature dependencies that have no export.
    const retained = new Set<AnalyzableNode>()
    for (const local of referenced) {
      if (exported.has(local)) continue
      let ancestor: AnalyzableNode | undefined = local
      while (ancestor && !retained.has(ancestor)) {
        retained.add(ancestor)
        ancestor = ancestor.parent ? nodes.get(ancestor.parent) : undefined
      }
    }

    function project(
      local: AnalyzableNode,
      ancestors: Set<AnalyzableNode>,
    ): AnalyzableNode {
      if (local.kind !== 'namespace') return local
      const children = new Map<string, AnalyzableNode>()
      if (ancestors.has(local)) return { ...local, children }

      ancestors.add(local)
      const members =
        namespaceExports.get(local.path) ?? new Map<string, AnalyzableNode>()
      for (const [name, child] of members) {
        children.set(name, { ...project(child, ancestors), name })
      }
      for (const [name, child] of local.children) {
        if (
          retained.has(child) &&
          !exported.has(child) &&
          !children.has(name)
        ) {
          children.set(name, project(child, ancestors))
        }
      }
      ancestors.delete(local)
      return { ...local, children }
    }

    return project(node, new Set())
  }
}
