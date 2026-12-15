import type * as ts from 'typescript'
import { SyntaxKind } from 'typescript'
import { declarationIdentity, declarationSymbol } from '../parser/bindings.js'
import type { AnalyzableNode, ModuleAnalysisWithTypes } from '../types.js'

/**
 * Returns true when the only source changes rename stable exported bindings.
 * @internal
 */
export function onlyPrivateBindingRenames(
  before: ModuleAnalysisWithTypes,
  after: ModuleAnalysisWithTypes,
): boolean {
  if (!(before.symbols instanceof Map) || !(after.symbols instanceof Map))
    return false
  const oldMarkers = exportMarkers(before)
  const newMarkers = exportMarkers(after)
  let renamed = false

  const oldAssignment = exportAssignmentBinding(before)
  const newAssignment = exportAssignmentBinding(after)
  if (
    oldAssignment &&
    newAssignment &&
    oldAssignment.node.path !== newAssignment.node.path
  ) {
    if (
      before.nodes.has(newAssignment.node.path) ||
      after.nodes.has(oldAssignment.node.path)
    ) {
      return false
    }
    renamed = true
  }

  const oldBindings = publicBindings(before)
  const newBindings = publicBindings(after)
  for (const [path, oldNode] of oldBindings) {
    const newNode = newBindings.get(path)
    const oldIdentity = declarationIdentity(oldNode)
    const newIdentity = newNode && declarationIdentity(newNode)
    if (!oldIdentity || !newIdentity || oldIdentity.path === newIdentity.path)
      continue
    if (
      before.nodes.has(newIdentity.path) ||
      after.nodes.has(oldIdentity.path) ||
      oldBindings.has(newIdentity.path) ||
      newBindings.has(oldIdentity.path)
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

function publicBindings(
  analysis: ModuleAnalysisWithTypes,
): Map<string, AnalyzableNode> {
  const bindings = new Map<string, AnalyzableNode>()
  const visit = (node: AnalyzableNode): void => {
    if (bindings.has(node.path)) return
    bindings.set(node.path, node)
    for (const child of node.children.values()) {
      if (child.modifiers.has('exported')) visit(child)
    }
  }
  for (const node of analysis.exports.values()) visit(node)
  return bindings
}

function exportMarkers(
  analysis: ModuleAnalysisWithTypes,
): Map<ts.Symbol, string> {
  const names = new Map<ts.Symbol, string[]>()
  const add = (symbol: ts.Symbol, path: string) => {
    const paths = names.get(symbol) ?? []
    paths.push(path)
    names.set(symbol, paths)
  }
  for (const [name, symbol] of analysis.symbols) {
    add(symbol, name)
  }
  for (const node of publicBindings(analysis).values()) {
    const symbol = node.astNode && declarationSymbol(node.astNode)
    if (symbol) add(symbol, node.path)
  }
  const assignment = exportAssignmentBinding(analysis)
  if (assignment) names.set(assignment.symbol, ['export='])
  return new Map(
    [...names].map(([symbol, paths]) => [
      symbol,
      `public:${paths.sort().join(',')}`,
    ]),
  )
}

/**
 * Finds the node and symbol bound by the module's `export =` assignment, if it
 * has one.
 * @internal
 */
export function exportAssignmentBinding(analysis: ModuleAnalysisWithTypes) {
  if (typeof analysis.program?.getSourceFile !== 'function') return undefined
  const sourceFile = analysis.program.getSourceFile(analysis.filename)
  const assignment = sourceFile?.statements.find(
    (statement): statement is ts.ExportAssignment =>
      statement.kind === SyntaxKind.ExportAssignment &&
      (statement as ts.ExportAssignment).isExportEquals === true,
  )
  if (!assignment) return undefined
  const symbol = analysis.checker.getSymbolAtLocation(assignment.expression)
  if (!symbol) return undefined
  const node = analysis.nodes.get(assignment.expression.getText(sourceFile))
  return node ? { node, symbol } : undefined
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
