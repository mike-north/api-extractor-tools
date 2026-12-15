import {
  AST_NODE_TYPES,
  simpleTraverse,
  type TSESTree,
} from '@typescript-eslint/typescript-estree'
import { declarationType } from '../parser/bindings.js'
import { sourceTokensFor } from '../parser/source-location.js'
import type { AnalyzableNode } from '../types.js'

function memberKey(
  node: TSESTree.Node,
  parent: TSESTree.Node | undefined,
  objectAlias: boolean,
) {
  if (node.type === AST_NODE_TYPES.TSEnumMember) return node.id
  if (
    'key' in node &&
    (parent?.type === AST_NODE_TYPES.ClassBody ||
      parent?.type === AST_NODE_TYPES.TSInterfaceBody ||
      (objectAlias && parent?.type === AST_NODE_TYPES.TSTypeLiteral))
  ) {
    return node.key
  }
  return undefined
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

function declarationSyntax(root: TSESTree.Node, objectAlias: boolean) {
  const sourceTokens = sourceTokensFor(root)
  if (!sourceTokens) return undefined
  const { source, tokens } = sourceTokens
  const omitted = new Set<number>()
  const names = new Map<number, { end: number; value: string }>()
  const rawNames = new Map<string, Set<string>>()
  const keyNodes = new Set<TSESTree.Node>()
  const positions = new Map<TSESTree.Node, number>()
  const structure: Array<[string, number]> = []
  let unresolvedKey = false

  simpleTraverse(root, {
    enter(node, parent) {
      positions.set(node, structure.length)
      structure.push([
        keyNodes.has(node) ? 'key' : node.type,
        parent ? positions.get(parent)! : -1,
      ])
      const computed = 'key' in node && 'computed' in node && node.computed
      if (
        computed &&
        (node.key.type !== AST_NODE_TYPES.Literal ||
          (typeof node.key.value !== 'string' &&
            typeof node.key.value !== 'number'))
      ) {
        unresolvedKey = true
      }

      const key = memberKey(node, parent, objectAlias)
      if (!key) return
      const value =
        key.type === AST_NODE_TYPES.Identifier
          ? key.name
          : key.type === AST_NODE_TYPES.Literal && typeof key.value === 'string'
            ? key.value
            : undefined
      if (value !== undefined) {
        keyNodes.add(key)
        names.set(key.range[0], { end: key.range[1], value })
        const spellings = rawNames.get(value) ?? new Set<string>()
        spellings.add(source.slice(key.range[0], key.range[1]))
        rawNames.set(value, spellings)
      }

      if ('accessibility' in node && node.accessibility === 'public') {
        const start =
          ('decorators' in node && node.decorators.at(-1)?.range[1]) ||
          node.range[0]
        for (let i = firstToken(tokens, start); i < tokens.length; i++) {
          const [from, to] = tokens[i]!.range
          if (from >= key.range[0]) break
          if (source.slice(from, to) === 'public') {
            omitted.add(from)
            break
          }
        }
      }
    },
  })
  if (unresolvedKey) return undefined
  // Preserve an observable spelling change when one declaration mixes
  // equivalent spellings of the same member (and may merge overload groups).
  if ([...rawNames.values()].some((spellings) => spellings.size > 1)) {
    return undefined
  }

  const text: Array<string | [string]> = []
  const [start, end] = root.range
  let previous = start
  for (let i = firstToken(tokens, start); i < tokens.length; i++) {
    const [from, to] = tokens[i]!.range
    if (from >= end) break
    // Preserve comments between tokens, including member documentation.
    const trivia = source.slice(previous, from).trim()
    if (trivia) text.push(trivia)
    previous = to
    if (omitted.has(from)) continue
    const name = names.get(from)
    text.push(name?.end === to ? [name.value] : source.slice(from, to))
  }
  text.push(source.slice(previous, end).trim())
  return JSON.stringify([text, structure])
}

interface DeclarationSpelling {
  syntax: string
  types: string
}

const spellings = new WeakMap<TSESTree.Node, DeclarationSpelling | null>()

function declarationSpelling(node: AnalyzableNode) {
  const ast = node.astNode
  if (!ast) return null
  const existing = spellings.get(ast)
  if (existing !== undefined) return existing
  const syntax = declarationSyntax(ast, node.kind === 'type-alias')
  const types = syntax === undefined ? undefined : declarationType(ast)
  const spelling =
    syntax !== undefined && types !== undefined ? { syntax, types } : null
  spellings.set(ast, spelling)
  return spelling
}

/**
 * Accepts spelling equivalence only for an entire matched declaration.
 * @internal
 */
export function sameDeclarationSpelling(
  before: AnalyzableNode,
  after: AnalyzableNode,
): boolean {
  const kind = before.kind
  if (
    before.kind !== after.kind ||
    before.path !== after.path ||
    before.typeInfo.raw === after.typeInfo.raw ||
    before.metadata?.deprecated !== after.metadata?.deprecated ||
    before.metadata?.deprecationMessage !==
      after.metadata?.deprecationMessage ||
    before.modifiers.size !== after.modifiers.size ||
    [...before.modifiers].some((modifier) => !after.modifiers.has(modifier)) ||
    (kind !== 'class' &&
      kind !== 'interface' &&
      kind !== 'enum' &&
      kind !== 'namespace' &&
      kind !== 'type-alias')
  ) {
    return false
  }
  const oldSpelling = declarationSpelling(before)
  if (!oldSpelling) return false
  const newSpelling = declarationSpelling(after)
  return (
    oldSpelling.syntax === newSpelling?.syntax &&
    oldSpelling.types === newSpelling.types
  )
}
