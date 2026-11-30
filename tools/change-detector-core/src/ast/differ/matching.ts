/**
 * Node matching algorithm for comparing two analyses.
 */

import type { AnalyzableNode } from '../types.js'

interface MatchResult {
  matched: Array<{ old: AnalyzableNode; new: AnalyzableNode }>
  removed: AnalyzableNode[]
  added: AnalyzableNode[]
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

  const memberKey = (node: AnalyzableNode) =>
    node.modifiers.has('static') ? `static ${node.name}` : node.name
  const indexMembers = (nodes: Map<string, AnalyzableNode>) =>
    new Map(Array.from(nodes.values(), (node) => [memberKey(node), node]))
  const oldByKey = matchClassMembers ? indexMembers(oldNodes) : oldNodes
  const newNodesCopy = matchClassMembers
    ? indexMembers(newNodes)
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

  if (matchClassMembers) {
    // An unmatched member can move between the instance and static sides.
    for (const oldNode of removed.splice(0)) {
      const oppositeKey = oldNode.modifiers.has('static')
        ? oldNode.name
        : `static ${oldNode.name}`
      const newNode = newNodesCopy.get(oppositeKey)
      if (newNode) {
        matched.push({ old: oldNode, new: newNode })
        newNodesCopy.delete(oppositeKey)
      } else {
        removed.push(oldNode)
      }
    }
  }

  // Remaining new nodes are additions
  for (const [, newNode] of newNodesCopy) {
    added.push(newNode)
  }

  return { matched, removed, added }
}
