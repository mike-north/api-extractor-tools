/**
 * Core differ functionality - main entry points.
 */

import * as ts from 'typescript'
import type {
  AnalyzableNode,
  ModuleAnalysisWithTypes,
  ApiChange,
  ChangeDescriptor,
  DiffOptions,
} from '../types.js'
import { declarationIdentity } from '../parser/bindings.js'
import { matchNodes } from './matching.js'
import { detectRenames } from './rename-detection.js'
import {
  createSimpleDescriptor,
  describeChanges,
  describeUnchanged,
} from './change-classification.js'
import { withChangeDetails } from './change-details.js'
import { detectNestedChanges } from './nested-changes.js'
import { preferPublicPaths } from './duplicate-paths.js'
import {
  analyzePrivateBindingRenames,
  exportAssignmentBinding,
} from './private-binding-renames.js'
import { sameDeclarationSpelling } from './member-syntax.js'
import {
  changesBelowLimit,
  limitNestingDepth,
  setChangesBelowLimit,
} from './depth.js'

function comparisonRoots(analysis: ModuleAnalysisWithTypes) {
  const roots = new Map(analysis.exports)
  const exported = new Set(Array.from(roots.values(), (node) => node.astNode))
  const referenced = referencedTopLevelDeclarations(analysis)
  for (const [name, node] of analysis.nodes) {
    const reference = referenced.get(name)
    if (
      !node.parent &&
      (node.kind === 'namespace' || (node.kind === 'interface' && reference)) &&
      !exported.has(node.astNode)
    ) {
      let key = name
      while (roots.has(key)) key = `\0${key}`
      roots.set(
        key,
        reference && !reference.whole
          ? selectIndexedMembers(
              analysis,
              node,
              reference.declaration,
              reference.paths.values(),
            )
          : node,
      )
    }
  }
  return roots
}

function publicNodes(analysis: ModuleAnalysisWithTypes) {
  const nodes = new Map<string, AnalyzableNode>()
  function visit(node: AnalyzableNode): void {
    if (nodes.has(node.path)) return
    nodes.set(node.path, node)
    if (node.kind === 'enum') return
    for (const child of node.children.values()) {
      if (node.kind !== 'namespace' || child.modifiers.has('exported')) {
        visit(child)
      }
    }
  }
  for (const node of analysis.exports.values()) visit(node)
  return nodes
}

function enumShape(node: AnalyzableNode): string | undefined {
  if (
    node.kind !== 'enum' ||
    [...node.children.values()].some((child) => child.kind !== 'enum-member')
  ) {
    return undefined
  }
  return JSON.stringify([
    node.modifiers.has('const'),
    [...node.children.values()].map((member) => [
      member.name,
      member.typeInfo.signature,
    ]),
  ])
}

interface EnumPartitionWork {
  aliasEntries: number
  groupMembers: number
}

export function enumPartitionChanges(
  oldAnalysis: ModuleAnalysisWithTypes,
  newAnalysis: ModuleAnalysisWithTypes,
  work?: EnumPartitionWork,
) {
  const oldNodes = publicNodes(oldAnalysis)
  const newNodes = publicNodes(newAnalysis)
  const targetShapes = (nodes: Iterable<AnalyzableNode>) => {
    const shapes = new Map<string, string | undefined>()
    const declarations = new Map<string, AnalyzableNode['astNode']>()
    for (const node of nodes) {
      const identity = declarationIdentity(node)
      if (!identity || node.kind !== 'enum') continue
      const previousDeclaration = declarations.get(identity.path)
      if (node.astNode && previousDeclaration === node.astNode) continue
      const shape = enumShape(node)
      if (shape === undefined) continue
      if (!shapes.has(identity.path)) {
        shapes.set(identity.path, shape)
        declarations.set(identity.path, node.astNode)
      } else if (shapes.get(identity.path) !== shape) {
        shapes.set(identity.path, undefined)
      }
    }
    return shapes
  }
  const oldShapes = targetShapes(oldNodes.values())
  const newShapes = targetShapes(newNodes.values())
  const stableTargets = new Set(
    [...oldShapes].flatMap(([path, shape]) =>
      shape !== undefined && shape === newShapes.get(path) ? [path] : [],
    ),
  )
  const identities: Array<{ path: string; old: string; new: string }> = []
  for (const [path, oldNode] of oldNodes) {
    const newNode = newNodes.get(path)
    const oldIdentity = declarationIdentity(oldNode)
    const newIdentity = newNode && declarationIdentity(newNode)
    if (
      oldNode.kind === 'enum' &&
      newNode?.kind === 'enum' &&
      oldIdentity &&
      newIdentity &&
      stableTargets.has(oldIdentity.path) &&
      stableTargets.has(newIdentity.path)
    ) {
      identities.push({
        path,
        old: oldIdentity.path,
        new: newIdentity.path,
      })
      if (work) work.aliasEntries += 1
    }
  }
  const oldToNew = new Map<string, string>()
  const newToOld = new Map<string, string>()
  const changedOld = new Set<string>()
  const changedNew = new Set<string>()
  for (const identity of identities) {
    if (work) work.groupMembers += 1
    const previousNew = oldToNew.get(identity.old)
    const previousOld = newToOld.get(identity.new)
    if (previousNew !== undefined && previousNew !== identity.new) {
      changedOld.add(identity.old)
      changedNew.add(previousNew)
      changedNew.add(identity.new)
    }
    if (previousOld !== undefined && previousOld !== identity.old) {
      changedNew.add(identity.new)
      changedOld.add(previousOld)
      changedOld.add(identity.old)
    }
    oldToNew.set(identity.old, identity.new)
    newToOld.set(identity.new, identity.old)
  }
  const changed = new Set<string>()
  for (const identity of identities) {
    if (work) work.groupMembers += 1
    if (changedOld.has(identity.old) || changedNew.has(identity.new)) {
      changed.add(identity.path)
    }
  }
  return changed
}

interface DeclarationReference {
  whole: boolean
  paths: Map<string, IndexedAccessKey[]>
  declaration?: ts.InterfaceDeclaration
}

interface IndexedAccessKey {
  id: string
  name: string
  propertyName: string
  display: string
}

/** Finds local declarations exposed through the types of public exports. */
function referencedTopLevelDeclarations(analysis: ModuleAnalysisWithTypes) {
  const references = new Map<string, DeclarationReference>()
  if (!analysis.symbols || !analysis.checker) return references
  const exportedSymbols = Array.from(analysis.exports.keys()).flatMap(
    (name) => {
      const symbol = analysis.symbols.get(name)
      return symbol ? [symbol] : []
    },
  )
  const sourceFiles = new Set(
    exportedSymbols.flatMap((symbol) =>
      (symbol.getDeclarations() ?? []).map((declaration) =>
        declaration.getSourceFile(),
      ),
    ),
  )
  const queue = exportedSymbols.flatMap(
    (symbol) => symbol.getDeclarations() ?? [],
  )
  const seen = new Set<ts.Node>()

  while (queue.length) {
    const declaration = queue.pop()!
    if (seen.has(declaration)) continue
    seen.add(declaration)

    const sourceFile = declaration.getSourceFile()
    const visit = (node: ts.Node): void => {
      const member = node as ts.Node & {
        modifiers?: ts.NodeArray<ts.ModifierLike>
        name?: ts.Node
      }
      if (
        member.modifiers?.some(
          (modifier) => modifier.getText(sourceFile) === 'private',
        ) ||
        member.name?.getText(sourceFile).startsWith('#')
      ) {
        return
      }
      const parent = node.parent as ts.NamedDeclaration | undefined
      const symbol =
        parent?.name === node || !ts.isIdentifier(node)
          ? undefined
          : analysis.checker.getSymbolAtLocation(node)
      for (const referenced of symbol?.getDeclarations() ?? []) {
        if (!sourceFiles.has(referenced.getSourceFile())) continue
        const paths = indexedAccessPaths(analysis.checker, node)
        let topLevel: ts.Node = referenced
        const referencedSourceFile = referenced.getSourceFile()
        while (topLevel.parent && topLevel.parent !== referencedSourceFile) {
          topLevel = topLevel.parent
        }
        const name = (topLevel as ts.NamedDeclaration).name
        if (name && ts.isIdentifier(name)) {
          const current: DeclarationReference = references.get(name.text) ?? {
            whole: false,
            paths: new Map(),
          }
          if (ts.isInterfaceDeclaration(topLevel)) {
            current.declaration = topLevel
          }
          if (paths) {
            for (const path of paths) {
              current.paths.set(path.map(({ id }) => id).join('\0'), path)
            }
          } else {
            current.whole = true
          }
          references.set(name.text, current)
        }
        if (paths && ts.isInterfaceDeclaration(topLevel)) {
          for (const path of paths) {
            const selected = selectedDeclaration(
              analysis.checker,
              topLevel,
              path,
            )
            if (selected) queue.push(selected)
          }
        } else {
          queue.push(referenced)
        }
      }
      for (const child of node.getChildren(sourceFile)) visit(child)
    }
    visit(declaration)
  }

  return references
}

function indexedAccessPaths(
  checker: ts.TypeChecker,
  node: ts.Node,
): IndexedAccessKey[][] | undefined {
  let current = node
  let paths: IndexedAccessKey[][] = [[]]
  let selected = false
  while (true) {
    while (current.parent) {
      const parent = current.parent
      if (ts.isParenthesizedTypeNode(parent) && parent.type === current) {
        current = parent
      } else if (
        ts.isTypeReferenceNode(parent) &&
        parent.typeName === current &&
        !parent.typeArguments?.length
      ) {
        current = parent
      } else {
        break
      }
    }
    const parent = current.parent
    if (
      !parent ||
      !ts.isIndexedAccessTypeNode(parent) ||
      parent.objectType !== current
    ) {
      break
    }
    const keys = literalIndexKeys(checker, parent.indexType)
    if (!keys) return undefined
    paths = paths.flatMap((path) => keys.map((key) => [...path, key]))
    selected = true
    current = parent
  }
  return selected ? paths : undefined
}

function literalIndexKeys(
  checker: ts.TypeChecker,
  node: ts.TypeNode,
): IndexedAccessKey[] | undefined {
  let type = checker.getTypeAtLocation(node)
  if (type.flags & ts.TypeFlags.TypeParameter) {
    const constraint = checker.getBaseConstraintOfType(type)
    if (!constraint) return undefined
    type = constraint
  }

  const keys: IndexedAccessKey[] = []
  const add = (candidate: ts.Type): boolean => {
    if (candidate.isUnion()) return candidate.types.every(add)
    if (candidate.isStringLiteral()) {
      keys.push({
        id: `string:${candidate.value}`,
        name: candidate.value,
        propertyName: candidate.value,
        display: JSON.stringify(candidate.value),
      })
      return true
    }
    if (candidate.isNumberLiteral()) {
      const value = String(candidate.value)
      keys.push({
        id: `number:${value}`,
        name: value,
        propertyName: value,
        display: value,
      })
      return true
    }
    if (candidate.flags & ts.TypeFlags.UniqueESSymbol) {
      const name = checker.symbolToString(candidate.symbol, node)
      keys.push({
        id: `symbol:${name}`,
        name,
        propertyName: String(candidate.symbol.escapedName),
        display: `typeof ${name}`,
      })
      return true
    }
    return false
  }

  return add(type)
    ? Array.from(new Map(keys.map((key) => [key.id, key])).values())
    : undefined
}

function selectedDeclaration(
  checker: ts.TypeChecker,
  declaration: ts.InterfaceDeclaration,
  path: IndexedAccessKey[],
): ts.Declaration | undefined {
  const symbol = checker.getSymbolAtLocation(declaration.name)
  if (!symbol) return undefined
  let type = checker.getDeclaredTypeOfSymbol(symbol)
  let selected: ts.Declaration | undefined
  for (const key of path) {
    const property = type.getProperty(key.propertyName)
    selected = property?.valueDeclaration ?? property?.declarations?.[0]
    if (!property || !selected) return undefined
    type = checker.getTypeOfSymbolAtLocation(property, selected)
  }
  return selected
}

function selectIndexedMembers(
  analysis: ModuleAnalysisWithTypes,
  node: AnalyzableNode,
  declaration: ts.InterfaceDeclaration | undefined,
  paths: Iterable<IndexedAccessKey[]>,
): AnalyzableNode {
  const children = new Map<string, AnalyzableNode>()
  for (const path of paths) {
    let type = declaration
      ? analysis.checker.getDeclaredTypeOfSymbol(
          analysis.checker.getSymbolAtLocation(declaration.name)!,
        )
      : undefined
    for (const key of path) {
      const property = type?.getProperty(key.propertyName)
      const member = property?.valueDeclaration ?? property?.declarations?.[0]
      type =
        property && member
          ? analysis.checker.getTypeOfSymbolAtLocation(property, member)
          : undefined
    }
    const suffix = path.map((key) => `[${key.display}]`).join('')
    const signature = type
      ? analysis.checker.typeToString(
          type,
          undefined,
          ts.TypeFormatFlags.NoTruncation,
        )
      : 'missing'
    children.set(path.map(({ id }) => id).join('\0'), {
      path: `${node.path}${suffix}`,
      name: path.at(-1)!.name,
      kind: 'property',
      location: node.location,
      parent: node.path,
      typeInfo: { signature, raw: signature },
      modifiers: new Set(),
      children: new Map(),
    })
  }
  return {
    ...node,
    typeInfo: { signature: 'interface', raw: 'interface' },
    children,
    extends: undefined,
    implements: undefined,
  }
}

/**
 * Default diff options.
 */
const DEFAULT_DIFF_OPTIONS: Required<DiffOptions> = {
  renameThreshold: 0.8,
  includeNestedChanges: true,
  resolveTypeRelationships: true,
  maxNestingDepth: 10,
  detectParameterReordering: true,
}

/**
 * Compares two module analyses and produces API changes.
 *
 * Requires TypeChecker for accurate semantic analysis. Use `parseModuleWithTypes()`
 * to create the input analyses.
 *
 * @param oldAnalysis - The old (baseline) module analysis with TypeChecker
 * @param newAnalysis - The new module analysis with TypeChecker
 * @param options - Comparison options
 * @returns Array of API changes with multi-dimensional descriptors
 *
 * @alpha
 */
export function diffModules(
  oldAnalysis: ModuleAnalysisWithTypes,
  newAnalysis: ModuleAnalysisWithTypes,
  options: DiffOptions = {},
): ApiChange[] {
  const opts: Required<DiffOptions> = { ...DEFAULT_DIFF_OPTIONS, ...options }
  const changes: ApiChange[] = []
  const privateRenames = analyzePrivateBindingRenames(oldAnalysis, newAnalysis)
  if (privateRenames.onlyPrivateBindingRenames && !privateRenames.enumRenamed) {
    return changes
  }
  const compatibleNonEnumRenamePaths = privateRenames.onlyPrivateBindingRenames
    ? privateRenames.nonEnumPaths
    : new Set<string>()
  const oldAssignment = exportAssignmentBinding(oldAnalysis)
  const newAssignment = exportAssignmentBinding(newAnalysis)
  if (
    oldAssignment &&
    newAssignment &&
    oldAssignment.node.path !== newAssignment.node.path
  ) {
    changes.push({
      descriptor: createSimpleDescriptor('export', 'renamed'),
      path: 'export=',
      nodeKind: oldAssignment.node.kind,
      oldLocation: oldAssignment.node.location,
      newLocation: newAssignment.node.location,
      oldNode: oldAssignment.node,
      newNode: newAssignment.node,
      nestedChanges: [],
      context: {
        isNested: false,
        depth: 0,
        ancestors: [],
      },
      explanation: `Export assignment target changed from '${oldAssignment.node.name}' to '${newAssignment.node.name}'`,
    })
  }

  // Create diff context with each module's TypeChecker for semantic analysis
  const context = {
    oldChecker: oldAnalysis.checker,
    newChecker: newAnalysis.checker,
    options: opts,
    oldSymbols: oldAnalysis.symbols,
    newSymbols: newAnalysis.symbols,
    newPublicPaths: new Set(publicNodes(newAnalysis).keys()),
    enumPartitionChanges: enumPartitionChanges(oldAnalysis, newAnalysis),
    bothDeclarationFiles: [oldAnalysis, newAnalysis].every(({ filename }) =>
      /\.d\.(?:[cm]?ts)$/i.test(filename),
    ),
  }

  // Compare namespace declarations even if they have no public export.
  const { matched, removed, added } = matchNodes(
    comparisonRoots(oldAnalysis),
    comparisonRoots(newAnalysis),
  )

  // Detect renames among removed/added
  const renames = detectRenames(removed, added, opts.renameThreshold)
  const renamedOldPaths = new Set(renames.map((r) => r.oldNode.path))
  const renamedNewPaths = new Set(renames.map((r) => r.newNode.path))

  // Process renames
  for (const { oldNode, newNode, confidence } of renames) {
    const nestedChanges = opts.includeNestedChanges
      ? detectNestedChanges(oldNode, newNode, opts, 0, [], context)
      : []

    const descriptor = createSimpleDescriptor('export', 'renamed')
    if (nestedChanges.length > 0) {
      descriptor.tags.add('has-nested-changes')
    }

    changes.push({
      descriptor,
      path: oldNode.path,
      nodeKind: oldNode.kind,
      oldLocation: oldNode.location,
      newLocation: newNode.location,
      oldNode,
      newNode,
      nestedChanges,
      context: {
        isNested: false,
        depth: 0,
        ancestors: [],
        renameConfidence: confidence,
      },
      explanation: `'${oldNode.name}' renamed to '${newNode.name}'`,
    })
  }

  // Process removals (excluding renames)
  for (const oldNode of removed) {
    if (renamedOldPaths.has(oldNode.path)) continue

    changes.push({
      descriptor: createSimpleDescriptor('export', 'removed'),
      path: oldNode.path,
      nodeKind: oldNode.kind,
      oldLocation: oldNode.location,
      oldNode,
      nestedChanges: [],
      context: {
        isNested: false,
        depth: 0,
        ancestors: [],
      },
      explanation: `Export '${oldNode.name}' removed`,
    })
  }

  // Process additions (excluding renames)
  for (const newNode of added) {
    if (renamedNewPaths.has(newNode.path)) continue

    changes.push({
      descriptor: createSimpleDescriptor('export', 'added'),
      path: newNode.path,
      nodeKind: newNode.kind,
      newLocation: newNode.location,
      newNode,
      nestedChanges: [],
      context: {
        isNested: false,
        depth: 0,
        ancestors: [],
      },
      explanation: `Export '${newNode.name}' added`,
    })
  }

  // Process modifications
  for (const { old: oldNode, new: newNode } of matched) {
    if (compatibleNonEnumRenamePaths.has(oldNode.path)) continue
    const oldIdentity = declarationIdentity(oldNode)
    const newIdentity = declarationIdentity(newNode)
    const stableIdentity =
      !oldIdentity || !newIdentity || oldIdentity.path === newIdentity.path
    if (
      stableIdentity &&
      (opts.includeNestedChanges || oldNode.kind === 'type-alias') &&
      sameDeclarationSpelling(oldNode, newNode)
    ) {
      continue
    }
    const [primary, ...otherDetails] = describeChanges(
      oldNode,
      newNode,
      context,
    )
    const { descriptor, explanation } =
      primary ?? describeUnchanged(oldNode.kind)
    const nestedChanges = opts.includeNestedChanges
      ? detectNestedChanges(oldNode, newNode, opts, 0, [], context)
      : []

    // Only report if there's an actual change
    if (primary || nestedChanges.length > 0) {
      if (nestedChanges.length > 0) {
        descriptor.tags.add('has-nested-changes')
      }

      changes.push(
        withChangeDetails(
          {
            descriptor,
            path: oldNode.path,
            nodeKind: oldNode.kind,
            oldLocation: oldNode.location,
            newLocation: newNode.location,
            oldNode,
            newNode,
            nestedChanges,
            context: {
              isNested: false,
              depth: 0,
              ancestors: [],
              oldType: oldNode.typeInfo.signature,
              newType: newNode.typeInfo.signature,
            },
            explanation,
          },
          otherDetails,
        ),
      )
    }
  }

  const uniqueChanges = preferPublicPaths(changes)
  limitNestingDepth(uniqueChanges, opts.maxNestingDepth)
  return uniqueChanges
}

/**
 * Flattens nested changes into a single array.
 * Useful for reporting or counting total changes.
 * Clears nestedChanges on entries in the flat array.
 * Adds 'is-nested-change' tag to nested changes.
 *
 * Note: This function does NOT mutate the input changes.
 * Each nested change gets a new descriptor with the tag added.
 *
 * @alpha
 */
export function flattenChanges(changes: ApiChange[]): ApiChange[] {
  const result: ApiChange[] = []

  function flatten(change: ApiChange, isNested = false): void {
    const descendants = [...change.nestedChanges, ...changesBelowLimit(change)]
    if (isNested || descendants.length > 0) {
      const entry: ApiChange = {
        ...change,
        nestedChanges: [],
        descriptor: isNested
          ? {
              ...change.descriptor,
              tags: new Set([...change.descriptor.tags, 'is-nested-change']),
            }
          : change.descriptor,
      }
      setChangesBelowLimit(entry, [])
      result.push(entry)
    } else {
      result.push(change)
    }
    for (const nested of descendants) {
      flatten(nested, true)
    }
  }

  for (const change of changes) {
    flatten(change)
  }

  return result
}

/**
 * Creates a string key from a ChangeDescriptor for grouping.
 * Format: "target:action" or "target:action:aspect" if aspect is present.
 *
 * @internal This is an internal utility function used by groupChangesByDescriptor.
 */
function descriptorKey(descriptor: ChangeDescriptor): string {
  if (descriptor.aspect) {
    return `${descriptor.target}:${descriptor.action}:${descriptor.aspect}`
  }
  return `${descriptor.target}:${descriptor.action}`
}

/**
 * Groups changes by their descriptor key.
 *
 * @alpha
 */
export function groupChangesByDescriptor(
  changes: ApiChange[],
): Map<string, ApiChange[]> {
  const groups = new Map<string, ApiChange[]>()

  for (const change of changes) {
    const key = descriptorKey(change.descriptor)
    const existing = groups.get(key) ?? []
    existing.push(change)
    groups.set(key, existing)
  }

  return groups
}
