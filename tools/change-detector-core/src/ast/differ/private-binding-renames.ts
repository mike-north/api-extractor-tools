import type * as ts from 'typescript'
import { SyntaxKind } from 'typescript'
import { declarationIdentity } from '../parser/bindings.js'
import type { ModuleAnalysisWithTypes } from '../types.js'

interface PrivateBindingRenameAnalysis {
  onlyPrivateBindingRenames: boolean
  enumRenamed: boolean
  nonEnumPaths: ReadonlySet<string>
}

/** Describes source changes that only rename stable exported bindings. */
export function analyzePrivateBindingRenames(
  before: ModuleAnalysisWithTypes,
  after: ModuleAnalysisWithTypes,
): PrivateBindingRenameAnalysis {
  const incompatible = (): PrivateBindingRenameAnalysis => ({
    onlyPrivateBindingRenames: false,
    enumRenamed: false,
    nonEnumPaths: new Set(),
  })
  if (!(before.symbols instanceof Map) || !(after.symbols instanceof Map))
    return incompatible()
  const oldMarkers = exportMarkers(before)
  const newMarkers = exportMarkers(after)
  let renamed = false
  let enumRenamed = false
  const nonEnumPaths = new Set<string>()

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
      return incompatible()
    }
    renamed = true
  }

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
      return incompatible()
    }
    if (oldNode.kind === 'enum' || newNode.kind === 'enum') enumRenamed = true
    else nonEnumPaths.add(oldNode.path)
    renamed = true
  }

  return {
    onlyPrivateBindingRenames:
      renamed &&
      normalizedTokens(before, oldMarkers) ===
        normalizedTokens(after, newMarkers),
    enumRenamed,
    nonEnumPaths,
  }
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
  const assignment = exportAssignmentBinding(analysis)
  if (assignment) names.set(assignment.symbol, ['export='])
  return new Map(
    [...names].map(([symbol, paths]) => [
      symbol,
      `public:${paths.sort().join(',')}`,
    ]),
  )
}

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
