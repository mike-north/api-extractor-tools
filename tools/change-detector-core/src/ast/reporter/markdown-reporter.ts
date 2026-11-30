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
  const runs = scanBacktickRuns(value)
  if (runs.firstStart === value.length)
    return escapeMarkdownPunctuation(escapeMarkdownLineEndings(value))

  return (
    escapeMarkdownPunctuation(
      escapeMarkdownLineEndings(value.slice(0, runs.firstStart)),
    ) +
    formatScannedCodeSpan(value, runs, runs.firstStart, runs.lastEnd, true) +
    escapeMarkdownPunctuation(
      escapeMarkdownLineEndings(value.slice(runs.lastEnd)),
      false,
    )
  )
}

function escapeMarkdownLineEndings(value: string): string {
  if (!/[¬§¶\r\n]/.test(value)) return value

  const chunks: string[] = []
  const chunkSize = 4 * 1024
  const characters = new Uint16Array(chunkSize * 2)
  const bytes = new Uint8Array(chunkSize * 4)
  const decoder = new TextDecoder('utf-16le')
  for (let offset = 0; offset < value.length; offset += chunkSize) {
    const end = Math.min(offset + chunkSize, value.length)
    let outputLength = 0
    let containsSurrogate = false
    const push = (character: number) => {
      characters[outputLength] = character
      bytes[outputLength * 2] = character
      bytes[outputLength * 2 + 1] = character >>> 8
      outputLength++
      if (character >= 0xd800 && character <= 0xdfff) containsSurrogate = true
    }
    for (let index = offset; index < end; index++) {
      const character = value.charCodeAt(index)
      if (character === 13) push(167)
      else if (character === 10) push(182)
      else {
        if (character === 172 || character === 167 || character === 182)
          push(172)
        push(character)
      }
    }
    chunks.push(
      containsSurrogate
        ? String.fromCharCode(...characters.subarray(0, outputLength))
        : decoder.decode(bytes.subarray(0, outputLength * 2)),
    )
  }
  return chunks.join('')
}

function formatInlineCode(value: string): string {
  // Quote multiline values so the escaped line endings cannot be mistaken
  // for literal backslashes in an ordinary label. Reserve the opening quote.
  const label =
    /[\r\n]/.test(value) || value.startsWith('"')
      ? JSON.stringify(value)
      : value

  return formatScannedCodeSpan(label, scanBacktickRuns(label), 0, label.length)
}

interface BacktickRuns {
  positions: Uint32Array
  lengths: Uint8Array
  count: number
  ticksByRunLength: Uint32Array
  firstStart: number
  lastEnd: number
}

function scanBacktickRuns(value: string): BacktickRuns {
  const maxDelimiterLength = 80
  const firstStart = value.indexOf('`')
  const ticksByRunLength = new Uint32Array(maxDelimiterLength + 1)
  if (firstStart === -1) {
    return {
      positions: new Uint32Array(),
      lengths: new Uint8Array(),
      count: 0,
      ticksByRunLength,
      firstStart: value.length,
      lastEnd: value.length,
    }
  }

  const capacity = Math.ceil((value.length - firstStart) / 2)
  const positions = new Uint32Array(capacity)
  const lengths = new Uint8Array(capacity)
  let count = 0
  let lastEnd = firstStart
  let index = firstStart
  while (index < value.length) {
    const start = index
    while (index < value.length && value.charCodeAt(index) === 96) index++
    const length = index - start
    lastEnd = index
    if (length <= maxDelimiterLength) {
      positions[count] = start
      lengths[count] = length
      count++
      ticksByRunLength[length]! += length
    }
    index = value.indexOf('`', index)
    if (index === -1) break
  }

  return {
    positions,
    lengths,
    count,
    ticksByRunLength,
    firstStart,
    lastEnd,
  }
}

function formatScannedCodeSpan(
  value: string,
  runs: BacktickRuns,
  rangeStart: number,
  rangeEnd: number,
  escapeLineEndings: boolean = false,
): string {
  // cmark-gfm accepts at most 80 backticks in a code span delimiter.
  const maxDelimiterLength = 80

  // Prefer an unused delimiter. If all lengths occur, split around the runs
  // that require the fewest escapes and keep the rest inside code spans.
  let delimiterLength = 1
  let escapedTicks = runs.ticksByRunLength[1]!
  for (
    let length = 2;
    length <= maxDelimiterLength && escapedTicks > 0;
    length++
  ) {
    const ticks = runs.ticksByRunLength[length]!
    if (ticks < escapedTicks) {
      delimiterLength = length
      escapedTicks = ticks
    }
  }

  const delimiter = '`'.repeat(delimiterLength)
  const wrap = (text: string) =>
    wrapCodeSpan(
      escapeLineEndings ? escapeMarkdownLineEndings(text) : text,
      delimiter,
    )
  if (escapedTicks === 0) return wrap(value.slice(rangeStart, rangeEnd))

  const parts: string[] = []
  let start = rangeStart
  for (let runIndex = 0; runIndex < runs.count; runIndex++) {
    if (runs.lengths[runIndex] !== delimiterLength) continue
    const index = runs.positions[runIndex]!
    if (index < rangeStart || index >= rangeEnd) continue
    if (index > start) parts.push(wrap(value.slice(start, index)))
    parts.push('\\`'.repeat(delimiterLength))
    start = index + delimiterLength
  }
  if (start < rangeEnd) parts.push(wrap(value.slice(start, rangeEnd)))
  return parts.join('')
}

function escapeMarkdownPunctuation(
  value: string,
  escapeLeadingMarker: boolean = true,
): string {
  const punctuation = /[&<[\]\\_*~]/g
  const leadingMarker = escapeLeadingMarker
    ? /^( {0,3})([#>+=-]|\d+[.)])/.exec(value)
    : null
  if (!leadingMarker && !punctuation.test(value)) return value

  punctuation.lastIndex = 0
  let count = 0
  for (const _ of value.matchAll(punctuation)) {
    if (++count > 1024) return wrapCodeSpan(value, '`')
  }
  const escaped = value.replace(punctuation, '\\$&')
  if (!leadingMarker) return escaped

  const marker = leadingMarker[2]!
  const markerIndex =
    leadingMarker[1]!.length + (/^\d/.test(marker) ? marker.length - 1 : 0)
  return `${escaped.slice(0, markerIndex)}\\${escaped.slice(markerIndex)}`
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
