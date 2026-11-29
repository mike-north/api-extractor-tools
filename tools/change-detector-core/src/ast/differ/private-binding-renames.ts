import type * as ts from 'typescript'
import { declarationIdentity } from '../parser/bindings.js'
import type { ModuleAnalysisWithTypes } from '../types.js'

/** Matches renamed local bindings through their stable public export names. */
export function privateBindingRenames(
  before: ModuleAnalysisWithTypes,
  after: ModuleAnalysisWithTypes,
): Map<string, string> {
  const oldTargets = new Map<string, Set<string>>()
  const newTargets = new Map<string, Set<string>>()

  function record(targets: Map<string, Set<string>>, from: string, to: string) {
    const paths = targets.get(from) ?? new Set<string>()
    paths.add(to)
    targets.set(from, paths)
  }

  for (const [name, oldNode] of before.exports) {
    const newNode = after.exports.get(name)
    if (!newNode) continue
    const oldIdentity = declarationIdentity(oldNode)
    const newIdentity = declarationIdentity(newNode)
    if (!oldIdentity || !newIdentity) continue
    record(oldTargets, oldIdentity.path, newIdentity.path)
    record(newTargets, newIdentity.path, oldIdentity.path)
  }

  const renames = new Map<string, string>()
  for (const [oldName, targets] of oldTargets) {
    if (targets.size !== 1) continue
    const [newName] = targets
    if (
      newName !== undefined &&
      oldName !== newName &&
      newTargets.get(newName)?.size === 1 &&
      !before.nodes.has(newName) &&
      !after.nodes.has(oldName) &&
      !before.exports.has(oldName) &&
      !after.exports.has(newName)
    ) {
      renames.set(oldName, newName)
    }
  }
  return renames
}

/** Compares sources after replacing only references to corresponding local bindings. */
export function onlyPrivateBindingRenames(
  before: ModuleAnalysisWithTypes,
  after: ModuleAnalysisWithTypes,
  renames: ReadonlyMap<string, string>,
): boolean {
  const beforeNames = new Map<string, string>()
  const afterNames = new Map<string, string>()
  for (const [oldName, newName] of renames) {
    const marker = `\0${oldName}\0`
    beforeNames.set(oldName, marker)
    afterNames.set(newName, marker)
  }
  const normalized = normalizeBindings(before, beforeNames)
  return (
    normalized !== undefined &&
    normalized === normalizeBindings(after, afterNames)
  )
}

function normalizeBindings(
  analysis: ModuleAnalysisWithTypes,
  names: ReadonlyMap<string, string>,
): string | undefined {
  const file = analysis.program.getSourceFile(analysis.filename)
  if (!file || file.text.includes('\0')) return undefined
  const source = file.text

  const bindings = new Map<ts.Symbol, string>()
  for (const [name, node] of analysis.exports) {
    const identity = declarationIdentity(node)
    const marker = identity && names.get(identity.path)
    const symbol = analysis.symbols.get(name)
    if (marker && symbol) bindings.set(symbol, marker)
  }

  const parts: string[] = []
  let offset = 0
  function visit(node: ts.Node): void {
    if ('escapedText' in node) {
      const symbol = analysis.checker.getSymbolAtLocation(node)
      const marker = symbol && bindings.get(symbol)
      if (marker) {
        parts.push(source.slice(offset, node.getStart(file)), marker)
        offset = node.end
      }
    }
    node.forEachChild(visit)
  }
  visit(file)
  return parts.join('') + source.slice(offset)
}
