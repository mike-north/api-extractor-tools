/**
 * Core differ functionality - main entry points.
 */

import type * as ts from 'typescript'
import type {
  ModuleAnalysisWithTypes,
  ApiChange,
  ChangeDescriptor,
  DiffOptions,
} from '../types.js'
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
    if (
      !node.parent &&
      (node.kind === 'namespace' ||
        (node.kind === 'interface' && referenced.has(name))) &&
      !exported.has(node.astNode)
    ) {
      let key = name
      while (roots.has(key)) key = `\0${key}`
      roots.set(key, node)
    }
  }
  return roots
}

/** Finds local declarations exposed through the types of public exports. */
function referencedTopLevelDeclarations(analysis: ModuleAnalysisWithTypes) {
  const names = new Set<string>()
  if (!analysis.symbols || !analysis.checker) return names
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
      const symbol = analysis.checker.getSymbolAtLocation(node)
      for (const referenced of symbol?.getDeclarations() ?? []) {
        if (sourceFiles.has(referenced.getSourceFile())) queue.push(referenced)
      }
      for (const child of node.getChildren(sourceFile)) visit(child)
    }
    visit(declaration)

    let topLevel: ts.Node = declaration
    while (topLevel.parent && topLevel.parent !== sourceFile) {
      topLevel = topLevel.parent
    }
    const name = (topLevel as ts.NamedDeclaration).name
    if (name && 'text' in name && typeof name.text === 'string') {
      names.add(name.text)
    }
  }

  return names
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

  // Create diff context with each module's TypeChecker for semantic analysis
  const context = {
    oldChecker: oldAnalysis.checker,
    newChecker: newAnalysis.checker,
    options: opts,
    oldSymbols: oldAnalysis.symbols,
    newSymbols: newAnalysis.symbols,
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
    if (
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
