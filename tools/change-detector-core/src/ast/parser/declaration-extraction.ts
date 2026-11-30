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

const implementation = Symbol('overload implementation')

type CallableNode = AnalyzableNode & {
  [implementation]?: AnalyzableNode
}

export function overloadImplementation(
  node: CallableNode,
): AnalyzableNode | undefined {
  return node[implementation]
}

/**
 * Gets the name from a declaration node.
 */
function getDeclarationName(node: TSESTree.Node): string | undefined {
  if ('id' in node && node.id) {
    if (node.id.type === AST_NODE_TYPES.Identifier) {
      return node.id.name
    }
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

/** Keeps all overload declarations on the callable node used for name lookup. */
function setCallable(
  nodes: Map<string, AnalyzableNode>,
  key: string,
  node: AnalyzableNode,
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
    // A source implementation provides the body for the preceding overloads.
    if (
      ast?.type === AST_NODE_TYPES.FunctionDeclaration ||
      (ast?.type === AST_NODE_TYPES.MethodDefinition && ast.value.body)
    ) {
      const callable: CallableNode = previous
      callable[implementation] = node
      return
    }
    const callSignatures = [...oldSignatures, ...newSignatures]
    previous.typeInfo = {
      ...previous.typeInfo,
      [signatureKey]: callSignatures,
      signature: callSignatures.map(({ normalized }) => normalized).join('; '),
    }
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
): AnalyzableNode | undefined {
  const name = getDeclarationName(node)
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
  } else if (node.type === AST_NODE_TYPES.ClassDeclaration) {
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
        setCallable(analyzableNode.children, memberName, childNode)
      }
    }
  } else if (node.type === AST_NODE_TYPES.ClassDeclaration) {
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
        const key = childNode.modifiers.has('static')
          ? `static ${memberName}`
          : memberName
        setCallable(analyzableNode.children, key, childNode)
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
    if (!parentPath) {
      // Keep name lookup for top-level static members with no instance counterpart.
      for (const [key, member] of analyzableNode.children) {
        if (
          member.modifiers.has('static') &&
          !analyzableNode.children.has(member.name)
        ) {
          analyzableNode.children.delete(key)
          analyzableNode.children.set(member.name, member)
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
    // Handle namespace bodies
    if (node.body) {
      if (node.body.type === AST_NODE_TYPES.TSModuleBlock) {
        for (const statement of node.body.body) {
          processStatement(
            source,
            statement,
            path,
            extractMetadataOpt,
            analyzableNode.children,
          )
        }
      }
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
): void {
  if (statement.type === AST_NODE_TYPES.ExportNamedDeclaration) {
    if (statement.declaration) {
      processStatement(
        source,
        statement.declaration as TSESTree.Statement,
        parentPath,
        extractMetadataOpt,
        outputMap,
      )
      // Mark the processed node(s) as exported
      // VariableDeclaration can have multiple declarators, so handle it specially
      if (statement.declaration.type === AST_NODE_TYPES.VariableDeclaration) {
        for (const declarator of statement.declaration.declarations) {
          const name = getDeclarationName(declarator)
          if (name) {
            const node = outputMap.get(name)
            if (node) {
              node.modifiers.add('exported')
            }
          }
        }
      } else {
        const name = getDeclarationName(statement.declaration)
        if (name) {
          const node = outputMap.get(name)
          if (node) {
            node.modifiers.add('exported')
          }
        }
      }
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
      )
      if (node?.kind === 'function') {
        setCallable(outputMap, node.name, node)
      } else if (node) {
        outputMap.set(node.name, node)
      }
    }
  } else if (statement.type === AST_NODE_TYPES.VariableDeclaration) {
    for (const declarator of statement.declarations) {
      const node = processDeclaration(
        source,
        declarator,
        parentPath,
        false,
        false,
        extractMetadataOpt,
      )
      if (node) {
        // Check if the variable declaration has declare modifier
        if (statement.declare) {
          node.modifiers.add('declare')
        }
        outputMap.set(node.name, node)
      }
    }
  } else if (statement.type !== AST_NODE_TYPES.TSImportEqualsDeclaration) {
    const node = processDeclaration(
      source,
      statement,
      parentPath,
      false,
      false,
      extractMetadataOpt,
    )
    if (!node) return
    const previous = outputMap.get(node.name)
    const hasNamespaceMerge =
      previous &&
      previous.kind !== node.kind &&
      (previous.kind === 'namespace' || node.kind === 'namespace')
    if (hasNamespaceMerge) {
      const primary = previous.kind === 'namespace' ? node : previous
      const namespace = previous.kind === 'namespace' ? previous : node
      for (const [name, member] of namespace.children)
        primary.children.set(name, member)
      for (const modifier of namespace.modifiers)
        primary.modifiers.add(modifier)
      outputMap.set(node.name, primary)
    } else if (node.kind === 'function') {
      setCallable(outputMap, node.name, node)
    } else {
      outputMap.set(node.name, node)
    }
  }
}
