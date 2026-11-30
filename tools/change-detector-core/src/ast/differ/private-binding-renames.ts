import type * as ts from 'typescript'
import { SyntaxKind } from 'typescript'
import { declarationIdentity } from '../parser/bindings.js'
import type { ModuleAnalysisWithTypes } from '../types.js'

/** Returns true when the only source changes rename stable exported bindings. */
export function onlyPrivateBindingRenames(
  before: ModuleAnalysisWithTypes,
  after: ModuleAnalysisWithTypes,
): boolean {
  if (!(before.symbols instanceof Map) || !(after.symbols instanceof Map))
    return false
  const oldMarkers = exportMarkers(before)
  const newMarkers = exportMarkers(after)
  let renamed = false

  for (const [name, oldNode] of before.exports) {
    const newNode = after.exports.get(name)
    const oldIdentity = declarationIdentity(oldNode)
    const newIdentity = newNode && declarationIdentity(newNode)
    if (!oldIdentity || !newIdentity || oldIdentity.path === newIdentity.path)
      continue
    if (
      before.nodes.has(newIdentity.path) ||
      after.nodes.has(oldIdentity.path) ||
      before.exports.has(oldIdentity.path) ||
      after.exports.has(newIdentity.path)
    ) {
      return false
    }
    renamed = true
  }

  return (
    renamed &&
    normalizedTokens(before, oldMarkers) === normalizedTokens(after, newMarkers)
  )
}

function exportMarkers(
  analysis: ModuleAnalysisWithTypes,
): Map<ts.Symbol, string> {
  const names = new Map<ts.Symbol, string[]>()
  for (const [name, symbol] of analysis.symbols) {
    const paths = names.get(symbol) ?? []
    paths.push(name)
    names.set(symbol, paths)
  }
  return new Map(
    [...names].map(([symbol, paths]) => [
      symbol,
      `public:${paths.sort().join(',')}`,
    ]),
  )
}

function normalizedTokens(
  analysis: ModuleAnalysisWithTypes,
  markers: ReadonlyMap<ts.Symbol, string>,
): string | undefined {
  const sourceFile = analysis.program.getSourceFile(analysis.filename)
  if (!sourceFile) return undefined

  const tokens: string[] = []
  function visit(node: ts.Node): void {
    const children = node.getChildren(sourceFile)
    if (children.length > 0) {
      for (const child of children) visit(child)
      return
    }
    if (node.kind === SyntaxKind.PublicKeyword) return
    const symbol = analysis.checker.getSymbolAtLocation(node)
    tokens.push((symbol && markers.get(symbol)) ?? node.getText(sourceFile))
  }
  visit(sourceFile)
  return tokens.join('\0')
}
