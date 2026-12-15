/**
 * Change classification and type impact determination.
 */

import { AST_NODE_TYPES } from '@typescript-eslint/typescript-estree'
import {
  TypeFlags,
  TypeFormatFlags,
  type Type,
  type TypeChecker,
} from 'typescript'
import type {
  AnalyzableNode,
  ChangeDescriptor,
  ChangeTarget,
  ChangeAspect,
  ChangeImpact,
  ChangeTag,
  DiffContext,
  NodeKind,
  SignatureInfo,
} from '../types.js'
import { detectParameterReordering } from './parameter-reordering.js'
import { classifyTypeParameterChanges } from './type-parameter-changes.js'
import type { ChangeDetail } from './change-details.js'
import { sameTokens, tokenKey } from './syntax.js'
import { markOutputAssignmentBreak } from './output-compatibility.js'
import {
  declarationSymbol,
  declarationIdentity,
  hasNamespaceValue,
  wasPreviouslyOmitted,
  isReferencedOutsideDeclaration,
} from '../parser/bindings.js'
import {
  computedSymbolIdentity,
  declarationForComparison,
  memberSpellings,
  overloadImplementation,
} from '../parser/declaration-extraction.js'

const containerKinds = new Set<NodeKind>([
  'interface',
  'class',
  'enum',
  'namespace',
])

function sameHeritage(before: string[], after: string[]): boolean {
  return (
    before.length === after.length &&
    before.every((clause, i) =>
      sameTokens(
        clause,
        after[i]!,
        (text) => `class Derived extends ${text}\n{}`,
      ),
    )
  )
}

type SignatureGroups = Map<string, [SignatureInfo, ...SignatureInfo[]]>

function groupSignatures(
  signatures: SignatureInfo[],
  keys: Map<string, string>,
) {
  const groups: SignatureGroups = new Map()
  const order: string[] = []
  for (const signature of signatures) {
    let key = keys.get(signature.normalized)
    if (key === undefined) {
      key = tokenKey(
        signature.normalized,
        (text) => `interface Compared { method${text}\n}`,
        true,
      )
      keys.set(signature.normalized, key)
    }
    const group = groups.get(key)
    if (group) group.push(signature)
    else groups.set(key, [signature])
    order.push(key)
  }
  return { groups, order }
}

function findOverloadParameterReordering(
  before: SignatureGroups,
  after: SignatureGroups,
) {
  for (const [key, signatures] of before) {
    const matches = after.get(key)
    if (!matches) continue
    const names = (signature: SignatureInfo) =>
      JSON.stringify(signature.parameters.map(({ name }) => name))
    const matchedNames = new Set(matches.map(names))
    for (const signature of signatures) {
      if (matchedNames.has(names(signature))) continue
      const reordering = detectParameterReordering(signature, matches[0])
      if (reordering) return reordering
    }
  }
  return null
}

/**
 * Maps NodeKind to ChangeTarget for top-level exports.
 * @internal
 */
export function nodeKindToTarget(kind: NodeKind): ChangeTarget {
  switch (kind) {
    case 'property':
      return 'property'
    case 'method':
      return 'method'
    case 'parameter':
      return 'parameter'
    case 'type-parameter':
      return 'type-parameter'
    case 'enum-member':
      return 'enum-member'
    case 'index-signature':
      return 'index-signature'
    case 'getter':
    case 'setter':
      return 'accessor'
    case 'construct-signature':
      return 'constructor'
    default:
      return 'export'
  }
}

/**
 * Creates a ChangeDescriptor for non-modified actions.
 * @internal
 */
export function createSimpleDescriptor(
  target: ChangeTarget,
  action: 'added' | 'removed' | 'renamed' | 'reordered',
  tags: ChangeTag[] = [],
): ChangeDescriptor {
  return {
    target,
    action,
    tags: new Set(tags),
  } as ChangeDescriptor
}

/**
 * Creates a ChangeDescriptor for 'modified' actions.
 * Requires aspect and impact to be specified.
 */
function createModifiedDescriptor(
  target: ChangeTarget,
  aspect: ChangeAspect,
  impact: ChangeImpact,
  tags: ChangeTag[] = [],
): ChangeDescriptor {
  return {
    target,
    action: 'modified',
    aspect,
    impact,
    tags: new Set(tags),
  }
}

/**
 * Describes each changed aspect of a declaration for policy classification.
 *
 * @param oldNode - The old node
 * @param newNode - The new node
 * @param context - Optional diff context with TypeChecker for semantic analysis
 * @internal
 */
export function* describeChanges(
  oldNode: AnalyzableNode,
  newNode: AnalyzableNode,
  context?: DiffContext & { bothDeclarationFiles?: boolean },
): Generator<ChangeDetail> {
  yield* describeDeclarationChanges(
    declarationForComparison(
      oldNode,
      !oldNode.parent && (context?.oldSymbols?.has(oldNode.path) ?? false),
    ),
    declarationForComparison(
      newNode,
      !newNode.parent && (context?.newSymbols?.has(newNode.path) ?? false),
    ),
    context,
  )

  if (oldNode.kind !== newNode.kind || containerKinds.has(oldNode.kind)) return
  const target = nodeKindToTarget(oldNode.kind)
  const oldSpellings = memberSpellings(oldNode)
  const newSpellings = memberSpellings(newNode)
  const oldSymbol = computedSymbolIdentity(oldNode)
  const sameSymbol =
    typeof oldSymbol === 'string' &&
    oldSymbol === computedSymbolIdentity(newNode)
  if (
    !sameSymbol &&
    oldSpellings &&
    newSpellings &&
    (oldSpellings.size !== newSpellings.size ||
      [...oldSpellings].some((key) => !newSpellings.has(key)))
  ) {
    yield {
      descriptor: createModifiedDescriptor(target, 'type', 'undetermined'),
      explanation: `Changed the declaration spelling of '${oldNode.path}'`,
    }
  }

  const oldSignatures =
    oldNode.typeInfo.callSignatures ??
    oldNode.typeInfo.constructSignatures ??
    []
  const newSignatures =
    newNode.typeInfo.callSignatures ??
    newNode.typeInfo.constructSignatures ??
    []
  if (
    oldSignatures.length <= 1 &&
    newSignatures.length <= 1 &&
    !overloadImplementation(oldNode) &&
    !overloadImplementation(newNode)
  )
    return

  const keys = new Map<string, string>()
  const before = groupSignatures(oldSignatures, keys)
  const after = groupSignatures(newSignatures, keys)
  const removed = [...before.groups].flatMap(([key, signatures]) =>
    signatures.slice(after.groups.get(key)?.length ?? 0),
  )
  const added = [...after.groups].flatMap(([key, signatures]) =>
    signatures.slice(before.groups.get(key)?.length ?? 0),
  )
  if (removed.length || added.length) {
    const details = [
      ...removed.map(({ normalized }) => `removed ${normalized}`),
      ...added.map(({ normalized }) => `added ${normalized}`),
    ].join(', ')
    yield {
      descriptor: createModifiedDescriptor(
        target,
        'type',
        added.length ? 'unrelated' : 'narrowing',
      ),
      explanation: `Changed overloads of '${oldNode.path}' (${details})`,
    }
  } else if (before.order.some((key, index) => key !== after.order[index])) {
    yield {
      descriptor: createModifiedDescriptor(target, 'type', 'unrelated'),
      explanation: `Reordered overloads of '${oldNode.path}'`,
    }
  }

  const reordering = findOverloadParameterReordering(
    before.groups,
    after.groups,
  )
  if (reordering) {
    yield {
      descriptor: createSimpleDescriptor('parameter', 'reordered'),
      explanation: `Parameters reordered in '${oldNode.name}': ${reordering.summary}`,
    }
  }
}

function* describeDeclarationChanges(
  oldNode: AnalyzableNode,
  newNode: AnalyzableNode,
  context?: DiffContext & { bothDeclarationFiles?: boolean },
): Generator<ChangeDetail> {
  const target = nodeKindToTarget(oldNode.kind)

  if (oldNode.modifiers.has('exported') && !newNode.modifiers.has('exported')) {
    yield {
      descriptor: createSimpleDescriptor(target, 'removed'),
      explanation: `Export '${oldNode.path}' removed`,
    }
    return
  }

  // Preserve release recommendations for edits crossing a declaration form
  // that was previously omitted from comparison.
  if (wasPreviouslyOmitted(oldNode) !== wasPreviouslyOmitted(newNode)) {
    const added = wasPreviouslyOmitted(oldNode)
    yield {
      descriptor: createSimpleDescriptor(target, added ? 'added' : 'removed'),
      explanation: added
        ? `Declaration '${newNode.path}' added to a previously supported form`
        : `Declaration '${oldNode.path}' removed from a previously supported form`,
    }
  }

  const unreferenced =
    !isReferencedOutsideDeclaration(oldNode) &&
    !isReferencedOutsideDeclaration(newNode)
  const privateMember =
    oldNode.modifiers.has('private') && newNode.modifiers.has('private')
  // A direct local of a source namespace is omitted from its emitted declaration.
  // Nested namespaces remain comparison roots so their internal edits are reported.
  const nonEmittedNamespaceVariable =
    !context?.bothDeclarationFiles &&
    oldNode.kind === 'variable' &&
    newNode.kind === 'variable' &&
    oldNode.parent !== undefined &&
    newNode.parent !== undefined &&
    !oldNode.parent.includes('.') &&
    !newNode.parent.includes('.') &&
    !oldNode.modifiers.has('exported') &&
    !newNode.modifiers.has('exported')
  if (unreferenced && (privateMember || nonEmittedNamespaceVariable)) return

  const kinds = [oldNode.kind, newNode.kind]
  if (
    oldNode.kind !== newNode.kind &&
    (kinds.some((kind) => containerKinds.has(kind)) ||
      (kinds.includes('type-alias') &&
        (kinds.includes('variable') || kinds.includes('function'))))
  ) {
    yield {
      descriptor: createModifiedDescriptor(target, 'type', 'unrelated'),
      explanation: `Changed '${oldNode.path}' from a ${oldNode.kind} to a ${newNode.kind}`,
    }
    return
  }

  const wasTypeOnly = oldNode.modifiers.has('type-only-export')
  const isTypeOnly = newNode.modifiers.has('type-only-export')
  if (isTypeOnly && !wasTypeOnly) {
    yield {
      descriptor: createModifiedDescriptor(target, 'type', 'narrowing'),
      explanation: `Removed the value export of '${oldNode.path}'`,
    }
  }

  if (containerKinds.has(oldNode.kind)) {
    for (const modifier of ['const', 'declare'] as const) {
      // Declarations in a declaration file are already ambient.
      if (modifier === 'declare' && context?.bothDeclarationFiles) continue
      const hasModifier = newNode.modifiers.has(modifier)
      if (oldNode.modifiers.has(modifier) !== hasModifier) {
        yield {
          descriptor: createModifiedDescriptor(target, 'type', 'undetermined'),
          explanation: hasModifier
            ? `Added '${modifier}' modifier to '${oldNode.path}'`
            : `Removed '${modifier}' modifier from '${oldNode.path}'`,
        }
      }
    }
  }

  // Check for parameter reordering within corresponding signatures.
  // This check happens even when signatures are identical because
  // parameter reordering preserves types but changes names
  if (
    oldNode.kind === 'function' ||
    oldNode.kind === 'method' ||
    oldNode.kind === 'call-signature'
  ) {
    const reordering = detectParameterReordering(
      oldNode.typeInfo.callSignatures?.[0],
      newNode.typeInfo.callSignatures?.[0],
    )
    if (reordering) {
      yield {
        descriptor: createSimpleDescriptor('parameter', 'reordered'),
        explanation: `Parameters reordered in '${oldNode.name}': ${reordering.summary}`,
      }
    }
  }

  yield* classifyTypeParameterChanges(oldNode, newNode)

  // Check for enum member value changes
  if (
    oldNode.kind === 'enum-member' &&
    oldNode.typeInfo.signature !== newNode.typeInfo.signature
  ) {
    yield {
      descriptor: createModifiedDescriptor(
        'enum-member',
        'enum-value',
        'unrelated',
      ),
      explanation: `Changed value of enum member '${oldNode.name}' from '${oldNode.typeInfo.signature}' to '${newNode.typeInfo.signature}'`,
    }
    return
  }

  const oldIdentity = declarationIdentity(oldNode)
  const newIdentity = declarationIdentity(newNode)
  if (
    oldIdentity &&
    newIdentity &&
    (oldIdentity.nominal || newIdentity.nominal) &&
    oldIdentity.path !== newIdentity.path
  ) {
    yield {
      descriptor: createModifiedDescriptor(target, 'type', 'unrelated'),
      explanation: `Changed the declaration referenced by '${oldNode.path}' from '${oldIdentity.path}' to '${newIdentity.path}'`,
    }
  }

  const hadNamespaceValue = hasNamespaceValue(oldNode)
  const hasNewNamespaceValue = hasNamespaceValue(newNode)
  if (
    oldNode.kind === 'namespace' &&
    newNode.kind === 'namespace' &&
    hadNamespaceValue !== undefined &&
    hasNewNamespaceValue !== undefined &&
    hadNamespaceValue !== hasNewNamespaceValue
  ) {
    yield {
      descriptor: createModifiedDescriptor(target, 'type', 'unrelated'),
      explanation: hasNewNamespaceValue
        ? `Namespace '${oldNode.path}' became available as a value`
        : `Namespace '${oldNode.path}' is no longer available as a value`,
    }
  }

  const oldAccessor = isAccessor(oldNode)
  const newAccessor = isAccessor(newNode)
  if (
    (oldNode.kind === 'property' && newAccessor) ||
    (newNode.kind === 'property' && oldAccessor)
  ) {
    yield {
      descriptor: createModifiedDescriptor('accessor', 'type', 'unrelated'),
      explanation: newAccessor
        ? `Changed '${oldNode.path}' from a field to an accessor`
        : `Changed '${oldNode.path}' from an accessor to a field`,
    }
  }

  // Check for type changes
  const oldSignature = oldNode.typeInfo.signature
  const newSignature = newNode.typeInfo.signature
  const compareMembers =
    context?.options.includeNestedChanges && containerKinds.has(oldNode.kind)
  const aliasImpact =
    oldNode.kind === 'type-alias' && newNode.kind === 'type-alias'
      ? compareTypeMembers(
          oldNode.typeInfo.unionMembers ?? [oldSignature],
          newNode.typeInfo.unionMembers ?? [newSignature],
        )
      : undefined
  const generic = oldNode.typeInfo.callSignatures?.some(
    (signature) => signature.typeParameters.length > 0,
  )
  const signatureChanged =
    oldSignature !== newSignature &&
    !(
      generic &&
      sameTokens(
        oldSignature,
        newSignature,
        (text) => `interface Compared { method${text}\n}`,
      )
    )
  if (
    !compareMembers &&
    (signatureChanged || (aliasImpact && aliasImpact !== 'equivalent'))
  ) {
    const impact = aliasImpact ?? determineTypeImpact(oldNode, newNode, context)
    if (impact !== 'equivalent') {
      const breaksAssignment = breaksOutputAssignment(oldNode, newNode, context)
      const explanation =
        impact === 'widening'
          ? `Widened type of '${oldNode.path}' from '${oldSignature}' to '${newSignature}'`
          : impact === 'narrowing'
            ? `Narrowed type of '${oldNode.path}' from '${oldSignature}' to '${newSignature}'`
            : oldSignature === newSignature
              ? `Changed a constituent of type '${oldNode.path}'`
              : `Changed type of '${oldNode.path}' from '${oldSignature}' to '${newSignature}'`

      const descriptor = createModifiedDescriptor(target, 'type', impact)
      yield {
        descriptor: breaksAssignment
          ? markOutputAssignmentBreak(descriptor)
          : descriptor,
        explanation,
      }
    }
  }

  // Check for modifier changes
  const addedModifiers = [...newNode.modifiers].filter(
    (m) => !oldNode.modifiers.has(m),
  )
  const removedModifiers = [...oldNode.modifiers].filter(
    (m) => !newNode.modifiers.has(m),
  )

  // Check for readonly changes
  if (addedModifiers.includes('readonly')) {
    yield {
      descriptor: createModifiedDescriptor(target, 'readonly', 'narrowing'),
      explanation: `Made '${oldNode.path}' readonly`,
    }
  }
  if (removedModifiers.includes('readonly')) {
    yield {
      descriptor: createModifiedDescriptor(target, 'readonly', 'widening'),
      explanation: `Made '${oldNode.path}' writable (removed readonly)`,
    }
  }

  if (
    oldNode.kind === 'variable' &&
    newNode.kind === 'variable' &&
    addedModifiers.includes('const')
  ) {
    yield {
      descriptor: createModifiedDescriptor(target, 'readonly', 'narrowing'),
      explanation: `Made '${oldNode.path}' constant`,
    }
  }

  // Check for optionality changes
  if (addedModifiers.includes('optional')) {
    yield {
      descriptor: createModifiedDescriptor(target, 'optionality', 'widening', [
        'was-required',
        'now-optional',
      ]),
      explanation: `Made '${oldNode.path}' optional (was required)`,
    }
  }
  if (removedModifiers.includes('optional')) {
    yield {
      descriptor: createModifiedDescriptor(target, 'optionality', 'narrowing', [
        'was-optional',
        'now-required',
      ]),
      explanation: `Made '${oldNode.path}' required (was optional)`,
    }
  }

  // Check for abstract changes
  const wasAbstract = oldNode.modifiers.has('abstract')
  const isAbstract = newNode.modifiers.has('abstract')
  if (wasAbstract !== isAbstract) {
    yield {
      descriptor: createModifiedDescriptor(
        target,
        'abstractness',
        isAbstract ? 'narrowing' : 'widening',
      ),
      explanation: isAbstract
        ? `Made '${oldNode.path}' abstract`
        : `Made '${oldNode.path}' concrete (removed abstract)`,
    }
  }

  // Check for static changes
  const wasStatic = oldNode.modifiers.has('static')
  const isStatic = newNode.modifiers.has('static')
  if (wasStatic !== isStatic) {
    yield {
      descriptor: createModifiedDescriptor(target, 'staticness', 'unrelated'),
      explanation: isStatic
        ? `Made '${oldNode.path}' static`
        : `Made '${oldNode.path}' an instance member (removed static)`,
    }
  }

  // Check for visibility changes
  const visibilityModifiers = ['public', 'protected', 'private'] as const
  for (const mod of visibilityModifiers) {
    if (addedModifiers.includes(mod)) {
      yield {
        descriptor: createModifiedDescriptor(
          target,
          'visibility',
          'undetermined',
        ),
        explanation: `Changed visibility of '${oldNode.path}' to ${mod}`,
      }
    }
  }

  // Check for extends clause changes
  const oldExtends = oldNode.extends ?? []
  const newExtends = newNode.extends ?? []
  if (!sameHeritage(oldExtends, newExtends)) {
    // Adding extends is narrowing (more constraints)
    // Removing extends is widening (fewer constraints)
    const impact: ChangeImpact =
      oldExtends.length === 0
        ? 'narrowing' // Added extends
        : newExtends.length === 0
          ? 'widening' // Removed extends
          : 'undetermined' // Changed extends

    const explanation =
      oldExtends.length === 0
        ? `Added extends clause to '${newNode.path}': now extends ${newExtends.join(', ')}`
        : newExtends.length === 0
          ? `Removed extends clause from '${oldNode.path}' (no longer extends ${oldExtends.join(', ')})`
          : `Changed extends clause of '${oldNode.path}' from '${oldExtends.join(', ')}' to '${newExtends.join(', ')}'`

    yield {
      descriptor: createModifiedDescriptor(target, 'extends-clause', impact),
      explanation,
    }
  }

  // Check for implements clause changes
  const oldImplements = oldNode.implements ?? []
  const newImplements = newNode.implements ?? []
  if (!sameHeritage(oldImplements, newImplements)) {
    // Adding implements is narrowing (more constraints)
    // Removing implements is widening (fewer constraints)
    const impact: ChangeImpact =
      oldImplements.length === 0
        ? 'narrowing' // Added implements
        : newImplements.length === 0
          ? 'widening' // Removed implements
          : 'undetermined' // Changed implements

    const explanation =
      oldImplements.length === 0
        ? `Added implements clause to '${newNode.path}': now implements ${newImplements.join(', ')}`
        : newImplements.length === 0
          ? `Removed implements clause from '${oldNode.path}' (no longer implements ${oldImplements.join(', ')})`
          : `Changed implements clause of '${oldNode.path}' from '${oldImplements.join(', ')}' to '${newImplements.join(', ')}'`

    yield {
      descriptor: createModifiedDescriptor(target, 'implements-clause', impact),
      explanation,
    }
  }

  if (wasTypeOnly && !isTypeOnly) {
    yield {
      descriptor: createModifiedDescriptor(target, 'type', 'widening'),
      explanation: `Added a value export for '${oldNode.path}'`,
    }
  }

  // Check for deprecation changes
  const wasDeprecated = oldNode.metadata?.deprecated ?? false
  const isDeprecated = newNode.metadata?.deprecated ?? false

  if (!wasDeprecated && isDeprecated) {
    yield {
      descriptor: createModifiedDescriptor(target, 'deprecation', 'widening'),
      explanation: `Marked '${oldNode.path}' as @deprecated${newNode.metadata?.deprecationMessage ? `: ${newNode.metadata.deprecationMessage}` : ''}`,
    }
  }

  if (wasDeprecated && !isDeprecated) {
    yield {
      descriptor: createModifiedDescriptor(target, 'deprecation', 'narrowing'),
      explanation: `Removed @deprecated from '${oldNode.path}'`,
    }
  }
}

function breaksOutputAssignment(
  oldNode: AnalyzableNode,
  newNode: AnalyzableNode,
  context?: DiffContext,
): boolean {
  const oldSymbol = oldNode.astNode
    ? declarationSymbol(oldNode.astNode)
    : undefined
  const newSymbol = newNode.astNode
    ? declarationSymbol(newNode.astNode)
    : undefined
  const oldDeclaration = oldSymbol?.getDeclarations()?.[0]
  const newDeclaration = newSymbol?.getDeclarations()?.[0]
  if (
    !context ||
    !oldSymbol ||
    !newSymbol ||
    !oldDeclaration ||
    !newDeclaration
  ) {
    return false
  }

  const oldType = context.oldChecker.getTypeOfSymbolAtLocation(
    oldSymbol,
    oldDeclaration,
  )
  const newType = context.newChecker.getTypeOfSymbolAtLocation(
    newSymbol,
    newDeclaration,
  )
  const format = (checker: TypeChecker, type: Type) =>
    checker.typeToString(type, undefined, TypeFormatFlags.NoTruncation)
  const oldMembers = oldType.isUnion()
    ? oldType.types.map((type) => format(context.oldChecker, type))
    : [format(context.oldChecker, oldType)]
  const newTypes = newType.isUnion() ? newType.types : [newType]
  const newMembers = newTypes.map((type) => format(context.newChecker, type))
  const oldSet = new Set(oldMembers)
  const newSet = new Set(newMembers)

  // Type objects belong to different Programs, so compare their owning
  // checkers' stable representations instead of passing one to the other.
  if (
    oldSet.size === newSet.size &&
    [...oldSet].every((member) => newSet.has(member))
  ) {
    return false
  }
  if (newType.flags & TypeFlags.Unknown) {
    return (oldType.flags & (TypeFlags.Any | TypeFlags.Unknown)) === 0
  }
  if (!newType.isUnion()) return false
  if (
    newSet.size <= oldSet.size ||
    ![...oldSet].every((member) => newSet.has(member))
  ) {
    return false
  }

  const retainedTypes = newTypes.filter((_, index) =>
    oldSet.has(newMembers[index]!),
  )
  const addedTypes = newTypes.filter(
    (_, index) => !oldSet.has(newMembers[index]!),
  )
  if (retainedTypes.length === 0 || addedTypes.length === 0) return false

  const unionChecker = context.newChecker as TypeChecker & {
    getUnionType?: (types: readonly Type[]) => Type
  }
  const retainedUnion = unionChecker.getUnionType?.(retainedTypes)
  if (!retainedUnion) return false

  return addedTypes.some(
    (addedType) =>
      !context.newChecker.isTypeAssignableTo(addedType, retainedUnion),
  )
}

/**
 * Describes a declaration whose type did not change as an equivalent type
 * modification of its kind.
 * @internal
 */
export function describeUnchanged(kind: NodeKind): ChangeDetail {
  return {
    descriptor: createModifiedDescriptor(
      nodeKindToTarget(kind),
      'type',
      'equivalent',
    ),
    explanation: 'No significant change detected',
  }
}

function isAccessor(node: AnalyzableNode): boolean {
  const ast = node.astNode
  return (
    (ast?.type === AST_NODE_TYPES.MethodDefinition ||
      ast?.type === AST_NODE_TYPES.TSAbstractMethodDefinition) &&
    (ast.kind === 'get' || ast.kind === 'set')
  )
}

/**
 * Determines the semantic impact of a type change using TypeChecker.
 * Falls back to string-based heuristics when TypeChecker info is unavailable.
 */
function determineTypeImpact(
  oldNode: AnalyzableNode,
  newNode: AnalyzableNode,
  context?: DiffContext,
): ChangeImpact {
  const oldNorm = oldNode.typeInfo.signature.trim()
  const newNorm = newNode.typeInfo.signature.trim()

  if (oldNorm === newNorm) {
    return 'equivalent'
  }

  const oldSymbol = context?.oldSymbols?.get(oldNode.path)
  const newSymbol = context?.newSymbols?.get(newNode.path)
  const oldDecl = oldSymbol?.getDeclarations()?.[0]
  const newDecl = newSymbol?.getDeclarations()?.[0]
  if (!context || !oldSymbol || !newSymbol || !oldDecl || !newDecl) {
    return determineTypeImpactFromStrings(oldNorm, newNorm)
  }

  const { oldChecker, newChecker } = context
  const oldTsType = oldChecker.getTypeOfSymbolAtLocation(oldSymbol, oldDecl)
  const newTsType = newChecker.getTypeOfSymbolAtLocation(newSymbol, newDecl)
  return compareTypeMembers(
    oldTsType.isUnion()
      ? oldTsType.types.map((type) => oldChecker.typeToString(type))
      : [oldNorm],
    newTsType.isUnion()
      ? newTsType.types.map((type) => newChecker.typeToString(type))
      : [newNorm],
  )
}

function compareTypeMembers(
  oldTypes: string[],
  newTypes: string[],
): ChangeImpact {
  const oldMembers = new Set(oldTypes)
  const newMembers = new Set(newTypes)
  const oldSubsetOfNew = [...oldMembers].every((member) =>
    newMembers.has(member),
  )
  const newSubsetOfOld = [...newMembers].every((member) =>
    oldMembers.has(member),
  )

  if (oldSubsetOfNew) return newSubsetOfOld ? 'equivalent' : 'widening'
  if (newSubsetOfOld) return 'narrowing'
  return 'unrelated'
}

/**
 * String-based heuristics for type variance (fallback).
 */
function determineTypeImpactFromStrings(
  oldNorm: string,
  newNorm: string,
): ChangeImpact {
  // Check if new type is a union that includes old type (widening)
  if (newNorm.includes('|')) {
    const newParts = newNorm.split('|').map((p) => p.trim())
    if (newParts.includes(oldNorm)) {
      return 'widening'
    }
  }

  // Check if old type is a union that includes new type (narrowing)
  if (oldNorm.includes('|')) {
    const oldParts = oldNorm.split('|').map((p) => p.trim())
    if (oldParts.includes(newNorm)) {
      return 'narrowing'
    }
  }

  // Check for optional -> required (narrowing)
  if (oldNorm.includes('?') && !newNorm.includes('?')) {
    return 'narrowing'
  }

  // Check for required -> optional (widening)
  if (!oldNorm.includes('?') && newNorm.includes('?')) {
    return 'widening'
  }

  return 'undetermined'
}
