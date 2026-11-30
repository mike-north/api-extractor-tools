import type * as ts from 'typescript'
import type { AnalyzableNode } from '../types.js'
import { createMemberTypeResolver } from './member-types.js'

const namespaceValue = Symbol('namespace value')
const identity = Symbol('declaration identity')
const shadowedLocal = Symbol('shadowed local declaration')
type DeclarationNode = NonNullable<AnalyzableNode['astNode']>
type ResolveMemberType = (member: DeclarationNode) => string | undefined
const memberTypeResolvers = new WeakMap<DeclarationNode, ResolveMemberType>()

export function memberTypeResolver(container: DeclarationNode) {
  return memberTypeResolvers.get(container)
}

function declarationName(node: DeclarationNode) {
  return 'id' in node ? node.id : 'key' in node ? node.key : node
}

interface DeclarationIdentity {
  path: string
  nominal: boolean
}

type BoundNode = AnalyzableNode & {
  [namespaceValue]?: boolean
  [identity]?: DeclarationIdentity
  [shadowedLocal]?: true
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

export function isIdentifierName(name: string): boolean {
  return /^[$_\p{ID_Start}][$\p{ID_Continue}\u200c\u200d]*$/u.test(name)
}

export function exportPath(name: string, parent?: string): string {
  if (isIdentifierName(name)) {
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
  const memberDeclarations = new Map<number, ts.Declaration>()
  const resolveType = createMemberTypeResolver(checker, tsModule)
  const resolveMember: ResolveMemberType = (member) => {
    const name = declarationName(member)
    const declaration = name && memberDeclarations.get(name.range[0])
    if (!declaration) return undefined
    try {
      return resolveType(declaration)
    } catch {
      // A failed checker lookup leaves the original comparison in effect.
      return undefined
    }
  }
  const byName = new Map<number, BoundNode>()
  function index(node: AnalyzableNode): void {
    const ast = node.astNode
    if (ast && node.children.size) memberTypeResolvers.set(ast, resolveMember)
    const name = ast && declarationName(ast)
    if (name) byName.set(name.range[0], node)
    for (const child of node.children.values()) index(child)
  }
  for (const node of roots) {
    if (!node.parent) index(node)
  }

  const namespaces: Array<{ node: AnalyzableNode; symbol: ts.Symbol }> = []
  function visit(declaration: ts.Node): void {
    let name: ts.Node | undefined = (declaration as ts.NamedDeclaration).name
    if (name && tsModule.isComputedPropertyName(name)) {
      // The ESTree member key starts at the expression inside the brackets.
      let expression = name.expression
      while (tsModule.isParenthesizedExpression(expression)) {
        expression = expression.expression
      }
      if (tsModule.isStringLiteral(expression)) name = expression
    }
    const nameStart = name?.getStart(sourceFile)
    if (
      tsModule.isFunctionLike(declaration) ||
      tsModule.isPropertyDeclaration(declaration) ||
      tsModule.isPropertySignature(declaration) ||
      tsModule.isEnumMember(declaration)
    ) {
      memberDeclarations.set(
        nameStart ?? declaration.getStart(sourceFile),
        declaration,
      )
    }
    const node = nameStart === undefined ? undefined : byName.get(nameStart)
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
        if (symbol) {
          const type = checker.getTypeOfSymbolAtLocation(symbol, declaration)
          node[namespaceValue] = (type.flags & tsModule.TypeFlags.Any) === 0
          namespaces.push({ node, symbol })
        }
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
        const shadowed: BoundNode = { ...previous, [shadowedLocal]: true }
        node.children.set(key, shadowed)
      }
      if (local.parent === node.path && !names.has(local.name))
        node.children.delete(local.name)
      const exported = { ...local, name, modifiers }
      bindDeclarationIdentity(exported, local.path, target, checker, tsModule)
      node.children.set(name, exported)
    }
  }
}
