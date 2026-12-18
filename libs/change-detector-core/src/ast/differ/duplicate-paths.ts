import type { AnalyzableNode, ApiChange } from '../types.js'
import { describeUnchanged } from './change-classification.js'
import { withChangeDetails } from './change-details.js'

type Declaration = NonNullable<AnalyzableNode['astNode']>

function isPublic(
  node: AnalyzableNode | undefined,
  parent: AnalyzableNode | undefined,
) {
  return (
    node !== undefined &&
    ((parent !== undefined && parent.kind !== 'namespace') ||
      node.modifiers.has('exported'))
  )
}

/**
 * Prefer public paths when the same edit was also found through a local declaration.
 * @internal
 */
export function preferPublicPaths(changes: ApiChange[]): ApiChange[] {
  const publicEdits = new Map<Declaration, ApiChange[]>()
  const localPaths = new Set<ApiChange>()

  function index(
    change: ApiChange,
    oldParent?: AnalyzableNode,
    newParent?: AnalyzableNode,
    oldPublic = true,
    newPublic = true,
  ): void {
    const { oldNode, newNode } = change
    const oldVisible = oldPublic && isPublic(oldNode, oldParent)
    const newVisible = newPublic && isPublic(newNode, newParent)
    const declaration = oldNode?.astNode ?? newNode?.astNode
    if (oldVisible || newVisible) {
      if (declaration) {
        const entries = publicEdits.get(declaration) ?? []
        entries.push(change)
        publicEdits.set(declaration, entries)
      }
    } else {
      localPaths.add(change)
    }
    for (const child of change.nestedChanges) {
      index(child, oldNode, newNode, oldVisible, newVisible)
    }
  }

  function prune(change: ApiChange): ApiChange[] {
    const hadChildren = change.nestedChanges.length > 0
    change.nestedChanges = change.nestedChanges.flatMap(prune)
    if (!localPaths.has(change)) return [change]

    const oldDeclaration = change.oldNode?.astNode
    const newDeclaration = change.newNode?.astNode
    const declaration = oldDeclaration ?? newDeclaration
    const hasPublicEdit =
      declaration !== undefined &&
      publicEdits
        .get(declaration)
        ?.some(
          (entry) =>
            entry.oldNode?.astNode === oldDeclaration &&
            entry.newNode?.astNode === newDeclaration &&
            entry.descriptor.action === change.descriptor.action &&
            entry.descriptor.aspect === change.descriptor.aspect &&
            entry.descriptor.impact === change.descriptor.impact,
        )
    if (hasPublicEdit) {
      if (!change.nestedChanges.length) return []
      Object.assign(change, describeUnchanged(change.nodeKind))
      change.descriptor.tags.add('has-nested-changes')
      return [withChangeDetails(change, [])]
    }
    if (hadChildren && !change.nestedChanges.length) {
      if (change.descriptor.impact === 'equivalent') return []
      change.descriptor.tags.delete('has-nested-changes')
    }
    return [change]
  }

  for (const change of changes) index(change)
  return changes.flatMap(prune)
}
