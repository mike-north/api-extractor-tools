/**
 * Declaration extraction from AST nodes.
 * Contains functions for processing declarations, members, and statements.
 */

import { AST_NODE_TYPES } from '@typescript-eslint/typescript-estree'
import type { TSESTree } from '@typescript-eslint/typescript-estree'
import type { AnalyzableNode, TypeInfo } from '../types.js'
import { toSourceRange, getNodeText } from './source-location.js'
import { getNodeKind } from './node-kind.js'
import { extractModifiers } from './modifiers.js'
import { extractBasicTypeInfo, extractSignatureInfo } from './extractors.js'
import { extractNodeMetadata } from './metadata-extraction.js'

export type InsertDeclaration = (
  output: Map<string, AnalyzableNode>,
  node: AnalyzableNode,
) => void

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
function getMemberName(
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

/**
 * Processes an interface/class member into an AnalyzableNode.
 */
function processMember(
  source: string,
  member: TSESTree.TypeElement | TSESTree.ClassElement,
  parentPath: string,
  name: string,
  extractMetadataOpt: boolean,
): AnalyzableNode {
  const path = `${parentPath}.${name}`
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
    // For MethodDefinition and TSAbstractMethodDefinition, the signature info
    // is on the nested 'value' function expression
    let sigSource = member as
      | TSESTree.TSMethodSignature
      | TSESTree.MethodDefinition
    if ('value' in member && member.value) {
      sigSource = member.value as unknown as TSESTree.TSMethodSignature
    }
    const sig = extractSignatureInfo(source, sigSource)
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
  if (node.type === AST_NODE_TYPES.TSInterfaceDeclaration) {
    for (const member of node.body.body) {
      const memberName = getMemberName(source, member)
      if (memberName) {
        const childNode = processMember(
          source,
          member,
          path,
          memberName,
          extractMetadataOpt,
        )
        analyzableNode.children.set(memberName, childNode)
      }
    }
  } else if (
    node.type === AST_NODE_TYPES.ClassDeclaration ||
    node.type === AST_NODE_TYPES.ClassExpression
  ) {
    for (const member of node.body.body) {
      const memberName = getMemberName(source, member)
      if (memberName) {
        const childNode = processMember(
          source,
          member,
          path,
          memberName,
          extractMetadataOpt,
        )
        // Nested classes compare their members independently of the class body.
        let key = memberName
        if (parentPath) {
          if (childNode.modifiers.has('static')) key = `static ${key}`
          const existing = analyzableNode.children.get(key)
          const previous = existing?.typeInfo.callSignatures
          const current = childNode.typeInfo.callSignatures
          if (previous && current) {
            const callSignatures = [...previous, ...current]
            childNode.typeInfo = {
              ...childNode.typeInfo,
              callSignatures,
              signature: callSignatures
                .map((signature) => signature.normalized)
                .join('; '),
            }
          }
        }
        analyzableNode.children.set(key, childNode)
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
      )
    }
  }

  return analyzableNode
}

/**
 * Processes a statement (export, declaration, etc.).
 */
export function processStatement(
  source: string,
  statement: TSESTree.Statement | TSESTree.ProgramStatement,
  parentPath: string | undefined,
  extractMetadataOpt: boolean,
  outputMap: Map<string, AnalyzableNode>,
  insert: InsertDeclaration = addDeclaration,
  isExported = false,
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
    )
    if (node) insert(outputMap, node)
  }
}

function addDeclaration(
  outputMap: Map<string, AnalyzableNode>,
  node: AnalyzableNode,
): void {
  const previous = outputMap.get(node.name)
  if (previous?.kind === 'namespace' && node.kind === 'namespace') {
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
