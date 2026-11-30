/**
 * Markdown reporter for AST changes.
 *
 * This module provides functions for formatting AST comparison
 * reports as GitHub-flavored Markdown, suitable for PRs and documentation.
 */

import type { ReleaseType } from '../../types.js'
import type {
  ASTReporterOptions,
  ASTComparisonReport,
  DisplayChange,
} from './types.js'
import { formatReleaseType, groupChangesForDisplay } from './types.js'

function escapeMarkdownText(value: string): string {
  // Keep punctuation and line endings literal without expanding long runs.
  return value.replace(
    /`+|[\r\n\x21-\x2f\x3a-\x40\x5b-\x5f\x7b-\x7e]/g,
    (character) => {
      if (character.length > 1) return wrapCodeSpan(character, '`')
      if (character === '\r') return '&#92;r'
      if (character === '\n') return '&#92;n'
      return `&#${character.charCodeAt(0)};`
    },
  )
}

function formatInlineCode(value: string): string {
  // Quote multiline values so the escaped line endings cannot be mistaken
  // for literal backslashes in an ordinary label. Reserve the opening quote.
  const label =
    /[\r\n]/.test(value) || value.startsWith('"')
      ? JSON.stringify(value)
      : value

  // cmark-gfm accepts at most 80 backticks in a code span delimiter.
  const maxDelimiterLength = 80
  const ticksByRunLength = new Map<number, number>()
  for (const [run] of label.matchAll(/`+/g)) {
    const length = run.length
    if (length <= maxDelimiterLength) {
      ticksByRunLength.set(length, (ticksByRunLength.get(length) ?? 0) + length)
    }
  }

  // Prefer an unused delimiter. If all lengths occur, split around the runs
  // that require the fewest escapes and keep the rest inside code spans.
  let delimiterLength = 1
  let escapedTicks = ticksByRunLength.get(1) ?? 0
  for (
    let length = 2;
    length <= maxDelimiterLength && escapedTicks > 0;
    length++
  ) {
    const ticks = ticksByRunLength.get(length) ?? 0
    if (ticks < escapedTicks) {
      delimiterLength = length
      escapedTicks = ticks
    }
  }

  const delimiter = '`'.repeat(delimiterLength)
  if (escapedTicks === 0) return wrapCodeSpan(label, delimiter)

  const parts: string[] = []
  const escapedDelimiter = '&#96;'.repeat(delimiterLength)
  let start = 0
  for (const { 0: run, index } of label.matchAll(/`+/g)) {
    if (run.length !== delimiterLength) continue
    if (index > start)
      parts.push(wrapCodeSpan(label.slice(start, index), delimiter))
    parts.push(escapedDelimiter)
    start = index + delimiterLength
  }
  if (start < label.length)
    parts.push(wrapCodeSpan(label.slice(start), delimiter))
  return parts.join('')
}

function wrapCodeSpan(label: string, delimiter: string): string {
  const pad =
    label.startsWith('`') ||
    label.endsWith('`') ||
    (label.startsWith(' ') && label.endsWith(' ') && /[^ ]/.test(label))
      ? ' '
      : ''
  return delimiter + pad + label + pad + delimiter
}

/**
 * Gets an emoji for a release type.
 */
function getMarkdownEmoji(releaseType: ReleaseType): string {
  switch (releaseType) {
    case 'forbidden':
      return ':no_entry:'
    case 'major':
      return ':boom:'
    case 'minor':
      return ':sparkles:'
    case 'patch':
      return ':wrench:'
    case 'none':
      return ':white_circle:'
  }
}

/**
 * Formats a single change as markdown.
 */
function formatChangeAsMarkdown(
  change: DisplayChange,
  options: ASTReporterOptions,
  depth: number = 0,
): string {
  const lines: string[] = []
  const indent = '  '.repeat(depth)

  // Header with emoji based on release type
  const releaseType = change.releaseType
  const emoji = getMarkdownEmoji(releaseType)
  const releaseLabel = formatReleaseType(releaseType)

  lines.push(
    `${indent}- ${emoji} **[${releaseLabel}]** ${formatInlineCode(change.path)} (${change.nodeKind})`,
  )

  // Source location as link
  if (options.includeLocations && (change.oldLocation || change.newLocation)) {
    const loc = change.newLocation ?? change.oldLocation
    const filePath = change.newLocation
      ? options.newFilePath
      : options.oldFilePath
    if (loc && filePath) {
      lines.push(`${indent}  - Location: \`${filePath}:${loc.start.line}\``)
    }
  }

  // Explanation
  lines.push(
    `${indent}  - ${escapeMarkdownText(change.explanation.trimStart())}`,
  )

  // Code diff
  if (options.showDiff) {
    const oldSig = change.oldNode?.typeInfo.signature
    const newSig = change.newNode?.typeInfo.signature

    if (oldSig && newSig && oldSig !== newSig) {
      lines.push(`${indent}  - Before: ${formatInlineCode(oldSig)}`)
      lines.push(`${indent}  - After: ${formatInlineCode(newSig)}`)
    } else if (oldSig && !newSig) {
      lines.push(`${indent}  - Removed: ${formatInlineCode(oldSig)}`)
    } else if (newSig && !oldSig) {
      lines.push(`${indent}  - Added: ${formatInlineCode(newSig)}`)
    }
  }

  for (const nested of change.nestedChanges) {
    lines.push(formatChangeAsMarkdown(nested, options, depth + 1))
  }

  return lines.join('\n')
}

/**
 * Formats an AST comparison report as markdown.
 *
 * @alpha
 */
export function formatASTReportAsMarkdown(
  report: ASTComparisonReport,
  options: ASTReporterOptions = {},
): string {
  const lines: string[] = []
  const { groups, counts } = groupChangesForDisplay(report, options)

  // Header
  lines.push('## API Change Report')
  lines.push('')

  const emoji = getMarkdownEmoji(report.releaseType)
  lines.push(
    `**Release Type:** ${emoji} ${formatReleaseType(report.releaseType)}`,
  )
  lines.push('')

  // Forbidden changes
  if (groups.forbidden.length > 0) {
    lines.push(`### :no_entry: Forbidden Changes (${counts.forbidden})`)
    lines.push('')
    lines.push(
      '> **These changes are not allowed and must be addressed before release.**',
    )
    lines.push('')
    for (const change of groups.forbidden) {
      lines.push(formatChangeAsMarkdown(change, options))
    }
    lines.push('')
  }

  // Breaking changes
  if (groups.major.length > 0) {
    lines.push(`### :boom: Breaking Changes (${counts.major})`)
    lines.push('')
    for (const change of groups.major) {
      lines.push(formatChangeAsMarkdown(change, options))
    }
    lines.push('')
  }

  // Minor changes
  if (groups.minor.length > 0) {
    lines.push(`### :sparkles: Minor Changes (${counts.minor})`)
    lines.push('')
    for (const change of groups.minor) {
      lines.push(formatChangeAsMarkdown(change, options))
    }
    lines.push('')
  }

  // Patch changes
  if (groups.patch.length > 0) {
    lines.push(`### :wrench: Patch Changes (${counts.patch})`)
    lines.push('')
    for (const change of groups.patch) {
      lines.push(formatChangeAsMarkdown(change, options))
    }
    lines.push('')
  }

  // No-impact changes
  if (options.includeUnchanged && groups.none.length > 0) {
    lines.push(`### :white_circle: No Impact (${counts.none})`)
    lines.push('')
    for (const change of groups.none) {
      lines.push(formatChangeAsMarkdown(change, options))
    }
    lines.push('')
  }

  // Summary table
  lines.push('### Summary')
  lines.push('')
  lines.push('| Category | Count |')
  lines.push('|----------|-------|')
  lines.push(`| Total Changes | ${report.stats.total} |`)
  if (report.stats.forbidden > 0)
    lines.push(`| Forbidden | ${report.stats.forbidden} |`)
  if (report.stats.major > 0) lines.push(`| Breaking | ${report.stats.major} |`)
  if (report.stats.minor > 0) lines.push(`| Minor | ${report.stats.minor} |`)
  if (report.stats.patch > 0) lines.push(`| Patch | ${report.stats.patch} |`)
  if (options.includeUnchanged && report.stats.none > 0)
    lines.push(`| No Impact | ${report.stats.none} |`)

  return lines.join('\n')
}
