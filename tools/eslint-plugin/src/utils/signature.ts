/**
 * Utilities for walking only the parts of a declaration that reach its
 * declaration file.
 * @internal
 */

import { AST_NODE_TYPES, TSESTree } from '@typescript-eslint/utils'

function isFunction(n: TSESTree.Node): boolean {
  return (
    n.type === AST_NODE_TYPES.FunctionDeclaration ||
    n.type === AST_NODE_TYPES.FunctionExpression ||
    n.type === AST_NODE_TYPES.ArrowFunctionExpression
  )
}

/**
 * Whether a class member is left out of the declaration file's types.
 */
export function isPrivateMember(n: TSESTree.Node): boolean {
  switch (n.type) {
    case AST_NODE_TYPES.PropertyDefinition:
    case AST_NODE_TYPES.MethodDefinition:
    case AST_NODE_TYPES.AccessorProperty:
    case AST_NODE_TYPES.TSAbstractPropertyDefinition:
    case AST_NODE_TYPES.TSAbstractMethodDefinition:
    case AST_NODE_TYPES.TSAbstractAccessorProperty:
      return (
        n.accessibility === 'private' ||
        n.key.type === AST_NODE_TYPES.PrivateIdentifier
      )
    case AST_NODE_TYPES.TSParameterProperty:
      return n.accessibility === 'private'
    default:
      return false
  }
}

/**
 * The child nodes that can reach the declaration file.
 */
export function getSignatureChildren(n: TSESTree.Node): TSESTree.Node[] {
  // A typed variable's initializer is not emitted.
  if (n.type === AST_NODE_TYPES.VariableDeclarator && n.id.typeAnnotation) {
    return [n.id]
  }
  // A typed class property's initializer is not emitted either.
  if (
    (n.type === AST_NODE_TYPES.PropertyDefinition ||
      n.type === AST_NODE_TYPES.AccessorProperty) &&
    n.typeAnnotation
  ) {
    return [n.key, n.typeAnnotation, ...n.decorators]
  }
  // A `satisfies` check leaves the expression's own type.
  if (n.type === AST_NODE_TYPES.TSSatisfiesExpression) {
    return [n.expression]
  }
  // A static block is implementation.
  if (n.type === AST_NODE_TYPES.StaticBlock) {
    return []
  }
  const children: TSESTree.Node[] = []
  for (const [key, value] of Object.entries(n)) {
    // A function's body is implementation, not part of its signature.
    if (key === 'parent' || (key === 'body' && isFunction(n))) {
      continue
    }
    for (const item of Array.isArray(value) ? value : [value]) {
      if (item && typeof item === 'object' && 'type' in item) {
        children.push(item as TSESTree.Node)
      }
    }
  }
  return children
}
