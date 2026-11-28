import {
  AST_NODE_TYPES,
  type TSESTree,
} from '@typescript-eslint/typescript-estree'
import type * as ts from 'typescript'
import type { AnalyzableNode } from '../types.js'
import { extractBasicTypeInfo, extractMemberTypeInfo } from './extractors.js'

type NamespaceExport = {
  node: AnalyzableNode
  symbol: ts.Symbol
  typeOnly: boolean
}

type NamespaceSurface = {
  valuesOnly: boolean
  exports: Map<string, NamespaceExport>
}

export function resolveAlias(
  symbol: ts.Symbol,
  checker: ts.TypeChecker,
  tsModule: typeof ts,
): ts.Symbol {
  return symbol.flags & tsModule.SymbolFlags.Alias
    ? checker.getAliasedSymbol(symbol)
    : symbol
}

export function publicPath(name: string, parent?: string): string {
  if (/^[$_\p{ID_Start}][$\p{ID_Continue}\u200c\u200d]*$/u.test(name)) {
    return parent ? `${parent}.${name}` : name
  }
  return `${parent ?? ''}[${JSON.stringify(name)}]`
}

function isTypeOnlyAlias(
  symbol: ts.Symbol,
  checker: ts.TypeChecker,
  tsModule: typeof ts,
): boolean {
  const seen = new Set<ts.Symbol>()
  while (symbol.flags & tsModule.SymbolFlags.Alias && !seen.has(symbol)) {
    seen.add(symbol)
    if (
      symbol
        .getDeclarations()
        ?.some((decl) =>
          tsModule.isExportSpecifier(decl)
            ? decl.isTypeOnly || decl.parent.parent.isTypeOnly
            : tsModule.isImportEqualsDeclaration(decl) && decl.isTypeOnly,
        )
    )
      return true
    const target = checker.getImmediateAliasedSymbol(symbol)
    if (!target) break
    symbol = target
  }
  return false
}

/** Projects namespace exports and the declarations used by their signatures. */
export function createNamespaceProjector(
  nodes: ReadonlyMap<string, AnalyzableNode>,
  sourceFile: ts.SourceFile,
  checker: ts.TypeChecker,
  tsModule: typeof ts,
): (
  node: AnalyzableNode,
  symbol: ts.Symbol,
  publicName: string,
) => AnalyzableNode {
  const source = sourceFile.text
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

  const scanner = tsModule.createScanner(tsModule.ScriptTarget.Latest, true)
  function normalizeTokens(text: string): string {
    scanner.setText(text)
    const tokens: string[] = []
    while (scanner.scan() !== tsModule.SyntaxKind.EndOfFileToken) {
      tokens.push(scanner.getTokenText())
    }
    return tokens.join(' ')
  }

  return (node, symbol, publicName) => {
    if (node.kind !== 'namespace') return node

    const visited = new Map<AnalyzableNode, ts.Symbol>()
    const visitedTypes = new Set<ts.Type>()
    const surfaces = new Map<AnalyzableNode, NamespaceSurface>()
    const exported = new Set<AnalyzableNode>()
    const referenced = new Set<AnalyzableNode>()
    const references = new Map<number, { end: number; symbol: ts.Symbol }>()
    let uncertain = false

    function followSymbol(target: ts.Symbol): void {
      const local = getLocalNode(target)
      if (!local) return
      referenced.add(local)
      visitDeclaration(local, target, true)
    }

    function visitType(type: ts.Type, depth = 0): void {
      if (visitedTypes.has(type)) return
      // Recursive generic types can produce distinct instantiations indefinitely.
      if (depth >= 64) {
        uncertain = true
        return
      }
      visitedTypes.add(type)

      const visitComponent = (component: ts.Type) =>
        visitType(component, depth + 1)
      if (type.aliasSymbol) followSymbol(type.aliasSymbol)
      type.aliasTypeArguments?.forEach(visitComponent)
      const target = type.getSymbol()
      if (target) followSymbol(target)

      if (type.isUnionOrIntersection()) {
        type.types.forEach(visitComponent)
      }
      if (type.flags & tsModule.TypeFlags.Object) {
        const flags = (type as ts.ObjectType).objectFlags
        if (flags & tsModule.ObjectFlags.Reference) {
          checker
            .getTypeArguments(type as ts.TypeReference)
            .forEach(visitComponent)
        }
        if (
          flags &
          (tsModule.ObjectFlags.Anonymous | tsModule.ObjectFlags.Mapped)
        ) {
          if (target && getLocalNode(target)) return
          for (const property of type.getProperties())
            visitComponent(checker.getTypeOfSymbol(property))
          for (const signature of [
            ...type.getCallSignatures(),
            ...type.getConstructSignatures(),
          ]) {
            visitComponent(signature.getReturnType())
            for (const parameter of signature.getParameters())
              visitComponent(checker.getTypeOfSymbol(parameter))
          }
          for (const index of checker.getIndexInfosOfType(type)) {
            visitComponent(index.keyType)
            visitComponent(index.type)
          }
        }
      }
      // Preserve dependencies when the inferred surface cannot be resolved.
      if (
        type.flags &
        (tsModule.TypeFlags.Any |
          tsModule.TypeFlags.Conditional |
          tsModule.TypeFlags.IndexedAccess)
      ) {
        uncertain = true
      }
    }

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
          const target = resolveAlias(referenceSymbol, checker, tsModule)
          references.set(reference.getStart(sourceFile), {
            end: reference.end,
            symbol: target,
          })
          followSymbol(target)
        } else {
          uncertain = true
        }
      }

      if (
        tsModule.isFunctionLike(part) &&
        !part.type &&
        'body' in part &&
        part.body
      ) {
        const signature = checker.getSignatureFromDeclaration(part)
        if (signature) visitType(signature.getReturnType())
        else uncertain = true
      }

      const initializer =
        tsModule.isVariableDeclaration(part) ||
        tsModule.isPropertyDeclaration(part) ||
        tsModule.isParameter(part)
          ? part.initializer
          : undefined
      if (initializer && 'type' in part && !part.type) {
        visitType(checker.getTypeAtLocation(part))
      }
      tsModule.forEachChild(part, (child) => {
        if (child !== initializer) visitSignature(child)
      })
    }

    function visitDeclaration(
      local: AnalyzableNode,
      resolved: ts.Symbol,
      valuesOnly: boolean,
    ): void {
      if (local.kind !== 'namespace') {
        if (visited.has(local)) return
        visited.set(local, resolved)
        for (const declaration of resolved.getDeclarations() ?? []) {
          if (declaration.getSourceFile() === sourceFile)
            visitSignature(declaration)
        }
        return
      }

      const previous = surfaces.get(local)
      if (previous && (!previous.valuesOnly || valuesOnly)) return
      const surface: NamespaceSurface = { valuesOnly, exports: new Map() }
      surfaces.set(local, surface)
      for (const member of checker.getExportsOfModule(resolved)) {
        const target = resolveAlias(member, checker, tsModule)
        const child = getLocalNode(target)
        if (!child) continue
        const hasValue = (target.flags & tsModule.SymbolFlags.Value) !== 0
        const typeOnly = hasValue && isTypeOnlyAlias(member, checker, tsModule)
        if (valuesOnly && (!hasValue || typeOnly)) continue
        surface.exports.set(member.getName(), {
          node: child,
          symbol: target,
          typeOnly,
        })
        exported.add(child)
        visitDeclaration(child, target, valuesOnly)
      }
    }

    visitDeclaration(node, symbol, false)

    const dependencies = new Map<AnalyzableNode, Set<AnalyzableNode>>()
    function retainPath(local: AnalyzableNode): void {
      if (local === node || exported.has(local)) return
      const parent = (local.parent && nodes.get(local.parent)) || node
      const children = dependencies.get(parent) ?? new Set()
      if (children.has(local)) return
      children.add(local)
      dependencies.set(parent, children)
      retainPath(parent)
    }
    function retainUnresolvedMembers(local: AnalyzableNode): void {
      if (local.kind !== 'namespace' || surfaces.get(local)?.valuesOnly) return
      for (const child of local.children.values()) {
        referenced.add(child)
        retainUnresolvedMembers(child)
      }
    }
    if (uncertain) retainUnresolvedMembers(node)
    for (const local of referenced) retainPath(local)

    const aliases = new Map<ts.Symbol, string>()
    function collectPublicNames(
      local: AnalyzableNode,
      path: string,
      ancestors: Set<AnalyzableNode>,
    ): void {
      if (ancestors.has(local)) return
      ancestors.add(local)
      for (const [name, entry] of surfaces.get(local)?.exports ?? []) {
        const childPath = publicPath(name, path)
        const alias = aliases.get(entry.symbol)
        if (!alias || childPath < alias) aliases.set(entry.symbol, childPath)
        collectPublicNames(entry.node, childPath, ancestors)
      }
      ancestors.delete(local)
    }
    const rootPath = publicPath(publicName)
    aliases.set(symbol, rootPath)
    collectPublicNames(node, rootPath, new Set())

    const substitutions = [...references]
      .flatMap(([start, { end, symbol }]) => {
        const alias = aliases.get(symbol)
        return alias ? [{ start, end, alias }] : []
      })
      .sort((a, b) => a.start - b.start)
    function rewrite(start: number, end: number): string {
      let result = ''
      let cursor = start
      let lo = 0
      let hi = substitutions.length
      while (lo < hi) {
        const mid = (lo + hi) >>> 1
        if (substitutions[mid]!.start < start) lo = mid + 1
        else hi = mid
      }
      for (let index = lo; index < substitutions.length; index++) {
        const substitution = substitutions[index]!
        if (substitution.start < cursor) continue
        if (substitution.start >= end) break
        if (substitution.end > end) continue
        result += source.slice(cursor, substitution.start) + substitution.alias
        cursor = substitution.end
      }
      return result + source.slice(cursor, end)
    }
    const readTypeText = ({ range: [start, end] }: TSESTree.Node) =>
      rewrite(start, end)

    function refineDeclaration(local: AnalyzableNode): AnalyzableNode {
      const ast = local.astNode
      if (!ast) return local
      if (ast.type === AST_NODE_TYPES.TSEnumDeclaration) {
        const declaration = visited
          .get(local)
          ?.getDeclarations()
          ?.find(tsModule.isEnumDeclaration)
        if (!declaration) return local
        const values = new Map(
          declaration.members.map((member, index) => {
            const value = checker.getConstantValue(member)
            const signature =
              value !== undefined
                ? JSON.stringify(value)
                : member.initializer
                  ? normalizeTokens(member.initializer.getText(sourceFile))
                  : `implicit value at index ${index}`
            return [member.name.getStart(sourceFile), signature] as const
          }),
        )
        const children = new Map(
          [...local.children].map(([key, child]) => {
            const member = child.astNode
            const signature =
              member?.type === AST_NODE_TYPES.TSEnumMember
                ? values.get(member.id.range[0])
                : undefined
            return [
              key,
              signature === undefined
                ? child
                : { ...child, typeInfo: { ...child.typeInfo, signature } },
            ]
          }),
        )
        return { ...local, children }
      }
      if (
        ast.type === AST_NODE_TYPES.ClassDeclaration ||
        ast.type === AST_NODE_TYPES.TSInterfaceDeclaration
      ) {
        const readHeaderType = (type: TSESTree.Node) =>
          normalizeTokens(readTypeText(type))
        const header = normalizeTokens(
          rewrite(ast.id?.range[1] ?? ast.range[0], ast.body.range[0]),
        )
        const signature = header ? `${local.kind} ${header}` : local.kind
        const typeParameters =
          ast.type === AST_NODE_TYPES.TSInterfaceDeclaration
            ? extractBasicTypeInfo(source, ast, readHeaderType).typeParameters
            : local.typeInfo.typeParameters
        const heritage =
          ast.type === AST_NODE_TYPES.TSInterfaceDeclaration
            ? ast.extends?.map(({ expression }) => readHeaderType(expression))
            : ast.superClass && [readHeaderType(ast.superClass)]
        const implemented =
          ast.type === AST_NODE_TYPES.ClassDeclaration
            ? ast.implements?.map(({ expression }) =>
                readHeaderType(expression),
              )
            : undefined
        const membersBySignatureStart = new Map(
          ast.body.body.map((member) => [
            member.type === AST_NODE_TYPES.MethodDefinition ||
            member.type === AST_NODE_TYPES.TSAbstractMethodDefinition
              ? member.value.range[0]
              : member.range[0],
            member,
          ]),
        )
        const children = new Map<string, AnalyzableNode>()
        for (const [key, child] of local.children) {
          if (!child.astNode) {
            children.set(key, child)
            continue
          }
          const typeInfo = extractMemberTypeInfo(
            source,
            child.astNode,
            readTypeText,
          )
          const signatures = child.typeInfo.callSignatures
          if (signatures && signatures.length > 1) {
            typeInfo.callSignatures = signatures.map((signature) => {
              const member = membersBySignatureStart.get(
                signature.location.start.offset,
              )
              return (
                (member &&
                  extractMemberTypeInfo(source, member, readTypeText)
                    .callSignatures?.[0]) ??
                signature
              )
            })
            typeInfo.signature = typeInfo.callSignatures
              .map(({ normalized }) => normalized)
              .join('; ')
          }
          children.set(key, { ...child, typeInfo })
        }
        return {
          ...local,
          children,
          extends: heritage ?? undefined,
          implements: implemented,
          typeInfo: { ...local.typeInfo, signature, typeParameters },
        }
      }
      if (
        local.kind === 'function' ||
        local.kind === 'type-alias' ||
        local.kind === 'variable'
      ) {
        const typeInfo = extractBasicTypeInfo(source, ast, readTypeText)
        return { ...local, typeInfo }
      }
      return local
    }

    function project(
      local: AnalyzableNode,
      ancestors: Set<AnalyzableNode>,
    ): AnalyzableNode {
      if (local.kind !== 'namespace') return refineDeclaration(local)
      const children = new Map<string, AnalyzableNode>()
      if (ancestors.has(local)) return { ...local, children }

      ancestors.add(local)
      for (const [name, entry] of surfaces.get(local)?.exports ?? []) {
        const member = project(entry.node, ancestors)
        const modifiers = new Set(member.modifiers)
        modifiers.add('exported')
        if (entry.typeOnly) modifiers.add('type-only-export')
        children.set(name, { ...member, name, modifiers })
      }
      for (const child of dependencies.get(local) ?? []) {
        // A local name can also be the public alias of a different declaration.
        let key = child.name
        while (children.has(key)) key = `\0${key}`
        const member = project(child, ancestors)
        const modifiers = new Set(member.modifiers)
        modifiers.delete('exported')
        children.set(key, { ...member, modifiers })
      }
      ancestors.delete(local)
      return { ...local, children }
    }

    return project(node, new Set())
  }
}
