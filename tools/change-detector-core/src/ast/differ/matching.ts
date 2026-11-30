/**
 * Node matching algorithm for comparing two analyses.
 */

import { AST_NODE_TYPES } from '@typescript-eslint/typescript-estree'
import { exportPath } from '../parser/bindings.js'
import {
  memberSyntax,
  sameMemberSyntax,
  type MemberSyntax,
} from './member-syntax.js'
import type { AnalyzableNode } from '../types.js'

interface MatchedNodes {
  old: AnalyzableNode
  new: AnalyzableNode
  propertyPath?: string
}

interface MatchResult {
  matched: MatchedNodes[]
  removed: AnalyzableNode[]
  added: AnalyzableNode[]
}

/**
 * Matches nodes between two analyses by name/path.
 */
export function matchNodes(
  oldNodes: Map<string, AnalyzableNode>,
  newNodes: Map<string, AnalyzableNode>,
): MatchResult {
  const matched: MatchedNodes[] = []
  const removed: AnalyzableNode[] = []
  const added: AnalyzableNode[] = []

  const newNodesCopy = new Map(newNodes)

  // Find matches by name
  for (const [name, oldNode] of oldNodes) {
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

function spellingOnly(
  before: AnalyzableNode,
  after: AnalyzableNode,
  oldSyntax: MemberSyntax,
  newSyntax: MemberSyntax,
): boolean {
  return (
    before.kind === after.kind &&
    oldSyntax.group === newSyntax.group &&
    oldSyntax.index === newSyntax.index &&
    before.metadata?.deprecated === after.metadata?.deprecated &&
    before.metadata?.deprecationMessage ===
      after.metadata?.deprecationMessage &&
    (before.kind !== 'enum-member' ||
      before.typeInfo.signature === after.typeInfo.signature) &&
    sameMemberSyntax(oldSyntax, newSyntax)
  )
}

function isPlainProperty(entry: MemberSyntax): boolean {
  return (
    (entry.node.type === AST_NODE_TYPES.TSPropertySignature ||
      entry.node.type === AST_NODE_TYPES.PropertyDefinition) &&
    !entry.node.computed &&
    entry.siblings.entries.length === 1
  )
}

/** Reconciles member spellings only when all declarations in the group agree. */
export function matchMembers(
  before: AnalyzableNode,
  after: AnalyzableNode,
): MatchResult {
  const result = matchNodes(before.children, after.children)
  if (
    before.kind !== after.kind ||
    (!result.matched.length && !result.added.length)
  ) {
    return result
  }

  const oldMembers = memberSyntax(before.astNode)
  const newMembers = memberSyntax(after.astNode)
  if (!oldMembers || !newMembers) return result

  result.matched = result.matched.filter(({ old, new: next }) => {
    if (
      old.modifiers.has('public') === next.modifiers.has('public') &&
      old.typeInfo.signature === next.typeInfo.signature
    ) {
      return true
    }
    const oldEntry = old.astNode && oldMembers.get(old.astNode)
    const newEntry = next.astNode && newMembers.get(next.astNode)
    return (
      !oldEntry || !newEntry || !spellingOnly(old, next, oldEntry, newEntry)
    )
  })

  // Namespace aliases have independent public names, even when they refer to
  // the same declaration.
  if (
    before.kind === 'namespace' ||
    !result.removed.length ||
    !result.added.length
  ) {
    return result
  }

  const additions = new Map<string, AnalyzableNode>()
  for (const node of result.added) {
    const entry = node.astNode && newMembers.get(node.astNode)
    if (entry?.name !== undefined) {
      additions.set(JSON.stringify([entry.group, entry.index]), node)
    }
  }
  const paired = new Set<AnalyzableNode>()
  result.removed = result.removed.filter((old) => {
    const oldEntry = old.astNode && oldMembers.get(old.astNode)
    if (oldEntry?.name === undefined) return true
    const key = JSON.stringify([oldEntry.group, oldEntry.index])
    const next = additions.get(key)
    const newEntry = next?.astNode && newMembers.get(next.astNode)
    if (!next || !newEntry || paired.has(next)) return true

    if (!spellingOnly(old, next, oldEntry, newEntry)) {
      if (
        !isPlainProperty(oldEntry) ||
        !isPlainProperty(newEntry) ||
        old.typeInfo.signature === next.typeInfo.signature
      ) {
        return true
      }
      result.matched.push({
        old,
        new: next,
        propertyPath: exportPath(oldEntry.name, after.path),
      })
    }
    paired.add(next)
    return false
  })
  result.added = result.added.filter((node) => !paired.has(node))
  return result
}
