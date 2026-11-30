/**
 * Node matching algorithm for comparing two analyses.
 */

import {
  AST_NODE_TYPES,
  type TSESTree,
} from '@typescript-eslint/typescript-estree'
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
): MatchResult {
  const matched: Array<{ old: AnalyzableNode; new: AnalyzableNode }> = []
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

function memberSpelling(node: TSESTree.Node) {
  const key =
    node.type === AST_NODE_TYPES.TSEnumMember ||
    node.type === AST_NODE_TYPES.TSDeclareFunction ||
    node.type === AST_NODE_TYPES.FunctionDeclaration
      ? node.id
      : 'key' in node && 'computed' in node
        ? node.key
        : undefined
  const computed =
    node.type !== AST_NODE_TYPES.TSEnumMember &&
    'computed' in node &&
    node.computed === true
  if (key?.type === AST_NODE_TYPES.Identifier) {
    return { name: key.name, computed, literal: false }
  }
  if (key?.type === AST_NODE_TYPES.Literal && typeof key.value === 'string') {
    return { name: key.value, computed, literal: true }
  }
  return undefined
}

function unambiguousSpellings(parent: AnalyzableNode) {
  const ast = parent.astNode
  let members: readonly (TSESTree.Node | null | undefined)[] = []
  if (
    ast?.type === AST_NODE_TYPES.ClassDeclaration ||
    ast?.type === AST_NODE_TYPES.TSInterfaceDeclaration
  ) {
    members = ast.body.body
  } else if (ast?.type === AST_NODE_TYPES.TSEnumDeclaration) {
    members = ast.body.members
  } else if (
    ast?.type === AST_NODE_TYPES.TSModuleDeclaration &&
    ast.body?.type === AST_NODE_TYPES.TSModuleBlock
  ) {
    members = ast.body.body.map((statement) =>
      statement.type === AST_NODE_TYPES.ExportNamedDeclaration
        ? statement.declaration
        : statement,
    )
  }
  const unique = new Map<string, TSESTree.Node | undefined>()
  for (const member of members) {
    const spelling = member && memberSpelling(member)
    if (spelling) {
      const { name } = spelling
      unique.set(name, unique.has(name) ? undefined : member)
    }
  }
  return unique
}

/** Uses the original key matches unless a member change is spelling-only. */
export function matchMembers(
  before: AnalyzableNode,
  after: AnalyzableNode,
  equivalent: (old: AnalyzableNode, next: AnalyzableNode) => boolean,
): MatchResult {
  const result = matchNodes(before.children, after.children)
  const couldBeSpellingOnly = ({
    old,
    new: next,
  }: MatchResult['matched'][number]) =>
    old.modifiers.has('public') !== next.modifiers.has('public') ||
    (old.typeInfo.callSignatures?.length &&
      old.typeInfo.signature !== next.typeInfo.signature)
  if (
    before.kind !== after.kind ||
    (!(result.removed.length && result.added.length) &&
      !result.matched.some(couldBeSpellingOnly))
  ) {
    return result
  }

  // A child can represent the last of several declarations, such as overloads.
  // Check the full member lists before pairing names with different spellings.
  const oldSpellings = unambiguousSpellings(before)
  const newSpellings = unambiguousSpellings(after)
  result.matched = result.matched.filter((pair) => {
    if (!couldBeSpellingOnly(pair)) return true
    const { old, new: next } = pair
    const spelling = old.astNode && memberSpelling(old.astNode)
    return (
      !spelling ||
      oldSpellings.get(spelling.name) !== old.astNode ||
      newSpellings.get(spelling.name) !== next.astNode ||
      !equivalent(old, next)
    )
  })

  const additions = new Map<TSESTree.Node | undefined, AnalyzableNode>(
    result.added.map((node) => [node.astNode, node]),
  )
  result.removed = result.removed.filter((old) => {
    const ast = old.astNode
    const spelling = ast && memberSpelling(ast)
    if (!spelling || oldSpellings.get(spelling.name) !== ast) return true

    const newAst = newSpellings.get(spelling.name)
    const candidate = additions.get(newAst)
    const next = newAst && memberSpelling(newAst)
    if (
      !candidate ||
      !next ||
      spelling.computed !== next.computed ||
      (spelling.computed && (!spelling.literal || !next.literal)) ||
      !equivalent(old, candidate)
    ) {
      return true
    }
    additions.delete(newAst)
    return false
  })
  result.added = result.added.filter((node) => additions.has(node.astNode))
  return result
}
