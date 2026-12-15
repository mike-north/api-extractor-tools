/**
 * Type parameter change detection.
 */

import type {
  AnalyzableNode,
  ChangeDescriptor,
  ChangeImpact,
  TypeParameterInfo,
  ChangeTag,
} from '../types.js'
import type { ChangeDetail } from './change-details.js'
import { typeParameterDefaultsEquivalent } from '../parser/core.js'
import { sameTokens } from './syntax.js'

function sameType(before?: string, after?: string): boolean {
  return (
    before === after ||
    (before !== undefined &&
      after !== undefined &&
      sameTokens(before, after, (type) => `type Compared = ${type}\n`))
  )
}

interface TypeParameterChange {
  kind:
    | 'added'
    | 'removed'
    | 'constraint-changed'
    | 'default-changed'
    | 'variance-changed'
  name: string
  oldValue?: string
  newValue?: string
  impact?: ChangeImpact
}

/**
 * Detects changes in type parameters between two nodes.
 */
function detectTypeParameterChanges(
  oldNode: AnalyzableNode,
  newNode: AnalyzableNode,
): TypeParameterChange[] {
  const oldTypeParams = oldNode.typeInfo.typeParameters ?? []
  const newTypeParams = newNode.typeInfo.typeParameters ?? []

  const changes: TypeParameterChange[] = []

  // Create maps for easier lookup
  const oldByName = new Map<string, TypeParameterInfo>(
    oldTypeParams.map((tp) => [tp.name, tp]),
  )
  const newByName = new Map<string, TypeParameterInfo>(
    newTypeParams.map((tp) => [tp.name, tp]),
  )

  // Check for removed type parameters
  for (const oldTp of oldTypeParams) {
    if (!newByName.has(oldTp.name)) {
      changes.push({
        kind: 'removed',
        name: oldTp.name,
      })
    }
  }

  // Check for added type parameters
  for (const newTp of newTypeParams) {
    if (!oldByName.has(newTp.name)) {
      changes.push({
        kind: 'added',
        name: newTp.name,
        newValue: newTp.default,
      })
    }
  }

  // Check for constraint and default changes on matching type parameters
  for (const oldTp of oldTypeParams) {
    const newTp = newByName.get(oldTp.name)
    if (!newTp) continue

    // Constraint change
    if (!sameType(oldTp.constraint, newTp.constraint)) {
      changes.push({
        kind: 'constraint-changed',
        name: oldTp.name,
        oldValue: oldTp.constraint,
        newValue: newTp.constraint,
      })
    }

    const varianceAllows = (
      variance: TypeParameterInfo['effectiveVariance'],
    ): [narrowToWide: boolean, wideToNarrow: boolean] | undefined => {
      switch (variance) {
        case 'out':
          return [true, false]
        case 'in':
          return [false, true]
        case 'in-out':
          return [false, false]
        case 'bivariant':
          return [true, true]
        default:
          return undefined
      }
    }
    const oldAssignability = varianceAllows(oldTp.effectiveVariance)
    const newAssignability = varianceAllows(newTp.effectiveVariance)
    const effectiveVarianceBecameRestrictive =
      oldAssignability !== undefined &&
      newAssignability !== undefined &&
      oldAssignability.some(
        (allowed, index) => allowed && !newAssignability[index],
      )
    const varianceBecameInvariant =
      newTp.variance === 'in-out' && oldTp.variance !== 'in-out'
    const varianceChangedDirection =
      oldTp.variance !== undefined &&
      newTp.variance !== undefined &&
      oldTp.variance !== 'in-out' &&
      newTp.variance !== 'in-out' &&
      oldTp.variance !== newTp.variance
    const annotationChanged = oldTp.variance !== newTp.variance
    if (
      annotationChanged &&
      (effectiveVarianceBecameRestrictive ||
        (oldTp.effectiveVariance === undefined &&
          newTp.effectiveVariance === undefined &&
          (varianceBecameInvariant || varianceChangedDirection)))
    ) {
      changes.push({
        kind: 'variance-changed',
        name: oldTp.name,
        oldValue: oldTp.variance,
        newValue: newTp.variance,
      })
    }

    // Default change
    if (!sameType(oldTp.default, newTp.default)) {
      const defaultsMatch =
        oldTp.default !== undefined && newTp.default !== undefined
          ? typeParameterDefaultsEquivalent(newTp)
          : false
      changes.push({
        kind: 'default-changed',
        name: oldTp.name,
        oldValue: oldTp.default,
        newValue: newTp.default,
        impact: defaultsMatch === false ? undefined : 'equivalent',
      })
    }
  }

  return changes
}

/**
 * Creates a ChangeDescriptor for non-modified actions (used internally).
 */
function createSimpleDescriptor(
  target: 'type-parameter',
  action: 'added' | 'removed',
  tags: ChangeTag[] = [],
): ChangeDescriptor {
  return {
    target,
    action,
    tags: new Set(tags),
  } as ChangeDescriptor
}

/**
 * Creates a ChangeDescriptor for modified actions (used internally).
 */
function createModifiedDescriptor(
  target: 'type-parameter',
  aspect: 'constraint' | 'default-type' | 'type',
  impact: ChangeImpact,
  tags: Array<'affects-type-parameter'> = [],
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
 * Yields a change detail for each type parameter change between two versions of
 * a declaration.
 * @internal
 */
export function* classifyTypeParameterChanges(
  oldNode: AnalyzableNode,
  newNode: AnalyzableNode,
): Generator<ChangeDetail> {
  for (const change of detectTypeParameterChanges(oldNode, newNode)) {
    yield describeTypeParameterChange(change, oldNode.path)
  }
}

function describeTypeParameterChange(
  change: TypeParameterChange,
  path: string,
): ChangeDetail {
  switch (change.kind) {
    case 'added':
      return {
        descriptor: createSimpleDescriptor('type-parameter', 'added', [
          'affects-type-parameter',
          ...(change.newValue
            ? (['has-default'] as const)
            : (['now-required'] as const)),
        ]),
        explanation: `Added type parameter '${change.name}' to '${path}'`,
      }
    case 'removed':
      return {
        descriptor: createSimpleDescriptor('type-parameter', 'removed', [
          'affects-type-parameter',
        ]),
        explanation: `Removed type parameter '${change.name}' from '${path}'`,
      }
    case 'constraint-changed': {
      // Loosening constraint (removing or broadening) is widening (less restrictive)
      // Tightening constraint (adding or narrowing) is narrowing (more restrictive)
      const impact: ChangeImpact = !change.newValue
        ? 'widening' // Removed constraint
        : !change.oldValue
          ? 'narrowing' // Added constraint
          : 'undetermined' // Changed constraint

      return {
        descriptor: createModifiedDescriptor(
          'type-parameter',
          'constraint',
          impact,
          ['affects-type-parameter'],
        ),
        explanation:
          change.oldValue && change.newValue
            ? `Changed constraint on type parameter '${change.name}' in '${path}' from '${change.oldValue}' to '${change.newValue}'`
            : change.newValue
              ? `Added constraint '${change.newValue}' to type parameter '${change.name}' in '${path}'`
              : `Removed constraint from type parameter '${change.name}' in '${path}' (was '${change.oldValue}')`,
      }
    }
    case 'default-changed': {
      // Adding a default is widening (type parameter becomes optional)
      // Removing a default is narrowing (type parameter becomes required)
      const impact: ChangeImpact =
        change.impact ??
        (!change.oldValue
          ? 'widening' // Added default
          : !change.newValue
            ? 'narrowing' // Removed default
            : 'undetermined') // Changed default

      return {
        descriptor: createModifiedDescriptor(
          'type-parameter',
          'default-type',
          impact,
          ['affects-type-parameter'],
        ),
        explanation:
          change.oldValue && change.newValue
            ? `Changed default type of type parameter '${change.name}' in '${path}' from '${change.oldValue}' to '${change.newValue}'`
            : change.newValue
              ? `Added default type '${change.newValue}' to type parameter '${change.name}' in '${path}'`
              : `Removed default type from type parameter '${change.name}' in '${path}' (was '${change.oldValue}')`,
      }
    }
    case 'variance-changed': {
      const impact: ChangeImpact =
        change.newValue === 'in-out' ? 'narrowing' : 'unrelated'

      return {
        descriptor: createModifiedDescriptor('type-parameter', 'type', impact, [
          'affects-type-parameter',
        ]),
        explanation: `Changed variance of type parameter '${change.name}' in '${path}' from '${change.oldValue ?? 'inferred'}' to '${change.newValue ?? 'inferred'}'`,
      }
    }
  }
}
