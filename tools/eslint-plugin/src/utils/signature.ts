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
    case AST_NODE_TYPES.MethodDefinition:
      // A private constructor still declares its public parameter
      // properties; getSignatureChildren keeps only those.
      if (n.kind === 'constructor') return false
      return (
        n.accessibility === 'private' ||
        n.key.type === AST_NODE_TYPES.PrivateIdentifier
      )
    case AST_NODE_TYPES.PropertyDefinition:
    case AST_NODE_TYPES.AccessorProperty:
    case AST_NODE_TYPES.TSAbstractPropertyDefinition:
    case AST_NODE_TYPES.TSAbstractMethodDefinition:
    case AST_NODE_TYPES.TSAbstractAccessorProperty:
      return (
        n.accessibility === 'private' ||
        n.key.type === AST_NODE_TYPES.PrivateIdentifier
      )
    default:
      return false
  }
}

/**
 * Whether an assertion preserves its operand's inferred type references.
 * The parser represents the const modifier as a type reference named `const`.
 */
function isConstAssertion(annotation: TSESTree.TypeNode): boolean {
  return (
    annotation.type === AST_NODE_TYPES.TSTypeReference &&
    annotation.typeName.type === AST_NODE_TYPES.Identifier &&
    annotation.typeName.name === 'const'
  )
}

/**
 * Whether a literal left operand determines a logical expression's type on
 * its own. With a nonliteral left operand, either side may contribute, so the
 * syntax-only walk can over-report references from an unreachable operand.
 */
function hasShortCircuitingLiteralLeft({
  left,
  operator,
}: TSESTree.LogicalExpression): boolean {
  if (left.type !== AST_NODE_TYPES.Literal) {
    return false
  }
  // A regular expression is truthy even if the parser couldn't construct
  // its runtime value and represented it with null.
  if ('regex' in left) {
    return operator !== '&&'
  }
  if (operator === '??') {
    return left.value !== null
  }
  return operator === '&&' ? !left.value : Boolean(left.value)
}

/**
 * A spread flattens a literal's properties, including through parentheses
 * and type wrappers. An ordinary assertion supplies the spread shape, whose
 * members are available for inline object types. Named shapes, variables,
 * and calls require type information to recover their properties.
 */
function getObjectSpreadTypeDecidingParts(
  argument: TSESTree.Expression,
): TSESTree.Node[] {
  let expression = argument
  let assertedType: TSESTree.TypeNode | undefined
  while (
    expression.type === AST_NODE_TYPES.TSAsExpression ||
    expression.type === AST_NODE_TYPES.TSTypeAssertion ||
    expression.type === AST_NODE_TYPES.TSSatisfiesExpression ||
    expression.type === AST_NODE_TYPES.TSNonNullExpression
  ) {
    // The outermost ordinary assertion supplies the type after unwrapping.
    if (
      !assertedType &&
      (expression.type === AST_NODE_TYPES.TSAsExpression ||
        expression.type === AST_NODE_TYPES.TSTypeAssertion) &&
      !isConstAssertion(expression.typeAnnotation)
    ) {
      assertedType = expression.typeAnnotation
    }
    expression = expression.expression
  }
  if (expression.type !== AST_NODE_TYPES.ObjectExpression) {
    return []
  }
  if (!assertedType) {
    return getTypeDecidingParts(expression)
  }
  if (assertedType.type !== AST_NODE_TYPES.TSTypeLiteral) {
    return []
  }
  // Object spread preserves member types but drops call and construct signatures.
  return assertedType.members.filter(
    (member) =>
      member.type !== AST_NODE_TYPES.TSCallSignatureDeclaration &&
      member.type !== AST_NODE_TYPES.TSConstructSignatureDeclaration,
  )
}

/**
 * The parts of an expression that can decide its inferred type. A type
 * assertion supplies the type, while a const assertion preserves type
 * references from its operand. Call arguments, callbacks passed to calls,
 * and operands of operators whose result type does not depend on them
 * are left out.
 */
function getTypeDecidingParts(e: TSESTree.Node): TSESTree.Node[] {
  switch (e.type) {
    case AST_NODE_TYPES.TSAsExpression:
    case AST_NODE_TYPES.TSTypeAssertion: {
      const { typeAnnotation } = e
      if (isConstAssertion(typeAnnotation)) {
        return getTypeDecidingParts(e.expression)
      }
      return [typeAnnotation]
    }
    case AST_NODE_TYPES.TSSatisfiesExpression:
    case AST_NODE_TYPES.TSNonNullExpression:
      return getTypeDecidingParts(e.expression)
    case AST_NODE_TYPES.AwaitExpression:
      return getTypeDecidingParts(e.argument)
    case AST_NODE_TYPES.SpreadElement:
      // Array spread keeps the element type.
      return getTypeDecidingParts(e.argument)
    case AST_NODE_TYPES.ConditionalExpression:
      return [
        ...getTypeDecidingParts(e.consequent),
        ...getTypeDecidingParts(e.alternate),
      ]
    case AST_NODE_TYPES.LogicalExpression:
      if (hasShortCircuitingLiteralLeft(e)) {
        return getTypeDecidingParts(e.left)
      }
      return [...getTypeDecidingParts(e.left), ...getTypeDecidingParts(e.right)]
    case AST_NODE_TYPES.SequenceExpression: {
      const last = e.expressions[e.expressions.length - 1]
      return last ? getTypeDecidingParts(last) : []
    }
    case AST_NODE_TYPES.ArrayExpression:
      return e.elements.flatMap((el) => (el ? getTypeDecidingParts(el) : []))
    case AST_NODE_TYPES.ObjectExpression:
      // Follow property values and flatten object literal spreads. Shorthand
      // values and spreads of variables or calls require type information.
      return e.properties.flatMap((p) =>
        p.type === AST_NODE_TYPES.Property
          ? getTypeDecidingParts(p.value)
          : getObjectSpreadTypeDecidingParts(p.argument),
      )
    case AST_NODE_TYPES.NewExpression:
    case AST_NODE_TYPES.CallExpression:
      // Explicit type arguments usually flow into the result type.
      return e.typeArguments ? [e.typeArguments] : []
    case AST_NODE_TYPES.FunctionExpression:
    case AST_NODE_TYPES.ArrowFunctionExpression:
    case AST_NODE_TYPES.ClassExpression:
      // Their signatures are walked like any other declaration.
      return [e]
    default:
      return []
  }
}

/**
 * The type-deciding parts of what a function body returns or yields, not
 * counting nested functions.
 */
function getReturnedTypeParts(body: TSESTree.Node): TSESTree.Node[] {
  const found: TSESTree.Node[] = []
  function visit(n: TSESTree.Node): void {
    if (isFunction(n)) return
    if (
      (n.type === AST_NODE_TYPES.ReturnStatement ||
        n.type === AST_NODE_TYPES.YieldExpression) &&
      n.argument
    ) {
      found.push(...getTypeDecidingParts(n.argument))
    }
    for (const [key, value] of Object.entries(n)) {
      if (key === 'parent') continue
      for (const item of Array.isArray(value) ? value : [value]) {
        if (item && typeof item === 'object' && 'type' in item) {
          visit(item as TSESTree.Node)
        }
      }
    }
  }
  if (body.type === AST_NODE_TYPES.BlockStatement) {
    for (const statement of body.body) visit(statement)
  } else {
    // An arrow function's expression body is its return value.
    found.push(...getTypeDecidingParts(body))
  }
  return found
}

/**
 * Options for {@link getSignatureChildren}.
 */
interface SignatureWalkOptions {
  /**
   * Whether to follow the returned values of functions without a return
   * type annotation, which decide their inferred return type.
   */
  inferReturnTypes?: boolean
}

/**
 * The child nodes that can reach the declaration file.
 */
export function getSignatureChildren(
  n: TSESTree.Node,
  options: SignatureWalkOptions = {},
): TSESTree.Node[] {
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
    return [n.key, n.typeAnnotation]
  }
  // A `satisfies` check leaves the expression's own type.
  if (n.type === AST_NODE_TYPES.TSSatisfiesExpression) {
    return [n.expression]
  }
  // A private constructor declares only its public parameter properties.
  if (
    n.type === AST_NODE_TYPES.MethodDefinition &&
    n.kind === 'constructor' &&
    n.accessibility === 'private'
  ) {
    return n.value.params.filter(
      (p) =>
        p.type === AST_NODE_TYPES.TSParameterProperty &&
        p.accessibility !== 'private',
    )
  }
  // A typed parameter's default value is not emitted.
  if (
    n.type === AST_NODE_TYPES.AssignmentPattern &&
    'typeAnnotation' in n.left &&
    n.left.typeAnnotation
  ) {
    return [n.left]
  }
  // A static block is implementation.
  if (n.type === AST_NODE_TYPES.StaticBlock) {
    return []
  }
  const children: TSESTree.Node[] = []
  for (const [key, value] of Object.entries(n)) {
    // Decorators are not emitted.
    if (key === 'parent' || key === 'decorators') {
      continue
    }
    // A function's body is implementation, not part of its signature,
    // except that an unannotated function's return type is inferred
    // from what it returns.
    if (key === 'body' && isFunction(n)) {
      if (
        options.inferReturnTypes &&
        !('returnType' in n && n.returnType) &&
        value
      ) {
        children.push(...getReturnedTypeParts(value as TSESTree.Node))
      }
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
