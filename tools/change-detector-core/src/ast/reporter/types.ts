/**
 * Types and helper functions for AST reporters.
 *
 * This module contains shared types, interfaces, and utility functions
 * used by all reporter implementations.
 */

import type { ReleaseType } from '../../types.js'
import {
  determineOverallRelease,
  walkClassifiedChanges,
} from '../rule-builder.js'
import type { ApiChange, SourceRange, ClassifiedChange } from '../types.js'

// =============================================================================
// Types
// =============================================================================

/**
 * Options for AST-aware reporters.
 *
 * @alpha
 */
export interface ASTReporterOptions {
  /** Whether to include source locations */
  includeLocations?: boolean

  /** Whether to show nested changes inline or flat */
  flattenNested?: boolean

  /** Maximum depth of nested changes to show */
  maxDepth?: number

  /** Whether to include unchanged items (releaseType: 'none') */
  includeUnchanged?: boolean

  /** File path prefix for source locations (e.g., 'src/api.d.ts') */
  oldFilePath?: string
  newFilePath?: string

  /** Whether to use colors (for terminal output) */
  useColors?: boolean

  /** Whether to show diff-style before/after */
  showDiff?: boolean
}

/**
 * A report grouping changes by release type.
 *
 * @alpha
 */
export interface ASTComparisonReport {
  /** The overall release type */
  releaseType: ReleaseType

  /** Root changes with their nested changes */
  changes: ClassifiedChange[]

  /** All classified changes, including descendants, grouped by release type */
  byReleaseType: Record<ReleaseType, ClassifiedChange[]>

  /** Summary statistics */
  stats: {
    total: number
    forbidden: number
    major: number
    minor: number
    patch: number
    none: number
  }
}

// =============================================================================
// Report Generation
// =============================================================================

/**
 * Creates a comparison report from classified changes.
 *
 * @alpha
 */
export function createASTComparisonReport(
  changes: ClassifiedChange[],
): ASTComparisonReport {
  const allChanges = [...walkClassifiedChanges(changes)]
  const byReleaseType = groupChangesByReleaseType(allChanges)

  return {
    releaseType: determineOverallRelease(changes),
    changes,
    byReleaseType,
    stats: {
      total: allChanges.length,
      forbidden: byReleaseType.forbidden.length,
      major: byReleaseType.major.length,
      minor: byReleaseType.minor.length,
      patch: byReleaseType.patch.length,
      none: byReleaseType.none.length,
    },
  }
}

function groupChangesByReleaseType<T extends ClassifiedChange>(
  changes: readonly T[],
): Record<ReleaseType, T[]> {
  const groups: Record<ReleaseType, T[]> = {
    forbidden: [],
    major: [],
    minor: [],
    patch: [],
    none: [],
  }
  for (const change of changes) {
    groups[change.releaseType].push(change)
  }
  return groups
}

export interface DisplayChange extends ClassifiedChange {
  nestedChanges: DisplayChange[]
}

function changeKey(change: ApiChange): string {
  const { target, action, aspect } = change.descriptor
  return JSON.stringify([
    change.path,
    change.nodeKind,
    target,
    action,
    aspect,
    change.oldLocation?.start.offset,
    change.newLocation?.start.offset,
  ])
}

function getReportRoots(report: ASTComparisonReport): ClassifiedChange[] {
  if (report.changes.length > 0) return report.changes

  const grouped = Object.values(report.byReleaseType).flat()
  const descendantKeys = new Set<string>()

  function collectDescendants(change: ApiChange): void {
    for (const child of change.nestedChanges) {
      const key = changeKey(child)
      if (descendantKeys.has(key)) continue
      descendantKeys.add(key)
      collectDescendants(child)
    }
  }
  for (const change of grouped) collectDescendants(change)
  return grouped.filter((change) => !descendantKeys.has(changeKey(change)))
}

/** Selects and groups the changes to render in every output format. */
export function groupChangesForDisplay(
  report: ASTComparisonReport,
  options: ASTReporterOptions,
  groupTreesByHighestSeverity = false,
): Record<ReleaseType, DisplayChange[]> {
  const roots = getReportRoots(report)
  const changes = options.flattenNested ? walkClassifiedChanges(roots) : roots
  const groups = groupChangesByReleaseType<DisplayChange>([])
  const displayed = new Set<string>()
  const maxDepth = options.maxDepth ?? Infinity

  function selectChange(change: ApiChange): DisplayChange | undefined {
    if (change.context.depth > maxDepth) return undefined
    const key = changeKey(change)
    if (displayed.has(key)) return undefined

    const releaseType =
      (change as Partial<ClassifiedChange>).releaseType ?? 'none'
    const classified = { ...change, releaseType }
    if (
      options.includeUnchanged === false &&
      (options.flattenNested
        ? releaseType
        : determineOverallRelease([classified])) === 'none'
    ) {
      return undefined
    }

    displayed.add(key)
    const nestedChanges: DisplayChange[] = []
    if (!options.flattenNested) {
      for (const child of change.nestedChanges) {
        const selected = selectChange(child)
        if (selected) nestedChanges.push(selected)
      }
    }
    return { ...classified, nestedChanges }
  }

  for (const change of changes) {
    const selected = selectChange(change)
    if (!selected) continue
    const releaseType =
      groupTreesByHighestSeverity && !options.flattenNested
        ? determineOverallRelease([change])
        : selected.releaseType
    groups[releaseType].push(selected)
  }
  return groups
}

// =============================================================================
// Formatting Helpers
// =============================================================================

/**
 * Formats release type as a label.
 */
export function formatReleaseType(releaseType: ReleaseType): string {
  return releaseType.toUpperCase()
}

/**
 * Formats a source location as a string.
 *
 * @alpha
 */
export function formatSourceLocation(
  location: SourceRange | undefined,
  filePath?: string,
): string {
  if (!location) return ''

  const file = filePath ? `${filePath}:` : ''
  const { line, column } = location.start

  return `${file}${line}:${column}`
}

/**
 * Formats a source location range for display.
 */
export function formatLocationRange(
  location: SourceRange | undefined,
  filePath?: string,
): string {
  if (!location) return ''

  const file = filePath ? `${filePath}:` : ''
  const start = location.start
  const end = location.end

  if (start.line === end.line) {
    return `${file}${start.line}:${start.column}-${end.column}`
  }
  return `${file}${start.line}:${start.column}-${end.line}:${end.column}`
}

/**
 * Gets a color code for terminal output based on release type.
 */
export function getColorCode(releaseType: ReleaseType): string {
  switch (releaseType) {
    case 'forbidden':
      return '\x1b[35m' // magenta
    case 'major':
      return '\x1b[31m' // red
    case 'minor':
      return '\x1b[33m' // yellow
    case 'patch':
      return '\x1b[36m' // cyan
    case 'none':
      return '\x1b[90m' // gray
  }
}

/** ANSI reset code */
export const RESET = '\x1b[0m'
