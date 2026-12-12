/**
 * Utilities for walking only the parts of a declaration that reach its
 * declaration file.
 * @internal
 */

import { AST_NODE_TYPES, TSESLint, TSESTree } from '@typescript-eslint/utils'

function isFunction(n: TSESTree.Node): boolean {
  return (
    n.type === AST_NODE_TYPES.FunctionDeclaration ||
    n.type === AST_NODE_TYPES.FunctionExpression ||
    n.type === AST_NODE_TYPES.ArrowFunctionExpression
  )
}

/** Const assertions preserve the expression's inferred type, unlike type assertions. */
function isConstAssertion(
  n: TSESTree.TSAsExpression | TSESTree.TSTypeAssertion,
  sourceCode: TSESLint.SourceCode | undefined,
): boolean {
  const t = n.typeAnnotation
  // The parser discards type parentheses, but TypeScript requires the `const`
  // keyword directly after `as` or `<` for the assertion to preserve the type.
  const previous = sourceCode?.getTokenBefore(t)
  const token = sourceCode?.getFirstToken(t)
  return (
    t.type === AST_NODE_TYPES.TSTypeReference &&
    t.typeName.type === AST_NODE_TYPES.Identifier &&
    t.typeName.name === 'const' &&
    t.typeArguments === undefined &&
    token?.value === 'const' &&
    previous?.value === (n.type === AST_NODE_TYPES.TSAsExpression ? 'as' : '<')
  )
}

/** Unwrap only constructs that preserve the expression's own inferred type. */
function transparentExpression(
  n: TSESTree.Node,
  options: SignatureWalkOptions,
): TSESTree.Node {
  if (n.type === AST_NODE_TYPES.TSSatisfiesExpression)
    return transparentExpression(n.expression, options)
  if (
    (n.type === AST_NODE_TYPES.TSAsExpression ||
      n.type === AST_NODE_TYPES.TSTypeAssertion) &&
    isConstAssertion(n, options.sourceCode)
  )
    return transparentExpression(n.expression, options)
  return n
}

/** Classify literal operands without guessing the values of arbitrary expressions. */
function literalValue(
  n: TSESTree.Node,
  options: SignatureWalkOptions,
): { truthy: boolean; nullish: boolean } | undefined {
  n = transparentExpression(n, options)
  if (n.type === AST_NODE_TYPES.TemplateLiteral && n.expressions.length === 0)
    return { truthy: Boolean(n.quasis[0]?.value.cooked), nullish: false }
  if (n.type !== AST_NODE_TYPES.Literal) return undefined
  // RegExp's declared type depends on the configured library.
  if ('regex' in n) return undefined
  if ('bigint' in n) return { truthy: BigInt(n.bigint) !== 0n, nullish: false }
  return { truthy: Boolean(n.value), nullish: n.value === null }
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
 * The parts of an expression that can decide its inferred type. Call
 * arguments, callbacks passed to calls, and operands of operators whose
 * result type does not depend on them are left out.
 */
function getTypeDecidingParts(
  e: TSESTree.Node,
  options: SignatureWalkOptions,
): TSESTree.Node[] {
  switch (e.type) {
    case AST_NODE_TYPES.TSAsExpression:
    case AST_NODE_TYPES.TSTypeAssertion: {
      const { typeAnnotation } = e
      if (isConstAssertion(e, options.sourceCode)) {
        return getTypeDecidingParts(e.expression, options)
      }
      return [typeAnnotation]
    }
    case AST_NODE_TYPES.TSSatisfiesExpression:
    case AST_NODE_TYPES.TSNonNullExpression:
      return getTypeDecidingParts(e.expression, options)
    case AST_NODE_TYPES.AwaitExpression:
      return getTypeDecidingParts(e.argument, options)
    case AST_NODE_TYPES.SpreadElement:
      // Array spread keeps the element type.
      return getTypeDecidingParts(e.argument, options)
    case AST_NODE_TYPES.ConditionalExpression:
      return [
        ...getTypeDecidingParts(e.consequent, options),
        ...getTypeDecidingParts(e.alternate, options),
      ]
    case AST_NODE_TYPES.LogicalExpression: {
      const literal =
        options.pruneLiteralShortCircuits && literalValue(e.left, options)
      if (literal) {
        const stops =
          (e.operator === '&&' && !literal.truthy) ||
          (e.operator === '||' && literal.truthy) ||
          (e.operator === '??' && !literal.nullish)
        return getTypeDecidingParts(stops ? e.left : e.right, options)
      }
      return [
        ...getTypeDecidingParts(e.left, options),
        ...getTypeDecidingParts(e.right, options),
      ]
    }
    case AST_NODE_TYPES.SequenceExpression: {
      const last = e.expressions[e.expressions.length - 1]
      return last ? getTypeDecidingParts(last, options) : []
    }
    case AST_NODE_TYPES.ArrayExpression:
      return e.elements.flatMap((el) =>
        el ? getTypeDecidingParts(el, options) : [],
      )
    case AST_NODE_TYPES.ObjectExpression:
      // Object spread is flattened into the literal's members, so the
      // spread type's name does not survive.
      return e.properties.flatMap((p) =>
        p.type === AST_NODE_TYPES.Property
          ? getTypeDecidingParts(p.value, options)
          : [],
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
function getReturnedTypeParts(
  body: TSESTree.Node,
  options: SignatureWalkOptions,
): TSESTree.Node[] {
  const found: TSESTree.Node[] = []
  function visit(n: TSESTree.Node): void {
    if (isFunction(n)) return
    if (
      (n.type === AST_NODE_TYPES.ReturnStatement ||
        n.type === AST_NODE_TYPES.YieldExpression) &&
      n.argument
    ) {
      found.push(...getTypeDecidingParts(n.argument, options))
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
    found.push(...getTypeDecidingParts(body, options))
  }
  return found
}

/**
 * Options for {@link getSignatureChildren}.
 */
interface SignatureWalkOptions {
  /** Source tokens distinguish const assertions from parenthesized type references. */
  sourceCode?: TSESLint.SourceCode
  /**
   * Whether to follow the returned values of functions without a return
   * type annotation, which decide their inferred return type.
   */
  inferReturnTypes?: boolean
  /** Prune literal short circuits only when strict null checks are enabled. */
  pruneLiteralShortCircuits?: boolean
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
        children.push(...getReturnedTypeParts(value as TSESTree.Node, options))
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
