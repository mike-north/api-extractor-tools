import { AST_NODE_TYPES } from '@typescript-eslint/typescript-estree'
import type * as ts from 'typescript'
import type { AnalyzableNode } from '../types.js'
import {
  getDeclarationIdentifier,
  overloadImplementation,
} from './declaration-extraction.js'
import { createDeclarationTypeResolver } from './member-types.js'
import { exportPath } from './source-location.js'

type DeclarationNode = NonNullable<AnalyzableNode['astNode']>
const declarationTypes = new WeakMap<
  DeclarationNode,
  () => string | undefined
>()
const declarationSymbols = new WeakMap<DeclarationNode, ts.Symbol>()

/**
 * Returns the resolved type text recorded for a declaration node, if any.
 * @internal
 */
export function declarationType(node: DeclarationNode): string | undefined {
  return declarationTypes.get(node)?.()
}

/**
 * Returns the TypeScript symbol recorded for a declaration node, if any.
 * @internal
 */
export function declarationSymbol(
  node: DeclarationNode,
): ts.Symbol | undefined {
  return declarationSymbols.get(node)
}

const namespaceValue = Symbol('namespace value')
const identity = Symbol('declaration identity')
const shadowedLocal = Symbol('shadowed local declaration')
const previouslyOmitted = Symbol('previously omitted declaration')
const referencedOutsideDeclaration = Symbol('referenced outside declaration')

interface DeclarationIdentity {
  path: string
  nominal: boolean
}

type BoundNode = AnalyzableNode & {
  [namespaceValue]?: boolean
  [identity]?: DeclarationIdentity
  [shadowedLocal]?: number
  [previouslyOmitted]?: true
  [referencedOutsideDeclaration]?: true
}

/**
 * Returns whether a namespace node also has a runtime value, or `undefined`
 * when that was not determined.
 * @internal
 */
export function hasNamespaceValue(node: BoundNode): boolean | undefined {
  return node[namespaceValue]
}

/**
 * Returns the identity recorded for a class or variable declaration, if any.
 * @internal
 */
export function declarationIdentity(
  node: BoundNode,
): DeclarationIdentity | undefined {
  return node[identity]
}

/**
 * Returns the display suffix that tells a shadowed local declaration apart from
 * the exported one, or an empty string.
 * @internal
 */
export function localPathSuffix(node: BoundNode): string {
  const count = node[shadowedLocal]
  return count === undefined
    ? ''
    : count === 1
      ? ' (local)'
      : ` (local ${count})`
}

/**
 * Returns whether the declaration was flagged as previously omitted from the
 * analyzed exports, such as an anonymous default-exported class.
 * @internal
 */
export function wasPreviouslyOmitted(node: BoundNode): boolean {
  return node[previouslyOmitted] === true
}

/**
 * Returns whether the declaration is referenced from outside its own
 * declaration.
 * @internal
 */
export function isReferencedOutsideDeclaration(node: BoundNode): boolean {
  return node[referencedOutsideDeclaration] === true
}

/**
 * Records the export path of a class or variable declaration and whether its
 * type is nominal: a unique symbol, or a class with private or protected
 * members.
 * @internal
 */
export function bindDeclarationIdentity(
  node: BoundNode,
  path: string,
  target: ts.Symbol,
  checker: ts.TypeChecker,
  tsModule: typeof ts,
): void {
  const declaration = target.valueDeclaration
  if (
    !declaration ||
    (!tsModule.isClassDeclaration(declaration) &&
      !tsModule.isVariableDeclaration(declaration))
  )
    return
  const nominal =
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
  node[identity] = { path, nominal }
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

/**
 * Lists the exports of a module symbol. A module with an `export =` assignment
 * lists only that assignment.
 * @internal
 */
export function getModuleExports(
  symbol: ts.Symbol,
  checker: ts.TypeChecker,
  tsModule: typeof ts,
): ts.Symbol[] {
  // The checker lists the assigned value's exports, omitting the value itself.
  const assignment = symbol.exports?.get(
    tsModule.InternalSymbolName.ExportEquals,
  )
  return assignment ? [assignment] : checker.getExportsOfModule(symbol)
}

/**
 * Follows an exported symbol through its aliases to the symbol it names, and
 * reports whether it was exported as an alias and only as a type.
 * @internal
 */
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

function referencedSymbols(
  roots: Iterable<ts.Symbol>,
  exportsBySymbol: ReadonlyMap<ts.Symbol, ts.Symbol[]>,
  sourceFile: ts.SourceFile,
  checker: ts.TypeChecker,
  tsModule: typeof ts,
): Set<ts.Symbol> {
  const symbols = new Set<ts.Symbol>()
  const types = new Set<ts.Type>()
  const pendingSymbols = [...roots]
  const pendingTypes: ts.Type[] = []

  function visitSymbol(symbol: ts.Symbol): void {
    if (symbols.has(symbol)) return
    const declaration = symbol.valueDeclaration ?? symbol.declarations?.[0]
    if (declaration?.getSourceFile() !== sourceFile) return
    symbols.add(symbol)
    for (const exported of exportsBySymbol.get(symbol) ?? [])
      pendingSymbols.push(exported)
    pendingTypes.push(checker.getTypeOfSymbolAtLocation(symbol, declaration))
    if (symbol.flags & tsModule.SymbolFlags.Type) {
      pendingTypes.push(checker.getDeclaredTypeOfSymbol(symbol))
    }
  }
  function visitType(type: ts.Type): void {
    if (types.has(type)) return
    types.add(type)
    const symbol = type.getSymbol()
    if (symbol) pendingSymbols.push(symbol)
    for (const argument of type.aliasTypeArguments ?? [])
      pendingTypes.push(argument)
    if (type.aliasSymbol) {
      pendingSymbols.push(type.aliasSymbol)
      // Recursive aliases can produce arbitrarily many instantiated types.
      if (type !== checker.getDeclaredTypeOfSymbol(type.aliasSymbol)) return
    }
    if (type.isUnionOrIntersection()) {
      for (const member of type.types) pendingTypes.push(member)
    }
    if (type.isTypeParameter()) {
      const constraint = type.getConstraint()
      if (constraint) pendingTypes.push(constraint)
      const defaultType = type.getDefault()
      if (defaultType) pendingTypes.push(defaultType)
    }
    if (!(type.flags & tsModule.TypeFlags.Object)) return
    if ((type as ts.ObjectType).objectFlags & tsModule.ObjectFlags.Reference) {
      const reference = type as ts.TypeReference
      for (const argument of checker.getTypeArguments(reference)) {
        pendingTypes.push(argument)
      }
      if (reference.target !== reference) {
        pendingTypes.push(reference.target)
        return
      }
    }
    for (const property of type.getProperties()) pendingSymbols.push(property)
    for (const { keyType, type: value } of checker.getIndexInfosOfType(type)) {
      pendingTypes.push(keyType, value)
    }
    for (const signature of [
      ...type.getCallSignatures(),
      ...type.getConstructSignatures(),
    ]) {
      if (signature.thisParameter) pendingSymbols.push(signature.thisParameter)
      for (const parameter of signature.getParameters())
        pendingSymbols.push(parameter)
      for (const parameter of signature.getTypeParameters() ?? [])
        pendingTypes.push(parameter)
      pendingTypes.push(signature.getReturnType())
    }
  }
  while (pendingSymbols.length || pendingTypes.length) {
    const symbol = pendingSymbols.pop()
    if (symbol) visitSymbol(symbol)
    else visitType(pendingTypes.pop()!)
  }
  return symbols
}

/**
 * Resolves inferred signatures and enum values directly from their declarations.
 * @internal
 */
export function bindDeclarations(
  roots: Map<string, AnalyzableNode>,
  sourceFile: ts.SourceFile,
  checker: ts.TypeChecker,
  tsModule: typeof ts,
) {
  const resolveType = createDeclarationTypeResolver(checker, tsModule)
  const containers = new Map<number, ts.Declaration>()
  const byName = new Map<number, BoundNode>()
  const byPath = new Map<string, BoundNode>()
  const scopedDeclarations = new Set<BoundNode>()
  function index(node: AnalyzableNode, inScope: boolean): void {
    byPath.set(node.path, node)
    const ast = node.astNode
    const name =
      ast &&
      (getDeclarationIdentifier(ast) ??
        ('id' in ast ? ast.id : 'key' in ast ? ast.key : ast))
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
    const implementation = overloadImplementation(node)
    if (implementation) index(implementation, false)
    if (inScope) scopedDeclarations.add(node)
    for (const child of node.children.values()) {
      index(child, node.kind === 'namespace')
    }
  }
  for (const node of roots.values()) {
    index(node, true)
  }

  const symbols = new Map<BoundNode, ts.Symbol>()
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
        if (scopedDeclarations.has(node)) symbols.set(node, symbol)
        if (node.astNode) declarationSymbols.set(node.astNode, symbol)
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
      }
    }
    tsModule.forEachChild(declaration, (child) => {
      visit(child, modulePath ?? namespacePath)
    })
  }
  visit(sourceFile)

  const canonical = new Map<ts.Symbol, BoundNode>()
  const owners = new Map<ts.Symbol, ts.Symbol>()
  const namespaces: Array<{
    node: BoundNode
    symbol: ts.Symbol
    locals: BoundNode[]
    baselineLocals: Set<ts.Symbol | string>
  }> = []
  const declarationKey = (node: BoundNode) => symbols.get(node) ?? node.name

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
    tsModule.forEachChild(current, (child) => {
      recordReferences(child, insideType, containingClass)
    })
  }
  recordReferences(sourceFile)

  function composeScope(
    declarations: Iterable<BoundNode>,
    owner?: ts.Symbol,
  ): BoundNode[] {
    const groups = new Map<ts.Symbol | string, BoundNode[]>()
    for (const node of declarations) {
      const key = declarationKey(node)
      const group = groups.get(key)
      if (group) group.push(node)
      else groups.set(key, [node])
    }
    const results: BoundNode[] = []
    for (const [key, group] of groups) {
      const last = group[group.length - 1]!
      const blocks = group.filter((node) => node.kind === 'namespace')
      const node = group.reduce(
        (primary, declaration) =>
          declaration.kind === 'namespace' ? primary : declaration,
        last,
      )
      results.push(node)
      if (typeof key === 'string') {
        const ast = node.astNode
        if (
          (ast?.type === AST_NODE_TYPES.ClassDeclaration ||
            ast?.type === AST_NODE_TYPES.ClassExpression) &&
          !ast.id &&
          node.modifiers.has('default-export')
        ) {
          node[previouslyOmitted] = true
        }
        continue
      }
      canonical.set(key, node)
      if (owner) owners.set(key, owner)
      if (!blocks.length) continue
      const children = blocks.flatMap((block) => [...block.children.values()])
      const locals = composeScope(children, key)
      // The previous comparison used only the final braced block of a standalone namespace.
      const bracedBlocks = blocks.filter(
        ({ astNode }) =>
          astNode?.type === AST_NODE_TYPES.TSModuleDeclaration &&
          astNode.id.type !== AST_NODE_TYPES.TSQualifiedName,
      )
      const lastBraced = bracedBlocks[bracedBlocks.length - 1]
      const baselineLocals =
        node.kind === 'namespace'
          ? [...(lastBraced?.children.values() ?? [])]
          : bracedBlocks.flatMap((block) => [...block.children.values()])
      if (node.kind === 'namespace' && !lastBraced)
        node[previouslyOmitted] = true
      namespaces.push({
        node,
        symbol: key,
        locals,
        baselineLocals: new Set(baselineLocals.map(declarationKey)),
      })
      if (node.kind === 'namespace') node.children.clear()
      else if (lastBraced) {
        for (const modifier of lastBraced.modifiers)
          node.modifiers.add(modifier)
      }
      if (blocks.some((block) => block.modifiers.has('exported'))) {
        node.modifiers.add('exported')
      }
      const declaration = key.valueDeclaration ?? key.declarations?.[0]
      if (declaration) {
        const type = checker.getTypeOfSymbolAtLocation(key, declaration)
        node[namespaceValue] = (type.flags & tsModule.TypeFlags.Any) === 0
      }
    }
    return results
  }

  const moduleDeclarations = composeScope(roots.values())
  roots.clear()
  for (const node of moduleDeclarations) roots.set(node.name, node)

  let hasEarlierLocals = false
  const scopes = namespaces.map(({ node, symbol, locals, baselineLocals }) => {
    const entries = checker.getExportsOfModule(symbol).map((entry) => ({
      name: entry.getName(),
      ...resolveExport(entry, checker, tsModule),
    }))
    const exported = new Set(entries.map(({ target }) => target))
    hasEarlierLocals ||= locals.some((local) => {
      const key = symbols.get(local)
      return key && !exported.has(key) && !baselineLocals.has(key)
    })
    return { node, symbol, locals, baselineLocals, entries, exported }
  })

  // Keep earlier block locals only if a public signature exposes their type.
  const reachable = new Set<ts.Symbol>()
  if (hasEarlierLocals) {
    const exposed: ts.Symbol[] = []
    for (const node of moduleDeclarations) {
      const symbol = symbols.get(node)
      if (symbol && node.kind === 'namespace') exposed.push(symbol)
    }
    const moduleSymbol = checker.getSymbolAtLocation(sourceFile)
    if (moduleSymbol) {
      for (const entry of getModuleExports(moduleSymbol, checker, tsModule)) {
        exposed.push(resolveExport(entry, checker, tsModule).target)
      }
    }
    const exportsBySymbol = new Map(
      scopes.map(({ symbol, exported }) => [symbol, [...exported]]),
    )
    for (const symbol of referencedSymbols(
      exposed,
      exportsBySymbol,
      sourceFile,
      checker,
      tsModule,
    )) {
      let current: ts.Symbol | undefined = symbol
      while (current && !reachable.has(current)) {
        reachable.add(current)
        current = owners.get(current)
      }
    }
  }

  const namespaceExports: Array<{
    node: BoundNode
    key: string
    name: string
    local: BoundNode
    target: ts.Symbol
    modifiers: BoundNode['modifiers']
    previouslyOmitted: boolean
  }> = []
  for (const {
    node,
    symbol,
    locals,
    baselineLocals,
    entries,
    exported,
  } of scopes) {
    // A merged symbol can have an instance member and a namespace export of the same name.
    const childKey = (name: string) =>
      node.kind === 'namespace' ? name : `\0namespace:${name}`
    for (const { name, target, typeOnly } of entries) {
      const local = canonical.get(target)
      if (!local) continue
      const modifiers = new Set([...local.modifiers, 'exported'] as const)
      if (typeOnly) modifiers.add('type-only-export')
      const publicNode: BoundNode = { ...local, name, modifiers }
      if (owners.get(target) === symbol && !baselineLocals.has(target)) {
        publicNode[previouslyOmitted] = true
      }
      bindDeclarationIdentity(publicNode, local.path, target, checker, tsModule)
      const key = childKey(name)
      node.children.set(key, publicNode)
      namespaceExports.push({
        node,
        key,
        name,
        local,
        target,
        modifiers,
        previouslyOmitted: publicNode[previouslyOmitted] === true,
      })
    }
    const localCounts = new Map<string, number>()
    for (const local of locals) {
      const key = declarationKey(local)
      if (typeof key !== 'string' && exported.has(key)) continue
      if (
        !baselineLocals.has(key) &&
        (typeof key === 'string' || !reachable.has(key))
      )
        continue
      const name = childKey(local.name)
      if (!node.children.has(name)) {
        node.children.set(name, local)
      } else {
        // Distinct local symbols can share a name with each other or an export.
        let count = (localCounts.get(local.name) ?? 0) + 1
        while (node.children.has(`\0${count}:${name}`)) count++
        localCounts.set(local.name, count)
        const shadowed: BoundNode = {
          ...local,
          [shadowedLocal]: count,
        }
        node.children.set(`\0${count}:${name}`, shadowed)
      }
    }
  }
  for (const {
    node,
    key,
    name,
    local,
    target,
    modifiers,
    previouslyOmitted: omitted,
  } of namespaceExports) {
    const exported = {
      ...rebaseNamespaceExport(local, name, node.path),
      modifiers,
    }
    if (omitted) exported[previouslyOmitted] = true
    bindDeclarationIdentity(exported, local.path, target, checker, tsModule)
    node.children.set(key, exported)
  }
  return (symbol: ts.Symbol) => canonical.get(symbol)
}
