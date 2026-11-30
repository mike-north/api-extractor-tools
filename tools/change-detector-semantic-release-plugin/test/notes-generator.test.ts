/**
 * Tests for the release notes generator.
 */

import { describe, it, expect } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compareDeclarations } from '@api-extractor-tools/change-detector'
import * as ts from '../../change-detector-core/node_modules/typescript/lib/typescript.js'
import {
  analyzeChanges,
  createASTComparisonReport,
} from '../../change-detector-core/dist/esm/index.js'
import type {
  ASTComparisonReport,
  ClassifiedChange,
  AnalyzableNode,
  ChangeDescriptor,
} from '@api-extractor-tools/change-detector'
import {
  formatAPIChangesAsMarkdown,
  generateDetailedDescription,
  type AnalysisResult,
} from '@'

// Helper to create mock nodes for tests
function createMockNode(name: string, signature: string): AnalyzableNode {
  return {
    path: name,
    name,
    kind: 'function',
    typeInfo: { signature, raw: signature },
    modifiers: new Set(),
    children: new Map(),
    location: {
      start: { line: 1, column: 0, offset: 0 },
      end: { line: 1, column: 0, offset: 0 },
    },
  }
}

// Helper to create a classified change
function createChange(
  path: string,
  releaseType: 'major' | 'minor' | 'patch',
  action: 'added' | 'removed' | 'modified',
  explanation: string,
  oldSig?: string,
  newSig?: string,
): ClassifiedChange {
  const descriptor: ChangeDescriptor = {
    target: 'export',
    action,
    tags: new Set(),
  } as ChangeDescriptor
  return {
    path,
    nodeKind: 'function',
    releaseType,
    descriptor,
    explanation,
    oldNode: oldSig ? createMockNode(path, oldSig) : undefined,
    newNode: newSig ? createMockNode(path, newSig) : undefined,
    nestedChanges: [],
    context: { isNested: false, depth: 0, ancestors: [] },
  }
}

// Helper to create an empty report
function createEmptyReport(): ASTComparisonReport {
  return {
    releaseType: 'none',
    changes: [],
    byReleaseType: {
      forbidden: [],
      major: [],
      minor: [],
      patch: [],
      none: [],
    },
    stats: {
      forbidden: 0,
      major: 0,
      minor: 0,
      patch: 0,
      none: 0,
      total: 0,
    },
  }
}

describe('formatAPIChangesAsMarkdown', () => {
  it('preserves ordinary explanation punctuation from the original formatter', () => {
    const report = createEmptyReport()
    report.byReleaseType.major.push(
      createChange(
        'greetWithPrefix',
        'major',
        'removed',
        `Export 'greetWithPrefix' added. "Stable", version 2 (CJS): well-formed`,
      ),
    )

    expect(formatAPIChangesAsMarkdown(report)).toContain(
      `- **function** \`greetWithPrefix\`: Export 'greetWithPrefix' added. "Stable", version 2 (CJS): well-formed`,
    )
  })

  it('formats many separate backticks within a bounded heap and output size', () => {
    const result = spawnSync(
      process.execPath,
      [
        '--max-old-space-size=128',
        fileURLToPath(
          new URL('./fixtures/markdown-memory-stress.mjs', import.meta.url),
        ),
      ],
      { encoding: 'utf8', timeout: 120_000 },
    )

    expect(result.status, result.stderr).toBe(0)
    const { length } = JSON.parse(result.stdout) as { length: number }
    // origin/main emits 6,400,175 characters for this input.
    expect(length).toBeLessThanOrEqual(6_401_199)
  })

  it.each([
    // Measured from origin/main with the same fixture and heap limit.
    ['HTML entities', 'entities', 11_000_175],
    ['line breaks', 'lines', 1_000_175],
  ] as const)(
    'formats an alias containing many %s within a bounded heap and output size',
    (_, scenario, mainLength) => {
      const result = spawnSync(
        process.execPath,
        [
          '--max-old-space-size=128',
          fileURLToPath(
            new URL('./fixtures/markdown-memory-stress.mjs', import.meta.url),
          ),
          scenario,
        ],
        { encoding: 'utf8', timeout: 120_000 },
      )

      expect(result.status, result.stderr).toBe(0)
      const { length } = JSON.parse(result.stdout) as { length: number }
      expect(length).toBeLessThanOrEqual(mainLength + 1024)
    },
  )

  it.each([
    ['API["a`x&"].run', '``API["a`x&"].run``'],
    ['API["a`x&amp;"].run', '``API["a`x&amp;"].run``'],
    ['API["a`x&amp;amp;"].run', '``API["a`x&amp;amp;"].run``'],
    ['C.`a\nb`', '``"C.`a\\nb`"``'],
    ['C.`a\\nb`', '`` C.`a\\nb` ``'],
    ['API["a``x&\\nb"]', '`API["a``x&\\nb"]`'],
    ['API["a``x&\\\\nb"]', '`API["a``x&\\\\nb"]`'],
    ['C.`a b`', '`` C.`a b` ``'],
  ])('renders the full path %j in a single code span', (path, span) => {
    const report = createEmptyReport()
    report.byReleaseType.major.push(
      createChange(path, 'major', 'removed', 'Removed'),
    )

    expect(formatAPIChangesAsMarkdown(report)).toContain(
      `**function** ${span}: Removed`,
    )
  })

  it.each([
    ['a long backtick run', '`'.repeat(200_000), 1],
    ['a backtick run above the Markdown delimiter limit', '`'.repeat(81), 1],
    ['many separate backtick runs', '`x'.repeat(200_000), 2],
  ] as const)('formats a public path with %s', (_, name, delimiterLength) => {
    const path = `["${name}"]`
    const report = createEmptyReport()
    report.byReleaseType.major.push(
      createChange(path, 'major', 'removed', 'Removed'),
    )
    const delimiter = '`'.repeat(delimiterLength)

    const markdown = formatAPIChangesAsMarkdown(report)
    expect(
      markdown.includes(
        `**function** ${delimiter}${path}${delimiter}: Removed`,
      ),
    ).toBe(true)
  })

  it('preserves spaces, tabs, and entities when every delimiter occurs in a path', () => {
    const runs = Array.from({ length: 80 }, (_, i) => '`'.repeat(i + 1)).join(
      'x',
    )
    const report = createEmptyReport()
    const prefixes = ['a b', 'a  b', 'a\tb']
    for (const prefix of prefixes) {
      report.byReleaseType.major.push(
        createChange(`${prefix}${runs}&amp;`, 'major', 'removed', 'Removed'),
      )
    }

    const markdown = formatAPIChangesAsMarkdown(report)
    for (const prefix of prefixes) {
      expect(markdown).toContain(
        '**function** `' + prefix + '`\\``' + runs.slice(1) + '&amp;`: Removed',
      )
    }
  })

  it('keeps a long alias compact in both the path and explanation', () => {
    const ticks = '`'.repeat(3_200_000)
    const name = `a${ticks}x&`
    const report = createEmptyReport()
    report.byReleaseType.major.push(
      createChange(
        `API["${name}"].run`,
        'major',
        'removed',
        `Member 'run' removed from class '${name}'`,
      ),
    )

    const markdown = formatAPIChangesAsMarkdown(report)
    expect(markdown.length).toBeLessThan(2 * ticks.length + 1024)
    expect(markdown.includes('`API["' + name + '"].run`: Member')).toBe(true)
    const explanation = markdown.split('`: Member')[1]
    expect(explanation?.includes(ticks)).toBe(true)
  })

  it('keeps multiline explanations inside their own change rows', () => {
    const report = createEmptyReport()
    report.byReleaseType.major.push(
      createChange(
        'C.`a\n~~~\nb`',
        'major',
        'removed',
        'Removed `a\r\n~~~\rb\n```\n### More`',
      ),
      createChange(
        'C.`a ~~~ b`',
        'major',
        'removed',
        'Removed matching member',
      ),
    )

    const markdown = formatAPIChangesAsMarkdown(report)
    expect(markdown).not.toMatch(/^\s*(?:~{3,}|`{3,}|### More)/m)
    expect(markdown).toMatch(/\*\*function\*\* .*Removed .*More/)
    expect(markdown).toContain(
      '**function** `` C.`a ~~~ b` ``: Removed matching member',
    )
    expect(markdown).toContain('### Summary')
  })

  it('keeps a generated multiline explanation inside its change row', () => {
    const name = 'a\n~~~ fence'
    const source = (member: string) =>
      `declare class C { ${member} } export { C as ${JSON.stringify(name)} };`
    const analysis = analyzeChanges(source('run(): void;'), source(''), ts)
    const report = createASTComparisonReport(analysis.results)

    const markdown = formatAPIChangesAsMarkdown(report)
    expect(markdown).not.toContain('\n~~~ fence')
    expect(markdown).toContain('¶\\~\\~\\~ fence')
    expect(markdown).toContain('### Summary')
  })

  it('keeps generated explanations distinct across the punctuation threshold', () => {
    const punctuation = '!'.repeat(1_025)
    const names = [`a${punctuation}  \nx`, `a${punctuation}   x`]
    const source = (member: string) =>
      `declare class C { ${member} } export { ${names
        .map((name) => `C as ${JSON.stringify(name)}`)
        .join(', ')} };`
    const analysis = analyzeChanges(source('run(): void;'), source(''), ts)
    const report = createASTComparisonReport(analysis.results)

    const explanations = formatAPIChangesAsMarkdown(report)
      .split('\n')
      .filter((line) => line.startsWith('- **method**'))
      .map((line) => line.slice(line.indexOf(': ') + 2))
    expect(explanations).toHaveLength(2)
    expect(explanations[0]).toContain('¶')
    expect(new Set(explanations).size).toBe(2)
  })

  it('shows the separate public paths of added exports with the same signature', () => {
    const report = createEmptyReport()
    for (const alias of ['a`x&', 'a`x&amp;']) {
      report.byReleaseType.minor.push(
        createChange(
          `["${alias}"]`,
          'minor',
          'added',
          'Added',
          undefined,
          'function run(): void',
        ),
      )
    }

    const notes = formatAPIChangesAsMarkdown(report)

    expect(notes).toContain('**function** ``["a`x&"]``: `function run(): void`')
    expect(notes).toContain(
      '**function** ``["a`x&amp;"]``: `function run(): void`',
    )
  })

  it('counts a member removal once under its public namespace alias', () => {
    const source = (member: string) => `
      declare namespace Real { class Shape { ${member} } }
      export declare namespace API { export import Public = Real; }
    `
    const dir = mkdtempSync(join(tmpdir(), 'api-change-notes-'))
    try {
      const oldFile = join(dir, 'old.d.ts')
      const newFile = join(dir, 'new.d.ts')
      writeFileSync(oldFile, source('run(): void'))
      writeFileSync(newFile, source(''))
      const { report } = compareDeclarations({ oldFile, newFile })
      const notes = formatAPIChangesAsMarkdown(report)

      expect(notes).toContain('**Breaking**: 1')
      expect(notes).toContain('API.Public.Shape.run')
      expect(notes).not.toContain('Real.Shape.run')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('counts additions, breaking changes, and modifications by their listed sections', () => {
    const report = createEmptyReport()
    const modified = createChange(
      'API.value',
      'minor',
      'modified',
      'Property type widened',
    )
    modified.context.isNested = true
    const added = createChange('newExport', 'patch', 'added', 'Export added')
    const addedMember = createChange(
      'API.extra',
      'patch',
      'added',
      'Member added',
    )
    addedMember.context.isNested = true
    const breaking = createChange(
      'oldExport',
      'major',
      'removed',
      'Export removed',
    )
    report.byReleaseType.minor.push(modified)
    report.byReleaseType.patch.push(added, addedMember)
    report.byReleaseType.major.push(breaking)
    report.stats = { ...report.stats, minor: 1, patch: 2, major: 1, total: 4 }

    const markdown = formatAPIChangesAsMarkdown(report)

    expect(markdown).toMatch(/### Breaking Changes[\s\S]*oldExport/)
    expect(markdown).toMatch(/### Added Exports[\s\S]*newExport/)
    expect(markdown).toMatch(/### Added Members[\s\S]*API\.extra/)
    expect(markdown).toMatch(/### Modified Members[\s\S]*API\.value/)
    expect(markdown).toContain('**Added**: 2')
    expect(markdown).toContain('**Breaking**: 1')
    expect(markdown).toContain('**Other Changes**: 1')
  })

  it('formats breaking changes', () => {
    const report: ASTComparisonReport = {
      releaseType: 'major',
      changes: [],
      byReleaseType: {
        forbidden: [],
        major: [
          createChange(
            'oldFunction',
            'major',
            'removed',
            'Function oldFunction was removed',
            'function oldFunction(): void',
            undefined,
          ),
        ],
        minor: [],
        patch: [],
        none: [],
      },
      stats: {
        forbidden: 0,
        major: 1,
        minor: 0,
        patch: 0,
        none: 0,
        total: 1,
      },
    }

    const markdown = formatAPIChangesAsMarkdown(report)

    expect(markdown).toContain('## API Changes')
    expect(markdown).toContain('### Breaking Changes')
    expect(markdown).toContain('oldFunction')
    expect(markdown).toContain('**Breaking**: 1')
  })

  it('formats added exports', () => {
    const report: ASTComparisonReport = {
      releaseType: 'minor',
      changes: [],
      byReleaseType: {
        forbidden: [],
        major: [],
        minor: [
          createChange(
            'newFunction',
            'minor',
            'added',
            'Function newFunction was added',
            undefined,
            'function newFunction(): void',
          ),
        ],
        patch: [],
        none: [],
      },
      stats: {
        forbidden: 0,
        major: 0,
        minor: 1,
        patch: 0,
        none: 0,
        total: 1,
      },
    }

    const markdown = formatAPIChangesAsMarkdown(report)

    expect(markdown).toContain('### Added Exports')
    expect(markdown).toContain('**function**')
    expect(markdown).toContain('newFunction')
    expect(markdown).toContain('**Added**: 1')
  })

  it('formats modified exports', () => {
    const report: ASTComparisonReport = {
      releaseType: 'minor',
      changes: [],
      byReleaseType: {
        forbidden: [],
        major: [],
        minor: [
          createChange(
            'existingFunction',
            'minor',
            'modified',
            'Added optional parameter to existingFunction',
            'function existingFunction(): void',
            'function existingFunction(options?: Options): void',
          ),
        ],
        patch: [],
        none: [],
      },
      stats: {
        forbidden: 0,
        major: 0,
        minor: 1,
        patch: 0,
        none: 0,
        total: 1,
      },
    }

    const markdown = formatAPIChangesAsMarkdown(report)

    expect(markdown).toContain('### Modified Exports')
    expect(markdown).toContain('existingFunction')
    expect(markdown).toContain('Before:')
    expect(markdown).toContain('After:')
  })

  it('returns empty string when no changes', () => {
    const report = createEmptyReport()

    const markdown = formatAPIChangesAsMarkdown(report)

    expect(markdown).toBe('')
  })
})

describe('generateDetailedDescription', () => {
  it('formats new package', () => {
    const analysis: AnalysisResult = {
      report: null,
      recommendedBump: 'minor',
      isNewPackage: true,
    }

    const description = generateDetailedDescription(analysis)

    expect(description).toBe('Initial release of package')
  })

  it('formats breaking changes', () => {
    const analysis: AnalysisResult = {
      report: {
        releaseType: 'major',
        changes: [],
        byReleaseType: {
          forbidden: [],
          major: [
            createChange('foo', 'major', 'removed', 'Function foo was removed'),
            createChange(
              'bar',
              'major',
              'modified',
              'Required parameter added to bar',
            ),
          ],
          minor: [
            createChange('baz', 'minor', 'added', 'Function baz was added'),
          ],
          patch: [],
          none: [],
        },
        stats: {
          forbidden: 0,
          major: 2,
          minor: 1,
          patch: 0,
          none: 0,
          total: 3,
        },
      },
      recommendedBump: 'major',
      isNewPackage: false,
    }

    const description = generateDetailedDescription(analysis)

    expect(description).toContain('**Breaking Changes:**')
    expect(description).toContain('Function foo was removed')
    expect(description).toContain('Required parameter added to bar')
    expect(description).toContain('**New Features/Additions:**')
    expect(description).toContain('Function baz was added')
  })

  it('truncates long change lists', () => {
    const analysis: AnalysisResult = {
      report: {
        releaseType: 'major',
        changes: [],
        byReleaseType: {
          forbidden: [],
          major: Array.from({ length: 10 }, (_, i) =>
            createChange(
              `func${i}`,
              'major',
              'removed',
              `Function func${i} was removed`,
            ),
          ),
          minor: [],
          patch: [],
          none: [],
        },
        stats: {
          forbidden: 0,
          major: 10,
          minor: 0,
          patch: 0,
          none: 0,
          total: 10,
        },
      },
      recommendedBump: 'major',
      isNewPackage: false,
    }

    const description = generateDetailedDescription(analysis)

    expect(description).toContain('...and 5 more')
  })

  it('returns empty string when no report', () => {
    const analysis: AnalysisResult = {
      report: null,
      recommendedBump: 'none',
      isNewPackage: false,
    }

    const description = generateDetailedDescription(analysis)

    expect(description).toBe('')
  })
})
