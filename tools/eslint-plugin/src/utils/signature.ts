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

/** Const assertions preserve the expression's inferred type, unlike type assertions. */
function isConstAssertion(
  n: TSESTree.TSAsExpression | TSESTree.TSTypeAssertion,
): boolean {
  const t = n.typeAnnotation
  return (
    t.type === AST_NODE_TYPES.TSTypeReference &&
    t.typeName.type === AST_NODE_TYPES.Identifier &&
    t.typeName.name === 'const' &&
    t.typeArguments === undefined
  )
}

/** Unwrap only constructs that preserve the expression's own inferred type. */
function transparentExpression(n: TSESTree.Node): TSESTree.Node {
  if (
    n.type === AST_NODE_TYPES.TSSatisfiesExpression ||
    n.type === AST_NODE_TYPES.TSNonNullExpression
  )
    return transparentExpression(n.expression)
  if (
    (n.type === AST_NODE_TYPES.TSAsExpression ||
      n.type === AST_NODE_TYPES.TSTypeAssertion) &&
    isConstAssertion(n)
  )
    return transparentExpression(n.expression)
  return n
}

/** Classify literal operands without guessing the values of arbitrary expressions. */
function literalValue(
  n: TSESTree.Node,
): { truthy: boolean; nullish: boolean } | undefined {
  n = transparentExpression(n)
  if (n.type !== AST_NODE_TYPES.Literal) return undefined
  if ('regex' in n) return { truthy: true, nullish: false }
  if ('bigint' in n) return { truthy: BigInt(n.bigint) !== 0n, nullish: false }
  return { truthy: Boolean(n.value), nullish: n.value === null }
}

/** Walk visible object members in overwrite order, retaining the old treatment of opaque members. */
function objectTypeParts(
  object: TSESTree.ObjectExpression,
  fromSpread = false,
): TSESTree.Node[] {
  const seen = new Set<string>()
  const parts: TSESTree.Node[] = []
  let opaque = false
  function visit(node: TSESTree.ObjectExpression, inSpread: boolean): void {
    for (const member of [...node.properties].reverse()) {
      if (member.type === AST_NODE_TYPES.SpreadElement) {
        const arg = transparentExpression(member.argument)
        if (arg.type === AST_NODE_TYPES.ObjectExpression) visit(arg, true)
        else {
          // An opaque spread may create a separate intersection in emit, so
          // later keys cannot prove earlier members were overwritten.
          seen.clear()
          opaque = true
        }
        continue
      }
      const key = member.key
      const staticKey =
        !member.computed && key.type === AST_NODE_TYPES.Identifier
          ? key.name
          : !member.computed &&
              key.type === AST_NODE_TYPES.Literal &&
              (typeof key.value === 'string' || typeof key.value === 'number')
            ? String(key.value)
            : undefined
      // Spreading a setter reads its getter, or produces undefined if absent.
      // A paired getter in this literal is visited separately.
      if (inSpread && member.kind === 'set') {
        const paired = node.properties.some(
          (p) =>
            p.type === AST_NODE_TYPES.Property &&
            p.kind === 'get' &&
            !p.computed &&
            staticKey !== undefined &&
            ((p.key.type === AST_NODE_TYPES.Identifier &&
              p.key.name === staticKey) ||
              (p.key.type === AST_NODE_TYPES.Literal &&
                String(p.key.value) === staticKey)),
        )
        if (!paired && staticKey !== undefined) seen.add(staticKey)
        if (staticKey === undefined) {
          seen.clear()
          opaque = true
        }
        continue
      }
      if (staticKey === undefined) {
        if (!inSpread) parts.push(...getTypeDecidingParts(member.value))
        seen.clear()
        opaque = true
      } else {
        if (!seen.has(staticKey) && (!opaque || !inSpread)) {
          if (
            inSpread &&
            member.kind === 'get' &&
            member.value.type === AST_NODE_TYPES.FunctionExpression
          ) {
            const getter = member.value
            parts.push(
              ...(getter.returnType
                ? [getter.returnType]
                : getReturnedTypeParts(getter.body, true)),
            )
          } else {
            parts.push(...getTypeDecidingParts(member.value, inSpread))
          }
        }
        seen.add(staticKey)
      }
    }
  }
  visit(object, fromSpread)
  return parts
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
  fromSpread = false,
): TSESTree.Node[] {
  switch (e.type) {
    case AST_NODE_TYPES.TSAsExpression:
    case AST_NODE_TYPES.TSTypeAssertion: {
      // A bare `const` type reference preserves the operand's type dependencies.
      // When the reference has type arguments, walk the asserted type as usual.
      if (isConstAssertion(e)) {
        return getTypeDecidingParts(e.expression, fromSpread)
      }
      return [e.typeAnnotation]
    }
    case AST_NODE_TYPES.TSSatisfiesExpression:
    case AST_NODE_TYPES.TSNonNullExpression:
      return getTypeDecidingParts(e.expression, fromSpread)
    case AST_NODE_TYPES.AwaitExpression:
      return getTypeDecidingParts(e.argument, fromSpread)
    case AST_NODE_TYPES.SpreadElement:
      // Array spread keeps the element type.
      return getTypeDecidingParts(e.argument, fromSpread)
    case AST_NODE_TYPES.ConditionalExpression:
      return [
        ...getTypeDecidingParts(e.consequent, fromSpread),
        ...getTypeDecidingParts(e.alternate, fromSpread),
      ]
    case AST_NODE_TYPES.LogicalExpression: {
      const literal = literalValue(e.left)
      const stops =
        literal &&
        ((e.operator === '&&' && !literal.truthy) ||
          (e.operator === '||' && literal.truthy) ||
          (e.operator === '??' && !literal.nullish))
      return stops
        ? getTypeDecidingParts(e.left, fromSpread)
        : [
            ...getTypeDecidingParts(e.left, fromSpread),
            ...getTypeDecidingParts(e.right, fromSpread),
          ]
    }
    case AST_NODE_TYPES.SequenceExpression: {
      const last = e.expressions[e.expressions.length - 1]
      return last ? getTypeDecidingParts(last, fromSpread) : []
    }
    case AST_NODE_TYPES.ArrayExpression:
      return e.elements.flatMap((el) =>
        el ? getTypeDecidingParts(el, fromSpread) : [],
      )
    case AST_NODE_TYPES.ObjectExpression:
      return objectTypeParts(e, fromSpread)
    case AST_NODE_TYPES.NewExpression:
    case AST_NODE_TYPES.CallExpression:
      // Explicit type arguments usually flow into the result type.
      return !fromSpread && e.typeArguments ? [e.typeArguments] : []
    case AST_NODE_TYPES.FunctionExpression:
    case AST_NODE_TYPES.ArrowFunctionExpression:
    case AST_NODE_TYPES.ClassExpression:
      // Their signatures are walked like any other declaration.
      // In an inline spread, the ordinary signature walk can report type
      // arguments that do not survive inference. Leave those members opaque.
      return fromSpread ? [] : [e]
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
  fromSpread = false,
): TSESTree.Node[] {
  const found: TSESTree.Node[] = []
  function visit(n: TSESTree.Node): void {
    if (isFunction(n)) return
    if (
      (n.type === AST_NODE_TYPES.ReturnStatement ||
        n.type === AST_NODE_TYPES.YieldExpression) &&
      n.argument
    ) {
      found.push(...getTypeDecidingParts(n.argument, fromSpread))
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
    found.push(...getTypeDecidingParts(body, fromSpread))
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
