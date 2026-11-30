/**
 * Source location utilities for converting typescript-estree positions
 * to our internal SourcePosition and SourceRange types.
 */

import type { TSESTree } from '@typescript-eslint/typescript-estree'
import type { AnalyzableNode, SourceRange, SourcePosition } from '../types.js'

const hasStaticCounterpart = Symbol(
  'instance member shares a name with a static member',
)
type MemberNode = AnalyzableNode & { [hasStaticCounterpart]?: true }

export function markStaticCounterpart(instance: MemberNode): void {
  instance[hasStaticCounterpart] = true
}

export function memberDisplayPath(node: MemberNode): string {
  const { parent, path } = node
  return node[hasStaticCounterpart] && parent
    ? `${parent}.prototype${path.slice(parent.length)}`
    : path
}

interface SourceTokens {
  source: string
  tokens: readonly TSESTree.Token[]
}

const tokensByContainer = new WeakMap<TSESTree.Node, SourceTokens>()

export function rememberSourceTokens(
  container: TSESTree.Node,
  sourceTokens: SourceTokens,
): void {
  tokensByContainer.set(container, sourceTokens)
}

export function sourceTokensFor(
  container: TSESTree.Node,
): SourceTokens | undefined {
  return tokensByContainer.get(container)
}

/**
 * Converts a typescript-estree position to our SourcePosition.
 */
function toSourcePosition(
  loc: TSESTree.Position,
  offset: number,
): SourcePosition {
  return {
    line: loc.line, // Already 1-based in typescript-estree
    column: loc.column, // Already 0-based
    offset,
  }
}

/**
 * Converts a typescript-estree location to our SourceRange.
 */
export function toSourceRange(node: TSESTree.Node): SourceRange {
  return {
    start: toSourcePosition(node.loc.start, node.range[0]),
    end: toSourcePosition(node.loc.end, node.range[1]),
  }
}

/**
 * Extracts the source text for a node.
 */
export function getNodeText(source: string, node: TSESTree.Node): string {
  return source.slice(node.range[0], node.range[1])
}

export function exportPath(name: string, parent?: string): string {
  if (/^[$_\p{ID_Start}][$\p{ID_Continue}\u200c\u200d]*$/u.test(name)) {
    return parent ? `${parent}.${name}` : name
  }
  return `${parent ?? ''}[${JSON.stringify(name)}]`
}
