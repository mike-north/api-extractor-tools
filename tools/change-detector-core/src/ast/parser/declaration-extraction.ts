/**
 * Declaration extraction from AST nodes.
 * Contains functions for processing declarations, members, and statements.
 */

import { AST_NODE_TYPES } from '@typescript-eslint/typescript-estree'
import type { TSESTree } from '@typescript-eslint/typescript-estree'
import type { AnalyzableNode, TypeInfo } from '../types.js'
import {
  toSourceRange,
  getNodeText,
  exportPath,
  markStaticCounterpart,
} from './source-location.js'
import { getNodeKind } from './node-kind.js'
import { extractModifiers } from './modifiers.js'
import { extractBasicTypeInfo, extractSignatureInfo } from './extractors.js'
import { extractNodeMetadata } from './metadata-extraction.js'

const implementation = Symbol('overload implementation')
const lastCallable = Symbol('last callable declaration')
const memberSpelling = Symbol('member key spelling')
const computedSymbol = Symbol('computed member symbol identity')

/**
 * The name of a computed member, with the identity of the symbol it uses as its
 * key, if any.
 * @internal
 */
export interface ResolvedComputedName {
  name: string
  symbol?: string
}

interface MemberName {
  name: string
  symbol?: string | null
}

type CallableNode = AnalyzableNode & {
  [implementation]?: AnalyzableNode
  [lastCallable]?: { node: AnalyzableNode; compareTogether: boolean }
  [memberSpelling]?: Set<string>
  [computedSymbol]?: string | null
}

/**
 * Returns the implementation recorded for an overloaded callable declaration,
 * if any.
 * @internal
 */
export function overloadImplementation(
  node: CallableNode,
): AnalyzableNode | undefined {
  return node[implementation]
}

/**
 * Returns the spellings recorded for a member's key, if any.
 * @internal
 */
export function memberSpellings(
  node: CallableNode,
): ReadonlySet<string> | undefined {
  return node[memberSpelling]
}

/**
 * Returns the symbol identity recorded for a computed member key; `null` or
 * `undefined` when it has none.
 * @internal
 */
export function computedSymbolIdentity(
  node: CallableNode,
): string | null | undefined {
  return node[computedSymbol]
}

/**
 * Returns the name used to match a member across versions. Symbol-keyed members
 * are matched by their symbol identity.
 * @internal
 */
export function memberLookupName(node: CallableNode): string {
  const symbol = computedSymbolIdentity(node)
  return typeof symbol === 'string' ? `\0${symbol}` : node.name
}

/**
 * Provides the callable declaration used by the ordinary declaration comparison.
 * @internal
 */
export function declarationForComparison(
  node: CallableNode,
  resolvedExport: boolean,
): AnalyzableNode {
  const last = node[lastCallable]
  if (!last) return node
  const modifiers = new Set(last.node.modifiers)
  for (const modifier of [
    'exported',
    'default-export',
    'type-only-export',
  ] as const) {
    if (node.modifiers.has(modifier)) modifiers.add(modifier)
    else modifiers.delete(modifier)
  }
  const { typeInfo } = last.node
  const body = overloadImplementation(node)
  const signature =
    last.compareTogether && body
      ? `${node.typeInfo.signature}; ${body.typeInfo.signature}`
      : node.typeInfo.signature
  return {
    ...node,
    metadata: last.node.metadata,
    modifiers,
    astNode: last.node.astNode,
    typeInfo: {
      ...typeInfo,
      signature:
        resolvedExport || last.compareTogether ? signature : typeInfo.signature,
      callSignatures: last.compareTogether
        ? node.typeInfo.callSignatures
        : typeInfo.callSignatures,
    },
  }
}

/**
 * Joins the normalized call or construct signatures of an overloaded
 * declaration into its comparison signature.
 * @internal
 */
export function finalizeOverloads(node: CallableNode): void {
  if (!node[lastCallable]) return
  const signatures =
    node.typeInfo.callSignatures ?? node.typeInfo.constructSignatures
  if (signatures) {
    node.typeInfo.signature = signatures
      .map(({ normalized }) => normalized)
      .join('; ')
  }
}

/**
 * Inserts an analyzed declaration into a map of declarations keyed by name.
 * @internal
 */
export type InsertDeclaration = (
  output: Map<string, AnalyzableNode>,
  node: AnalyzableNode,
) => void

/**
 * Returns the identifier that names a declaration, taking the leftmost name of
 * a qualified name.
 * @internal
 */
export function getDeclarationIdentifier(node: TSESTree.Node) {
  if (!('id' in node)) return undefined
  let id: TSESTree.Node | null = node.id
  while (id?.type === AST_NODE_TYPES.TSQualifiedName) id = id.left
  return id?.type === AST_NODE_TYPES.Identifier ? id : undefined
}

/**
 * Gets the name from a declaration node.
 */
function getDeclarationName(node: TSESTree.Node): string | undefined {
  const id = getDeclarationIdentifier(node)
  if (id) return id.name
  if (
    'id' in node &&
    node.id?.type === AST_NODE_TYPES.Literal &&
    typeof node.id.value === 'string'
  ) {
    return node.id.value
  }
  if ('name' in node) {
    if (typeof node.name === 'string') {
      return node.name
    }
    if (node.name && typeof node.name === 'object' && 'name' in node.name) {
      return node.name.name as string
    }
  }
  return undefined
}

function unwrapDefaultExport(node: TSESTree.Node): TSESTree.Node {
  while (
    node.type === AST_NODE_TYPES.TSSatisfiesExpression ||
    node.type === AST_NODE_TYPES.TSNonNullExpression
  ) {
    node = node.expression
  }
  return node
}

/**
 * Gets the name of an interface/class member.
 */
function getMemberSpelling(
  source: string,
  member: TSESTree.TypeElement | TSESTree.ClassElement,
): string | undefined {
  if ('key' in member && member.key) {
    if (member.key.type === AST_NODE_TYPES.Identifier) {
      return member.key.name
    }
    return getNodeText(source, member.key)
  }
  // For index signatures, call signatures, etc.
  if (member.type === AST_NODE_TYPES.TSIndexSignature) {
    return '[index]'
  }
  if (member.type === AST_NODE_TYPES.TSCallSignatureDeclaration) {
    return '()'
  }
  if (member.type === AST_NODE_TYPES.TSConstructSignatureDeclaration) {
    return 'new()'
  }
  return undefined
}

function getMemberName(
  source: string,
  member: TSESTree.TypeElement | TSESTree.ClassElement,
  spelling: string,
  computedNames?: ReadonlyMap<number, ResolvedComputedName>,
): MemberName {
  if (!('key' in member) || !member.key) return { name: spelling }
  const { key } = member
  if (
    key.type === AST_NODE_TYPES.Literal &&
    (typeof key.value === 'string' || typeof key.value === 'number')
  ) {
    return { name: exportPath(String(key.value)) }
  }
  if (!member.computed) return { name: spelling }
  if (
    key.type === AST_NODE_TYPES.TemplateLiteral &&
    key.expressions.length === 0
  ) {
    return { name: spelling }
  }
  const resolved = computedNames?.get(key.range[0])
  if (!resolved) return { name: `[${getNodeText(source, key)}]`, symbol: null }
  if (resolved.symbol === undefined) return { name: exportPath(resolved.name) }
  return { name: `[${resolved.name}]`, symbol: resolved.symbol }
}

function memberPath(parent: string, name: string): string {
  return name.startsWith('[') && name !== '[index]'
    ? `${parent}${name}`
    : `${parent}.${name}`
}

/** Keeps all overload declarations on the callable node used for name lookup. */
function setCallable(
  nodes: Map<string, AnalyzableNode>,
  key: string,
  node: AnalyzableNode,
  compareTogether = false,
): void {
  const previous = nodes.get(key)
  const signatureKey =
    node.kind === 'construct-signature'
      ? 'constructSignatures'
      : 'callSignatures'
  const oldSignatures = previous?.typeInfo[signatureKey]
  const newSignatures = node.typeInfo[signatureKey]
  const ast = node.astNode
  const previousAst = previous?.astNode
  if (
    previous &&
    previous.kind === node.kind &&
    oldSignatures &&
    newSignatures &&
    !(
      previousAst &&
      'kind' in previousAst &&
      (previousAst.kind === 'get' || previousAst.kind === 'set')
    ) &&
    !(ast && 'kind' in ast && (ast.kind === 'get' || ast.kind === 'set'))
  ) {
    const callable: CallableNode = previous
    callable[lastCallable] = { node, compareTogether }
    for (const spelling of memberSpellings(node) ?? []) {
      callable[memberSpelling]?.add(spelling)
    }
    // A source implementation provides the body for the preceding overloads.
    if (
      ast?.type === AST_NODE_TYPES.FunctionDeclaration ||
      (ast?.type === AST_NODE_TYPES.MethodDefinition && ast.value.body)
    ) {
      callable[implementation] = node
      return
    }
    // Signature text is built once after all declarations have been collected.
    oldSignatures.push(...newSignatures)
  } else {
    nodes.set(key, node)
  }
}

/**
 * Processes an interface/class member into an AnalyzableNode.
 */
function processMember(
  source: string,
  member: TSESTree.TypeElement | TSESTree.ClassElement,
  parentPath: string,
  { name, symbol }: MemberName,
  spelling: string,
  extractMetadataOpt: boolean,
): CallableNode {
  const path = memberPath(parentPath, name)
  const kind = getNodeKind(member)
  const modifiers = extractModifiers(member, false, false)
  const metadata = extractMetadataOpt
    ? extractNodeMetadata(source, member)
    : undefined

  let typeInfo: TypeInfo

  if (
    member.type === AST_NODE_TYPES.TSPropertySignature ||
    member.type === AST_NODE_TYPES.PropertyDefinition
  ) {
    const typeStr = member.typeAnnotation
      ? getNodeText(source, member.typeAnnotation.typeAnnotation)
      : 'any'
    typeInfo = {
      signature: typeStr,
      raw: getNodeText(source, member),
    }
    if (member.optional) {
      modifiers.add('optional')
    }
    if (member.readonly) {
      modifiers.add('readonly')
    }
  } else if (
    member.type === AST_NODE_TYPES.TSMethodSignature ||
    member.type === AST_NODE_TYPES.MethodDefinition ||
    member.type === AST_NODE_TYPES.TSAbstractMethodDefinition
  ) {
    const sig = extractSignatureInfo(
      source,
      'value' in member ? member.value : member,
    )
    const signature =
      member.kind === 'get'
        ? sig.returnType
        : member.kind === 'set'
          ? `set ${sig.normalized}`
          : sig.normalized
    typeInfo = {
      signature,
      raw: getNodeText(source, member),
      callSignatures: [sig],
    }
    // Check for abstract modifier on TSAbstractMethodDefinition
    if (member.type === AST_NODE_TYPES.TSAbstractMethodDefinition) {
      modifiers.add('abstract')
    }
  } else if (
    member.type === AST_NODE_TYPES.TSCallSignatureDeclaration ||
    member.type === AST_NODE_TYPES.TSConstructSignatureDeclaration
  ) {
    const sig = extractSignatureInfo(source, member)
    const raw = getNodeText(source, member)
    typeInfo = {
      signature: raw,
      raw,
      ...(member.type === AST_NODE_TYPES.TSConstructSignatureDeclaration
        ? { constructSignatures: [sig] }
        : { callSignatures: [sig] }),
    }
  } else {
    typeInfo = extractBasicTypeInfo(source, member)
  }

  return {
    path,
    name,
    kind,
    location: toSourceRange(member),
    parent: parentPath,
    typeInfo,
    modifiers,
    metadata,
    children: new Map(),
    astNode: member,
    [memberSpelling]: new Set([spelling]),
    [computedSymbol]: symbol,
  }
}

/**
 * Processes a declaration node into an AnalyzableNode.
 */
function processDeclaration(
  source: string,
  node: TSESTree.Node,
  parentPath: string | undefined,
  isExported: boolean,
  isDefaultExport: boolean,
  extractMetadataOpt: boolean,
  insert: InsertDeclaration,
  computedNames?: ReadonlyMap<number, ResolvedComputedName>,
): AnalyzableNode | undefined {
  if (isDefaultExport) node = unwrapDefaultExport(node)
  const name =
    getDeclarationName(node) ??
    (isDefaultExport &&
    (node.type === AST_NODE_TYPES.ClassDeclaration ||
      node.type === AST_NODE_TYPES.ClassExpression)
      ? 'default'
      : undefined)
  if (!name) {
    return undefined
  }

  const path = parentPath ? `${parentPath}.${name}` : name
  const kind = getNodeKind(node)
  const modifiers = extractModifiers(node, isExported, isDefaultExport)
  const typeInfo = extractBasicTypeInfo(source, node)
  const metadata = extractMetadataOpt
    ? extractNodeMetadata(source, node)
    : undefined

  const analyzableNode: AnalyzableNode = {
    path,
    name,
    kind,
    location: toSourceRange(node),
    parent: parentPath,
    typeInfo,
    modifiers,
    metadata,
    children: new Map(),
    astNode: node,
  }

  // Extract heritage clauses (extends/implements)
  if (node.type === AST_NODE_TYPES.TSInterfaceDeclaration) {
    // Interfaces can only extend
    if (node.extends && node.extends.length > 0) {
      analyzableNode.extends = node.extends.map((ext) =>
        getNodeText(source, ext),
      )
    }
  } else if (
    node.type === AST_NODE_TYPES.ClassDeclaration ||
    node.type === AST_NODE_TYPES.ClassExpression
  ) {
    // Classes can extend and implement
    if (node.superClass) {
      const typeArguments = node.superTypeArguments
        ? getNodeText(source, node.superTypeArguments)
        : ''
      analyzableNode.extends = [
        getNodeText(source, node.superClass) + typeArguments,
      ]
    }
    if (node.implements && node.implements.length > 0) {
      analyzableNode.implements = node.implements.map((impl) =>
        getNodeText(source, impl),
      )
    }
  }

  // Process children for container types
  if (
    node.type === AST_NODE_TYPES.TSInterfaceDeclaration ||
    node.type === AST_NODE_TYPES.ClassDeclaration ||
    node.type === AST_NODE_TYPES.ClassExpression
  ) {
    for (const member of node.body.body) {
      const spelling = getMemberSpelling(source, member)
      if (spelling) {
        const name = getMemberName(source, member, spelling, computedNames)
        const childNode = processMember(
          source,
          member,
          path,
          name,
          spelling,
          extractMetadataOpt,
        )
        const lookupName = memberLookupName(childNode)
        const key = childNode.modifiers.has('static')
          ? `static ${lookupName}`
          : lookupName
        setCallable(
          analyzableNode.children,
          key,
          childNode,
          (node.type === AST_NODE_TYPES.ClassDeclaration ||
            node.type === AST_NODE_TYPES.ClassExpression) &&
            Boolean(parentPath),
        )
      }
      if (
        member.type === AST_NODE_TYPES.MethodDefinition &&
        member.kind === 'constructor'
      ) {
        for (const param of member.value.params) {
          if (param.type !== AST_NODE_TYPES.TSParameterProperty) continue
          const id =
            param.parameter.type === AST_NODE_TYPES.AssignmentPattern
              ? param.parameter.left
              : param.parameter
          if (id.type !== AST_NODE_TYPES.Identifier) continue
          const modifiers = extractModifiers(param, false, false)
          if (id.optional) modifiers.add('optional')
          analyzableNode.children.set(id.name, {
            path: `${path}.${id.name}`,
            name: id.name,
            kind: 'property',
            parent: path,
            location: toSourceRange(param),
            typeInfo: {
              raw: getNodeText(source, param),
              signature: id.typeAnnotation
                ? getNodeText(source, id.typeAnnotation.typeAnnotation)
                : 'any',
            },
            modifiers,
            children: new Map(),
            astNode: id,
          })
        }
      }
    }
    for (const [key, member] of analyzableNode.children) {
      const name = memberLookupName(member)
      if (key === name || !member.modifiers.has('static')) continue
      const instance = analyzableNode.children.get(name)
      if (instance) {
        markStaticCounterpart(instance)
      } else if (!parentPath) {
        // Preserve lookup by name when the static member has no instance counterpart.
        analyzableNode.children.delete(key)
        analyzableNode.children.set(name, member)
      }
    }
  } else if (node.type === AST_NODE_TYPES.TSEnumDeclaration) {
    // Use body.members for newer typescript-eslint versions
    const enumMembers = node.body?.members ?? node.members ?? []
    for (const member of enumMembers) {
      const memberName =
        member.id.type === AST_NODE_TYPES.Identifier
          ? member.id.name
          : getNodeText(source, member.id)
      const childNode: AnalyzableNode = {
        path: `${path}.${memberName}`,
        name: memberName,
        kind: 'enum-member',
        location: toSourceRange(member),
        parent: path,
        typeInfo: {
          signature: member.initializer
            ? getNodeText(source, member.initializer)
            : memberName,
          raw: getNodeText(source, member),
        },
        modifiers: new Set(),
        children: new Map(),
        astNode: member,
      }
      analyzableNode.children.set(memberName, childNode)
    }
  } else if (node.type === AST_NODE_TYPES.TSModuleDeclaration) {
    // Each segment after the first in a dotted namespace is an exported namespace.
    const nestedNames: TSESTree.Identifier[] = []
    for (
      let id: TSESTree.Node = node.id;
      id.type === AST_NODE_TYPES.TSQualifiedName;
      id = id.left
    ) {
      nestedNames.push(id.right)
    }
    let namespace = analyzableNode
    for (const id of nestedNames.reverse()) {
      const raw = source.slice(id.range[0], node.range[1])
      const nested: AnalyzableNode = {
        name: id.name,
        path: `${namespace.path}.${id.name}`,
        parent: namespace.path,
        kind: 'namespace',
        location: {
          start: toSourceRange(id).start,
          end: analyzableNode.location.end,
        },
        typeInfo: { raw, signature: raw },
        modifiers: new Set(['exported']),
        children: new Map(),
        astNode: id,
      }
      namespace.children.set(id.name, nested)
      namespace = nested
    }
    for (const statement of node.body?.body ?? []) {
      processStatement(
        source,
        statement,
        namespace.path,
        extractMetadataOpt,
        namespace.children,
        insert,
        false,
        computedNames,
      )
    }
  }

  return analyzableNode
}

/**
 * Processes a statement (export, declaration, etc.).
 * @internal
 */
export function processStatement(
  source: string,
  statement: TSESTree.Statement | TSESTree.ProgramStatement,
  parentPath: string | undefined,
  extractMetadataOpt: boolean,
  outputMap: Map<string, AnalyzableNode>,
  insert: InsertDeclaration = addDeclaration,
  isExported = false,
  computedNames?: ReadonlyMap<number, ResolvedComputedName>,
): void {
  if (statement.type === AST_NODE_TYPES.ExportNamedDeclaration) {
    if (statement.declaration) {
      processStatement(
        source,
        statement.declaration as TSESTree.Statement,
        parentPath,
        extractMetadataOpt,
        outputMap,
        insert,
        true,
        computedNames,
      )
    }
  } else if (statement.type === AST_NODE_TYPES.ExportDefaultDeclaration) {
    if (statement.declaration.type === AST_NODE_TYPES.Identifier) {
      const localNode = outputMap.get(statement.declaration.name)
      if (localNode) {
        localNode.modifiers.add('exported')
        localNode.modifiers.add('default-export')
        return
      }
    }
    if (statement.declaration) {
      const node = processDeclaration(
        source,
        statement.declaration as TSESTree.Node,
        parentPath,
        true,
        true,
        extractMetadataOpt,
        insert,
        computedNames,
      )
      if (node) {
        insert(outputMap, node)
      }
    }
  } else if (statement.type === AST_NODE_TYPES.VariableDeclaration) {
    for (const declarator of statement.declarations) {
      const node = processDeclaration(
        source,
        declarator,
        parentPath,
        isExported,
        false,
        extractMetadataOpt,
        insert,
        computedNames,
      )
      if (node) {
        // Check if the variable declaration has declare modifier
        if (statement.declare) {
          node.modifiers.add('declare')
        }
        if (statement.kind === 'const') {
          node.modifiers.add('const')
        }
        insert(outputMap, node)
      }
    }
  } else if (statement.type !== AST_NODE_TYPES.TSImportEqualsDeclaration) {
    const node = processDeclaration(
      source,
      statement,
      parentPath,
      isExported,
      false,
      extractMetadataOpt,
      insert,
      computedNames,
    )
    if (node) insert(outputMap, node)
  }
}

/**
 * Adds a declaration to a map keyed by name, merging it with an earlier
 * declaration of the same name such as an overload or a namespace.
 * @internal
 */
export function addDeclaration(
  outputMap: Map<string, AnalyzableNode>,
  node: AnalyzableNode,
): void {
  const previous = outputMap.get(node.name)
  if (previous?.kind === 'function' && node.kind === 'function') {
    setCallable(outputMap, node.name, node)
    return
  } else if (previous?.kind === 'namespace' && node.kind === 'namespace') {
    for (const [name, child] of node.children) {
      const earlier = previous.children.get(name)
      if (
        earlier?.kind === 'namespace' &&
        child.kind === 'namespace' &&
        earlier.modifiers.has('exported') &&
        child.modifiers.has('exported')
      ) {
        addDeclaration(previous.children, child)
      } else {
        previous.children.set(name, child)
      }
    }
    node.children = previous.children
    if (previous.modifiers.has('exported')) node.modifiers.add('exported')
  } else if (
    previous &&
    (previous.kind === 'namespace' || node.kind === 'namespace')
  ) {
    const primary = previous.kind === 'namespace' ? node : previous
    const namespace = previous.kind === 'namespace' ? previous : node
    for (const [name, member] of namespace.children)
      primary.children.set(name, member)
    for (const modifier of namespace.modifiers) primary.modifiers.add(modifier)
    outputMap.set(node.name, primary)
    return
  }
  outputMap.set(node.name, node)
}
