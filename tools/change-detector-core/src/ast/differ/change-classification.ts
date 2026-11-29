/**
 * Change classification and type impact determination.
 */

import { parse } from '@typescript-eslint/typescript-estree'
import type {
  AnalyzableNode,
  ChangeDescriptor,
  ChangeTarget,
  ChangeAspect,
  ChangeImpact,
  ChangeTag,
  DiffContext,
  NodeKind,
} from '../types.js'
import type { ParameterOrderAnalysis } from '../../parameter-analysis.js'
import { detectParameterReordering } from './parameter-reordering.js'
import { classifyTypeParameterChange } from './type-parameter-changes.js'

const containerKinds = new Set<NodeKind>([
  'interface',
  'class',
  'enum',
  'namespace',
])

function sameHeritage(before: string[], after: string[]): boolean {
  function tokens(clause: string) {
    const source = `class Derived extends ${clause}\n{}`
    // Compare source tokens so whitespace inside literal types stays significant.
    return parse(source, { tokens: true }).tokens?.map(
      ({ range: [start, end] }) => source.slice(start, end),
    )
  }
  return (
    before.length === after.length &&
    before.every((clause, i) => {
      const next = after[i]!
      if (clause === next) return true
      try {
        const left = tokens(clause)
        const right = tokens(next)
        return (
          left !== undefined &&
          right !== undefined &&
          left.length === right.length &&
          left.every((token, j) => token === right[j])
        )
      } catch {
        return false
      }
    })
  )
}

/**
 * Maps NodeKind to ChangeTarget for top-level exports.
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
 * Classifies the type of change between two nodes.
 * Returns a multi-dimensional ChangeDescriptor and human-readable explanation.
 *
 * @param oldNode - The old node
 * @param newNode - The new node
 * @param context - Optional diff context with TypeChecker for semantic analysis
 */
export function classifyChange(
  oldNode: AnalyzableNode,
  newNode: AnalyzableNode,
  context?: DiffContext & { bothDeclarationFiles?: boolean },
): {
  descriptor: ChangeDescriptor
  explanation: string
  parameterAnalysis?: ParameterOrderAnalysis
} {
  const target = nodeKindToTarget(oldNode.kind)

  if (oldNode.modifiers.has('exported') && !newNode.modifiers.has('exported')) {
    return {
      descriptor: createSimpleDescriptor(target, 'removed'),
      explanation: `Export '${oldNode.path}' removed`,
    }
  }

  const kinds = [oldNode.kind, newNode.kind]
  if (
    oldNode.kind !== newNode.kind &&
    (kinds.some((kind) => containerKinds.has(kind)) ||
      (kinds.includes('type-alias') &&
        (kinds.includes('variable') || kinds.includes('function'))))
  ) {
    return {
      descriptor: createModifiedDescriptor(target, 'type', 'unrelated'),
      explanation: `Changed '${oldNode.path}' from a ${oldNode.kind} to a ${newNode.kind}`,
    }
  }

  const wasTypeOnly = oldNode.modifiers.has('type-only-export')
  const isTypeOnly = newNode.modifiers.has('type-only-export')
  if (isTypeOnly && !wasTypeOnly) {
    return {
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
        return {
          descriptor: createModifiedDescriptor(target, 'type', 'undetermined'),
          explanation: hasModifier
            ? `Added '${modifier}' modifier to '${oldNode.path}'`
            : `Removed '${modifier}' modifier from '${oldNode.path}'`,
        }
      }
    }
  }

  // Check for parameter reordering (for functions/methods)
  // This check happens even when signatures are identical because
  // parameter reordering preserves types but changes names
  if (
    oldNode.kind === 'function' ||
    oldNode.kind === 'method' ||
    oldNode.kind === 'call-signature'
  ) {
    const reorderAnalysis = detectParameterReordering(oldNode, newNode)
    if (reorderAnalysis) {
      return {
        descriptor: createSimpleDescriptor('parameter', 'reordered'),
        explanation: `Parameters reordered in '${oldNode.name}': ${reorderAnalysis.summary}`,
        parameterAnalysis: reorderAnalysis,
      }
    }
  }

  // Check for type parameter changes (generics)
  const typeParamChange = classifyTypeParameterChange(oldNode, newNode)
  if (typeParamChange) {
    return typeParamChange
  }

  // Check for enum member value changes
  if (
    oldNode.kind === 'enum-member' &&
    oldNode.typeInfo.signature !== newNode.typeInfo.signature
  ) {
    return {
      descriptor: createModifiedDescriptor(
        'enum-member',
        'enum-value',
        'unrelated',
      ),
      explanation: `Changed value of enum member '${oldNode.name}' from '${oldNode.typeInfo.signature}' to '${newNode.typeInfo.signature}'`,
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
  if (
    !compareMembers &&
    (oldSignature !== newSignature ||
      (aliasImpact && aliasImpact !== 'equivalent'))
  ) {
    const impact = aliasImpact ?? determineTypeImpact(oldNode, newNode, context)

    const explanation =
      impact === 'equivalent'
        ? `Type of '${oldNode.path}' changed syntax but is semantically equivalent`
        : impact === 'widening'
          ? `Widened type of '${oldNode.path}' from '${oldNode.typeInfo.signature}' to '${newNode.typeInfo.signature}'`
          : impact === 'narrowing'
            ? `Narrowed type of '${oldNode.path}' from '${oldNode.typeInfo.signature}' to '${newNode.typeInfo.signature}'`
            : oldSignature === newSignature
              ? `Changed a constituent of type '${oldNode.path}'`
              : `Changed type of '${oldNode.path}' from '${oldNode.typeInfo.signature}' to '${newNode.typeInfo.signature}'`

    return {
      descriptor: createModifiedDescriptor(target, 'type', impact),
      explanation,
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
    return {
      descriptor: createModifiedDescriptor(target, 'readonly', 'narrowing'),
      explanation: `Made '${oldNode.path}' readonly`,
    }
  }
  if (removedModifiers.includes('readonly')) {
    return {
      descriptor: createModifiedDescriptor(target, 'readonly', 'widening'),
      explanation: `Made '${oldNode.path}' writable (removed readonly)`,
    }
  }

  // Check for optionality changes
  if (addedModifiers.includes('optional')) {
    return {
      descriptor: createModifiedDescriptor(target, 'optionality', 'widening', [
        'was-required',
        'now-optional',
      ]),
      explanation: `Made '${oldNode.path}' optional (was required)`,
    }
  }
  if (removedModifiers.includes('optional')) {
    return {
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
    return {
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
    return {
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
      return {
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

    return {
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

    return {
      descriptor: createModifiedDescriptor(target, 'implements-clause', impact),
      explanation,
    }
  }

  if (wasTypeOnly && !isTypeOnly) {
    return {
      descriptor: createModifiedDescriptor(target, 'type', 'widening'),
      explanation: `Added a value export for '${oldNode.path}'`,
    }
  }

  // Check for deprecation changes
  const wasDeprecated = oldNode.metadata?.deprecated ?? false
  const isDeprecated = newNode.metadata?.deprecated ?? false

  if (!wasDeprecated && isDeprecated) {
    return {
      descriptor: createModifiedDescriptor(target, 'deprecation', 'widening'),
      explanation: `Marked '${oldNode.path}' as @deprecated${newNode.metadata?.deprecationMessage ? `: ${newNode.metadata.deprecationMessage}` : ''}`,
    }
  }

  if (wasDeprecated && !isDeprecated) {
    return {
      descriptor: createModifiedDescriptor(target, 'deprecation', 'narrowing'),
      explanation: `Removed @deprecated from '${oldNode.path}'`,
    }
  }

  // No significant change detected at this level
  return {
    descriptor: createModifiedDescriptor(target, 'type', 'equivalent'),
    explanation: 'No significant change detected',
  }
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
