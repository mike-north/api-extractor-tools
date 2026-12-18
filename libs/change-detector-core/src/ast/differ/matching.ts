/**
 * Node matching algorithm for comparing two analyses.
 */

import type { AnalyzableNode } from '../types.js'
import {
  computedSymbolIdentity,
  memberLookupName,
  memberSpellings,
} from '../parser/declaration-extraction.js'

interface MatchResult {
  matched: Array<{ old: AnalyzableNode; new: AnalyzableNode }>
  removed: AnalyzableNode[]
  added: AnalyzableNode[]
}

/**
 * Indexes class members by their lookup name and whether they are static.
 * @internal
 */
export function indexClassMembers(nodes: Map<string, AnalyzableNode>) {
  return new Map(
    Array.from(nodes.values(), (node) => [
      classMemberKey(memberLookupName(node), node.modifiers.has('static')),
      node,
    ]),
  )
}

/**
 * Builds the key that tells a static class member apart from an instance member
 * of the same name.
 * @internal
 */
export function classMemberKey(name: string, isStatic: boolean): string {
  return `${isStatic ? 'static' : 'instance'} ${name}`
}

function matchUnresolvedSymbols(
  oldNodes: AnalyzableNode[],
  newNodes: Map<string, AnalyzableNode>,
  result: MatchResult,
  matchClassMembers: boolean,
): void {
  type Candidate = { key: string; node: AnalyzableNode }
  const unresolved = new Map<string, Candidate>()
  const resolved = new Map<string, Candidate>()
  const spellingKey = (spelling: string, node: AnalyzableNode) =>
    matchClassMembers
      ? classMemberKey(spelling, node.modifiers.has('static'))
      : spelling

  for (const [key, node] of newNodes) {
    const symbol = computedSymbolIdentity(node)
    if (symbol === undefined) continue
    const index = symbol === null ? unresolved : resolved
    for (const spelling of memberSpellings(node) ?? []) {
      index.set(spellingKey(spelling, node), { key, node })
    }
  }

  for (const node of oldNodes) {
    const symbol = computedSymbolIdentity(node)
    const index = symbol === null ? resolved : unresolved
    let match: Candidate | undefined
    if (symbol !== undefined) {
      for (const spelling of memberSpellings(node) ?? []) {
        const candidate = index.get(spellingKey(spelling, node))
        if (candidate && newNodes.delete(candidate.key)) {
          match = candidate
          break
        }
      }
    }
    if (match) result.matched.push({ old: node, new: match.node })
    else result.removed.push(node)
  }
}

/**
 * Matches nodes between two analyses by name/path.
 * @internal
 */
export function matchNodes(
  oldNodes: Map<string, AnalyzableNode>,
  newNodes: Map<string, AnalyzableNode>,
  matchClassMembers = false,
): MatchResult {
  const result: MatchResult = { matched: [], removed: [], added: [] }
  const unmatched: AnalyzableNode[] = []

  const oldByKey = matchClassMembers ? indexClassMembers(oldNodes) : oldNodes
  const newNodesCopy = matchClassMembers
    ? indexClassMembers(newNodes)
    : new Map(newNodes)

  // Find matches by name
  for (const [name, oldNode] of oldByKey) {
    const newNode = newNodesCopy.get(name)
    if (newNode) {
      result.matched.push({ old: oldNode, new: newNode })
      newNodesCopy.delete(name)
    } else {
      unmatched.push(oldNode)
    }
  }

  if (unmatched.length && newNodesCopy.size) {
    // When only one side has a unique-symbol identity, retain matching by spelling.
    matchUnresolvedSymbols(unmatched, newNodesCopy, result, matchClassMembers)
  } else {
    result.removed = unmatched
  }
  result.added = [...newNodesCopy.values()]
  return result
}
