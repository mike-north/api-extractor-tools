/**
 * Node matching algorithm for comparing two analyses.
 */

import type { AnalyzableNode } from '../types.js'

interface MatchResult {
  matched: Array<{ old: AnalyzableNode; new: AnalyzableNode }>
  removed: AnalyzableNode[]
  added: AnalyzableNode[]
}

export function indexClassMembers(nodes: Map<string, AnalyzableNode>) {
  return new Map(
    Array.from(nodes.values(), (node) => [
      classMemberKey(node.name, node.modifiers.has('static')),
      node,
    ]),
  )
}

export function classMemberKey(name: string, isStatic: boolean): string {
  return `${isStatic ? 'static' : 'instance'} ${name}`
}

/**
 * Matches nodes between two analyses by name/path.
 */
export function matchNodes(
  oldNodes: Map<string, AnalyzableNode>,
  newNodes: Map<string, AnalyzableNode>,
  matchClassMembers = false,
): MatchResult {
  const matched: Array<{ old: AnalyzableNode; new: AnalyzableNode }> = []
  const removed: AnalyzableNode[] = []
  const added: AnalyzableNode[] = []

  const oldByKey = matchClassMembers ? indexClassMembers(oldNodes) : oldNodes
  const newNodesCopy = matchClassMembers
    ? indexClassMembers(newNodes)
    : new Map(newNodes)

  // Find matches by name
  for (const [name, oldNode] of oldByKey) {
    const newNode = newNodesCopy.get(name)
    if (newNode) {
      matched.push({ old: oldNode, new: newNode })
      newNodesCopy.delete(name)
    } else {
      removed.push(oldNode)
    }
  }

  // Remaining new nodes are additions
  for (const [, newNode] of newNodesCopy) {
    added.push(newNode)
  }

  return { matched, removed, added }
}
