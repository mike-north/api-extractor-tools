import {
  AST_NODE_TYPES,
  simpleTraverse,
  type TSESTree,
} from '@typescript-eslint/typescript-estree'
import { inferredSignature } from '../parser/bindings.js'
import { sourceTokensFor } from '../parser/source-location.js'

interface MemberSpelling {
  group: string
  key?: TSESTree.Node
  name?: string
}

function memberSpelling(node: TSESTree.Node): MemberSpelling {
  const key =
    node.type === AST_NODE_TYPES.TSEnumMember
      ? node.id
      : 'computed' in node && 'key' in node
        ? node.key
        : undefined
  const computed =
    node.type !== AST_NODE_TYPES.TSEnumMember &&
    'computed' in node &&
    node.computed
  if (key?.type === AST_NODE_TYPES.Literal) {
    if (typeof key.value === 'string') {
      return { group: `name:${key.value}`, key, name: key.value }
    }
    if (typeof key.value === 'number') return { group: `name:${key.value}` }
  }
  if (computed) return { group: 'computed' }
  if (key?.type === AST_NODE_TYPES.Identifier) {
    return { group: `name:${key.name}`, key, name: key.name }
  }
  if (key?.type === AST_NODE_TYPES.PrivateIdentifier) {
    return { group: `private:${key.name}` }
  }
  if (
    (node.type === AST_NODE_TYPES.TSDeclareFunction ||
      node.type === AST_NODE_TYPES.FunctionDeclaration) &&
    node.id
  ) {
    return { group: `function:${node.id.name}` }
  }
  return { group: node.type }
}

function membersOf(container: TSESTree.Node): TSESTree.Node[] {
  switch (container.type) {
    case AST_NODE_TYPES.ClassDeclaration:
    case AST_NODE_TYPES.TSInterfaceDeclaration:
      return container.body.body
    case AST_NODE_TYPES.TSEnumDeclaration:
      return container.body.members
    case AST_NODE_TYPES.TSModuleDeclaration:
      return (
        container.body?.type === AST_NODE_TYPES.TSModuleBlock
          ? container.body.body
          : []
      ).flatMap((statement) => {
        const declaration =
          statement.type === AST_NODE_TYPES.ExportNamedDeclaration
            ? statement.declaration
            : statement
        return declaration?.type === AST_NODE_TYPES.FunctionDeclaration ||
          declaration?.type === AST_NODE_TYPES.TSDeclareFunction
          ? [declaration]
          : []
      })
    default:
      return []
  }
}

type SourceTokens = NonNullable<ReturnType<typeof sourceTokensFor>>

interface MemberGroup {
  entries: MemberSyntax[]
  source: SourceTokens
}

export interface MemberSyntax extends MemberSpelling {
  node: TSESTree.Node
  siblings: MemberGroup
  index: number
}

const memberIndexes = new WeakMap<
  TSESTree.Node,
  Map<TSESTree.Node, MemberSyntax> | null
>()

function containsNonLiteralComputedName(member: TSESTree.Node): boolean {
  let found = false
  simpleTraverse(member, {
    enter(node) {
      if ('key' in node && memberSpelling(node).group === 'computed') {
        found = true
      }
    },
  })
  return found
}

export function memberSyntax(container: TSESTree.Node | undefined) {
  if (!container) return undefined
  const existing = memberIndexes.get(container)
  if (existing !== undefined) return existing
  const source = sourceTokensFor(container)
  if (!source) return undefined

  const members = membersOf(container)
  // An unchanged expression can resolve to a different key when another
  // declaration changes. Keep the ordinary comparison for the whole container.
  if (members.some(containsNonLiteralComputedName)) {
    memberIndexes.set(container, null)
    return null
  }

  const groups = new Map<string, MemberGroup>()
  const index = new Map<TSESTree.Node, MemberSyntax>()
  for (const node of members) {
    const member = memberSpelling(node)
    const { group } = member
    let siblings = groups.get(group)
    if (!siblings) {
      siblings = { entries: [], source }
      groups.set(group, siblings)
    }
    const entry = { ...member, node, siblings, index: siblings.entries.length }
    siblings.entries.push(entry)
    index.set(entry.node, entry)
  }
  memberIndexes.set(container, index)
  return index
}

function firstToken(tokens: readonly TSESTree.Token[], offset: number): number {
  let start = 0
  let end = tokens.length
  while (start < end) {
    const middle = Math.floor((start + end) / 2)
    if (tokens[middle]!.range[0] < offset) start = middle + 1
    else end = middle
  }
  return start
}

function needsInference(node: TSESTree.Node): boolean {
  switch (node.type) {
    case AST_NODE_TYPES.MethodDefinition:
      return (
        (node.kind === 'method' || node.kind === 'get') &&
        Boolean(node.value.body) &&
        !node.value.returnType
      )
    case AST_NODE_TYPES.FunctionDeclaration:
      return Boolean(node.body) && !node.returnType
    case AST_NODE_TYPES.PropertyDefinition:
      return !node.typeAnnotation
    default:
      return false
  }
}

function memberSignature(
  member: MemberSyntax,
  { source, tokens }: SourceTokens,
) {
  const { node, key, name } = member
  const inferred = inferredSignature(node)
  // A declaration can be absent from the analysis when another member shares
  // its key. Its inferred type is then unavailable for comparison.
  if (inferred === undefined && needsInference(node)) return undefined
  const [start, end] = node.range
  const publicModifier =
    'accessibility' in node && node.accessibility === 'public' && 'key' in node
      ? node.key.range[0]
      : undefined
  const modifiersStart =
    'decorators' in node ? (node.decorators.at(-1)?.range[1] ?? start) : start
  const text: Array<string | [string]> = []
  for (let i = firstToken(tokens, start); i < tokens.length; i++) {
    const [from, to] = tokens[i]!.range
    if (from >= end) break
    const token = source.slice(from, to)
    if (
      publicModifier !== undefined &&
      from >= modifiersStart &&
      from < publicModifier &&
      token === 'public'
    ) {
      continue
    }
    text.push(
      key && name !== undefined && from === key.range[0] && to === key.range[1]
        ? [name]
        : token,
    )
  }

  // Identical tokens can be parsed differently where a newline is significant.
  const positions = new Map<TSESTree.Node, number>()
  const structure: Array<[string, number]> = []
  simpleTraverse(node, {
    enter(child, parent) {
      positions.set(child, structure.length)
      structure.push([
        child === key ? 'key' : child.type,
        parent ? positions.get(parent)! : -1,
      ])
    },
  })
  return [text, structure, inferred]
}

const groupSignatures = new WeakMap<MemberGroup, string | null>()
const comparedGroups = new WeakMap<MemberGroup, WeakMap<MemberGroup, boolean>>()

function groupSignature(group: MemberGroup): string | null {
  const cached = groupSignatures.get(group)
  if (cached !== undefined) return cached
  const members = group.entries.map((member) =>
    memberSignature(member, group.source),
  )
  const signature = members.includes(undefined) ? null : JSON.stringify(members)
  groupSignatures.set(group, signature)
  return signature
}

export function sameMemberSyntax(
  before: MemberSyntax,
  after: MemberSyntax,
): boolean {
  const oldGroup = before.siblings
  const newGroup = after.siblings
  let comparisons = comparedGroups.get(oldGroup)
  if (!comparisons) {
    comparisons = new WeakMap()
    comparedGroups.set(oldGroup, comparisons)
  }
  const cached = comparisons.get(newGroup)
  if (cached !== undefined) return cached
  const oldSignature = groupSignature(oldGroup)
  const same =
    oldSignature !== null &&
    oldGroup.entries.length === newGroup.entries.length &&
    oldSignature === groupSignature(newGroup)
  comparisons.set(newGroup, same)
  return same
}
