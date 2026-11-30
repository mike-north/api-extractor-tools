import type * as ts from 'typescript'
import type { AnalyzableNode } from '../types.js'
import { createDeclarationTypeResolver } from './member-types.js'

type DeclarationNode = NonNullable<AnalyzableNode['astNode']>
const declarationTypes = new WeakMap<
  DeclarationNode,
  () => string | undefined
>()

export function declarationType(node: DeclarationNode): string | undefined {
  return declarationTypes.get(node)?.()
}

const namespaceValue = Symbol('namespace value')
const identity = Symbol('declaration identity')
const shadowedLocal = Symbol('shadowed local declaration')
const referencedOutsideDeclaration = Symbol('referenced outside declaration')

interface DeclarationIdentity {
  path: string
  nominal: boolean
  publiclyReachable: boolean
}

type BoundNode = AnalyzableNode & {
  [namespaceValue]?: boolean
  [identity]?: DeclarationIdentity
  [shadowedLocal]?: true
  [referencedOutsideDeclaration]?: true
}

export function hasNamespaceValue(node: BoundNode): boolean | undefined {
  return node[namespaceValue]
}

export function declarationIdentity(
  node: BoundNode,
): DeclarationIdentity | undefined {
  return node[identity]
}

export function isShadowedLocal(node: BoundNode): boolean {
  return node[shadowedLocal] === true
}

export function isReferencedOutsideDeclaration(node: BoundNode): boolean {
  return node[referencedOutsideDeclaration] === true
}

export function bindDeclarationIdentity(
  node: BoundNode,
  path: string,
  target: ts.Symbol,
  checker: ts.TypeChecker,
  tsModule: typeof ts,
  publiclyReachable: boolean,
): void {
  const declaration = target.valueDeclaration
  if (
    !declaration ||
    (!tsModule.isClassDeclaration(declaration) &&
      !tsModule.isVariableDeclaration(declaration) &&
      !tsModule.isEnumDeclaration(declaration))
  )
    return
  const nominal =
    tsModule.isEnumDeclaration(declaration) ||
    (tsModule.isVariableDeclaration(declaration) &&
      (checker.getTypeOfSymbolAtLocation(target, declaration).flags &
        tsModule.TypeFlags.UniqueESSymbol) !==
        0) ||
    (tsModule.isClassDeclaration(declaration) &&
      checker
        .getDeclaredTypeOfSymbol(target)
        .getProperties()
        .some((property) =>
          property.getDeclarations()?.some((member) => {
            const name = tsModule.getNameOfDeclaration(member)
            return (
              (name !== undefined && tsModule.isPrivateIdentifier(name)) ||
              (tsModule.getCombinedModifierFlags(member) &
                (tsModule.ModifierFlags.Private |
                  tsModule.ModifierFlags.Protected)) !==
                0
            )
          }),
        ))
  node[identity] = { path, nominal, publiclyReachable }
}

export function exportPath(name: string, parent?: string): string {
  if (/^[$_\p{ID_Start}][$\p{ID_Continue}\u200c\u200d]*$/u.test(name)) {
    return parent ? `${parent}.${name}` : name
  }
  return `${parent ?? ''}[${JSON.stringify(name)}]`
}

function rebaseNamespaceExport(
  node: BoundNode,
  name: string,
  parent: string,
  parentIsNamespace = true,
  ancestors = new Set<AnalyzableNode['astNode']>(),
): BoundNode {
  const path = parentIsNamespace
    ? exportPath(name, parent)
    : `${parent}.${name}`
  const children = new Map<string, AnalyzableNode>()
  if (node.astNode && ancestors.has(node.astNode)) {
    return { ...node, name, path, parent, children }
  }
  if (node.astNode) ancestors.add(node.astNode)
  for (const [key, child] of node.children) {
    children.set(
      key,
      rebaseNamespaceExport(
        child,
        child.name,
        path,
        node.kind === 'namespace',
        ancestors,
      ),
    )
  }
  if (node.astNode) ancestors.delete(node.astNode)
  return { ...node, name, path, parent, children }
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
  const resolveType = createDeclarationTypeResolver(checker, tsModule)
  const containers = new Map<number, ts.Declaration>()
  const byName = new Map<number, BoundNode>()
  const byPath = new Map<string, BoundNode>()
  function index(node: AnalyzableNode): void {
    byPath.set(node.path, node)
    const ast = node.astNode
    const name = ast && ('id' in ast ? ast.id : 'key' in ast ? ast.key : ast)
    if (name) {
      const offset = name.range[0]
      byName.set(offset, node)
      if (
        ast &&
        (node.kind === 'class' ||
          node.kind === 'interface' ||
          node.kind === 'enum' ||
          node.kind === 'namespace' ||
          node.kind === 'type-alias')
      ) {
        declarationTypes.set(ast, () => {
          const declaration = containers.get(offset)
          if (!declaration) return undefined
          try {
            return resolveType(declaration)
          } catch {
            return undefined
          }
        })
      }
    }
    for (const child of node.children.values()) index(child)
  }
  for (const node of roots) {
    if (!node.parent) index(node)
  }

  const namespaces: Array<{ node: AnalyzableNode; symbol: ts.Symbol }> = []
  const declarations = new Map<ts.Symbol, ts.Node>()
  const boundSymbols = new Map<ts.Symbol, BoundNode>()
  const privateMembers = new Map<ts.Symbol, BoundNode[]>()
  function visit(declaration: ts.Node, namespacePath?: string): void {
    const name = (declaration as ts.NamedDeclaration).name
    if (
      name &&
      (tsModule.isClassDeclaration(declaration) ||
        tsModule.isInterfaceDeclaration(declaration) ||
        tsModule.isModuleDeclaration(declaration) ||
        tsModule.isEnumDeclaration(declaration) ||
        tsModule.isTypeAliasDeclaration(declaration))
    ) {
      containers.set(name.getStart(sourceFile), declaration)
    }
    const moduleName =
      tsModule.isModuleDeclaration(declaration) &&
      (tsModule.isIdentifier(declaration.name) ||
        tsModule.isStringLiteral(declaration.name))
        ? declaration.name.text
        : undefined
    const modulePath = moduleName
      ? namespacePath
        ? `${namespacePath}.${moduleName}`
        : moduleName
      : undefined
    const node =
      name &&
      (byName.get(name.getStart(sourceFile)) ||
        (modulePath ? byPath.get(modulePath) : undefined))
    if (node) {
      const symbol = checker.getSymbolAtLocation(name)
      if (symbol) {
        declarations.set(symbol, name)
        boundSymbols.set(symbol, node)
        if (tsModule.isClassDeclaration(declaration)) {
          privateMembers.set(
            symbol,
            [...node.children.values()].filter((child) =>
              child.modifiers.has('private'),
            ),
          )
        }
      }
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
        if (symbol) {
          const type = checker.getTypeOfSymbolAtLocation(symbol, declaration)
          node[namespaceValue] = (type.flags & tsModule.TypeFlags.Any) === 0
          namespaces.push({ node, symbol })
        }
      }
    }
    tsModule.forEachChild(declaration, (child) =>
      visit(child, modulePath ?? namespacePath),
    )
  }
  visit(sourceFile)

  function markPrivateMembers(symbol: ts.Symbol | undefined): void {
    if (!symbol) return
    for (const member of privateMembers.get(symbol) ?? []) {
      member[referencedOutsideDeclaration] = true
    }
  }

  function markAllPrivateMembers(): void {
    for (const symbol of privateMembers.keys()) markPrivateMembers(symbol)
  }

  function resolveReferenceSymbol(symbol: ts.Symbol | undefined) {
    if (!symbol) return undefined
    const seen = new Set<ts.Symbol>()
    while (symbol.flags & tsModule.SymbolFlags.Alias) {
      if (seen.has(symbol)) return undefined
      seen.add(symbol)
      try {
        const target = checker.getAliasedSymbol(symbol)
        if (!target || target === symbol) return undefined
        symbol = target
      } catch {
        return undefined
      }
    }
    return symbol
  }

  function recordReferences(
    current: ts.Node,
    insideType = false,
    containingClass?: ts.Symbol,
  ): void {
    insideType ||= tsModule.isTypeNode(current)
    if (tsModule.isClassDeclaration(current) && current.name) {
      containingClass = checker.getSymbolAtLocation(current.name)
    }
    const symbol = checker.getSymbolAtLocation(current)
    const resolvedSymbol = resolveReferenceSymbol(symbol)
    const declaration = symbol && declarations.get(symbol)
    if (symbol && declaration && current !== declaration) {
      const node = boundSymbols.get(symbol)
      if (node) node[referencedOutsideDeclaration] = true
    }
    if (insideType) {
      markPrivateMembers(resolvedSymbol)
      if (current.kind === tsModule.SyntaxKind.ThisType)
        markPrivateMembers(containingClass)
      if (
        !resolvedSymbol &&
        (tsModule.isIdentifier(current) ||
          tsModule.isQualifiedName(current) ||
          tsModule.isImportTypeNode(current) ||
          tsModule.isTypeQueryNode(current))
      ) {
        markAllPrivateMembers()
      }
    }
    tsModule.forEachChild(current, (child) =>
      recordReferences(child, insideType, containingClass),
    )
  }
  recordReferences(sourceFile)

  // Keep all declarations and give aliased declarations their public paths.
  const namespaceExports: Array<{
    node: AnalyzableNode
    name: string
    local: BoundNode
    target: ts.Symbol
    modifiers: BoundNode['modifiers']
  }> = []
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
        const shadowed: BoundNode = { ...previous, [shadowedLocal]: true }
        node.children.set(key, shadowed)
      }
      if (local.parent === node.path && !names.has(local.name))
        node.children.delete(local.name)
      namespaceExports.push({ node, name, local, target, modifiers })
      node.children.set(name, { ...local, name, modifiers })
    }
  }
  namespaceExports.sort(
    (left, right) =>
      right.node.path.split('.').length - left.node.path.split('.').length,
  )
  for (const { node, name, local, target, modifiers } of namespaceExports) {
    const exported = {
      ...rebaseNamespaceExport(local, name, node.path),
      modifiers,
    }
    const publiclyReachable = namespaceExports.some(
      (candidate) =>
        candidate.node === node &&
        candidate.name !== name &&
        candidate.target === target,
    )
    bindDeclarationIdentity(
      exported,
      local.path,
      target,
      checker,
      tsModule,
      publiclyReachable,
    )
    node.children.set(name, exported)
  }
}
