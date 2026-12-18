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

/**
 * Marks an instance member that shares its name with a static member of the
 * same class.
 * @internal
 */
export function markStaticCounterpart(instance: MemberNode): void {
  instance[hasStaticCounterpart] = true
}

/**
 * Returns a member's display path, adding `.prototype` for an instance member
 * that shares its name with a static member.
 * @internal
 */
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

/**
 * Records the source text and tokens of a container node for later lookup.
 * @internal
 */
export function rememberSourceTokens(
  container: TSESTree.Node,
  sourceTokens: SourceTokens,
): void {
  tokensByContainer.set(container, sourceTokens)
}

/**
 * Returns the source text and tokens recorded for a container node, if any.
 * @internal
 */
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
 * @internal
 */
export function toSourceRange(node: TSESTree.Node): SourceRange {
  return {
    start: toSourcePosition(node.loc.start, node.range[0]),
    end: toSourcePosition(node.loc.end, node.range[1]),
  }
}

/**
 * Extracts the source text for a node.
 * @internal
 */
export function getNodeText(source: string, node: TSESTree.Node): string {
  return source.slice(node.range[0], node.range[1])
}

/**
 * Builds the dotted path of an export, using bracket notation for a name that
 * is not an identifier.
 * @internal
 */
export function exportPath(name: string, parent?: string): string {
  if (/^[$_\p{ID_Start}][$\p{ID_Continue}\u200c\u200d]*$/u.test(name)) {
    return parent ? `${parent}.${name}` : name
  }
  return `${parent ?? ''}[${JSON.stringify(name)}]`
}
