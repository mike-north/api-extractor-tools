import { describe, it, expect } from 'vitest'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import * as ts from 'typescript'
import { z } from 'zod'
import { analyzeChanges } from '../../src/index'
import { parseModuleWithTypes } from '../../src/ast/parser'
import { diffModules, flattenChanges } from '../../src/ast/differ'
import {
  classifyChange,
  classifyChanges,
  determineOverallRelease,
} from '../../src/ast/rule-builder'
import { semverDefaultPolicy } from '../../src/ast/builtin-policies'
import type { ClassifiedChange } from '../../src/ast/types'
import {
  createASTComparisonReport,
  type ASTComparisonReport,
  type ASTReporterOptions,
  formatSourceLocation,
  formatASTReportAsText,
  formatASTReportAsMarkdown,
  formatASTReportAsJSON,
} from '../../src/ast/reporter'

// Zod schema for validating JSON reporter output
const ASTReportJSONSchema = z.object({
  releaseType: z.enum(['major', 'minor', 'patch', 'none', 'forbidden']),
  stats: z.object({
    total: z.number(),
    forbidden: z.number(),
    major: z.number(),
    minor: z.number(),
    patch: z.number(),
    none: z.number(),
  }),
  changes: z.object({
    forbidden: z.array(z.unknown()),
    major: z.array(z.unknown()),
    minor: z.array(z.unknown()),
    patch: z.array(z.unknown()),
    none: z.array(z.unknown()),
  }),
})

function createClassifiedChanges(
  oldSource: string,
  newSource: string,
): ClassifiedChange[] {
  return classifyChanges(
    compareSources(oldSource, newSource),
    semverDefaultPolicy,
  )
}

function compareSources(oldSource: string, newSource: string) {
  const oldAnalysis = parseModuleWithTypes(oldSource, ts)
  const newAnalysis = parseModuleWithTypes(newSource, ts)
  const changes = diffModules(oldAnalysis, newAnalysis, {
    includeNestedChanges: true,
  })

  return changes
}

describe('AST Reporter', () => {
  describe('formatSourceLocation', () => {
    it('formats location without file path', () => {
      const location = {
        start: { line: 10, column: 5 },
        end: { line: 10, column: 20 },
      }
      expect(formatSourceLocation(location)).toBe('10:5')
    })

    it('formats location with file path', () => {
      const location = {
        start: { line: 10, column: 5 },
        end: { line: 10, column: 20 },
      }
      expect(formatSourceLocation(location, 'src/api.d.ts')).toBe(
        'src/api.d.ts:10:5',
      )
    })

    it('returns empty string for undefined location', () => {
      expect(formatSourceLocation(undefined)).toBe('')
    })
  })

  describe('createASTComparisonReport', () => {
    it('counts descendants when a diff root is classified individually', () => {
      const changes = compareSources(
        'export declare namespace API { interface Shape { run(): void } }',
        'export declare namespace API { interface Shape {} }',
      )
      const single = createASTComparisonReport([
        classifyChange(changes[0]!, semverDefaultPolicy),
      ])
      const batch = createASTComparisonReport(
        classifyChanges(changes, semverDefaultPolicy),
      )

      expect(single.releaseType).toBe('major')
      expect(single.stats).toEqual(batch.stats)
      expect(single.byReleaseType.major.map(({ path }) => path)).toEqual([
        'API.Shape.run',
      ])
    })

    it('accounts for every change below the diff nesting limit', () => {
      const source = (members: string) => `export declare namespace API {
        ${Array.from({ length: 10 }, (_, i) => `namespace N${i} {`).join(' ')}
        class Shape { ${members} }
        ${'}'.repeat(10)}
      }`
      const report = createASTComparisonReport(
        createClassifiedChanges(
          source('run(): void; stop(): void'),
          source('start?(): void'),
        ),
      )

      expect(report.stats).toMatchObject({ major: 2, minor: 1 })
      expect(
        report.byReleaseType.major.map(({ path }) => path.split('.').at(-1)),
      ).toEqual(['run', 'stop'])
      expect(
        report.byReleaseType.minor.map(({ path }) => path.split('.').at(-1)),
      ).toEqual(['start'])
      const json = formatASTReportAsJSON(report, { includeUnchanged: false })
      expect(json.changes.major).toMatchObject([
        {
          path: 'API.N0.N1.N2.N3.N4.N5.N6.N7.N8.N9',
          explanation: 'Changes below the nesting limit (2 major, 1 minor)',
        },
      ])
    })

    it('creates report with correct overall release type', () => {
      const classified = createClassifiedChanges(
        `export interface User { id: number; }`,
        ``,
      )

      const report = createASTComparisonReport(classified)
      expect(report.releaseType).toBe('major')
    })

    it('groups changes by release type', () => {
      const classified = createClassifiedChanges(
        `export interface User { id: number; }
export interface Product { sku: string; }`,
        `export interface User { id: string; }
export interface Order { orderId: string; }`,
      )

      const report = createASTComparisonReport(classified)

      // Should have major changes (removal and type change)
      expect(report.byReleaseType.major.length).toBeGreaterThan(0)
      // Should have minor changes (addition)
      expect(report.byReleaseType.minor.length).toBeGreaterThan(0)
    })

    it('computes correct stats', () => {
      const classified = createClassifiedChanges(
        `export interface User { id: number; }`,
        `export interface User { id: number; }
export interface Product { sku: string; }`,
      )

      const report = createASTComparisonReport(classified)
      expect(report.stats.total).toBe(classified.length)
      expect(report.stats.minor).toBeGreaterThan(0)
    })

    it('returns none for empty changes', () => {
      const report = createASTComparisonReport([])
      expect(report.releaseType).toBe('none')
      expect(report.stats.total).toBe(0)
    })

    it('formats reports whose changes are supplied in the release groups', () => {
      const report = createASTComparisonReport(
        createClassifiedChanges('export declare function run(): void', ''),
      )
      report.changes = []

      expect(formatASTReportAsText(report)).toContain('[MAJOR] function: run')
      expect(formatASTReportAsMarkdown(report)).toContain('`run`')
      expect(formatASTReportAsJSON(report).changes.major).toMatchObject([
        { path: 'run', releaseType: 'major' },
      ])
    })

    it('counts each change once when the input was flattened before classification', () => {
      const changes = compareSources(
        'export interface API { run(): void }',
        'export interface API {}',
      )

      const flattened = flattenChanges(changes)
      const seen: string[] = []
      const results = classifyChanges(flattened, {
        defaultReleaseType: 'none',
        name: 'track classifications',
        rules: [
          {
            name: 'match removed method',
            releaseType: 'major',
            matches: ({ path }) => {
              seen.push(path)
              return path === 'API.run'
            },
          },
        ],
      })
      const report = createASTComparisonReport(results)

      expect(seen).toEqual(['API', 'API.run'])
      expect(report.stats).toMatchObject({ total: 2, major: 1, none: 1 })
      expect(changes[0]?.nestedChanges).toHaveLength(1)
    })

    it('aggregates a classified descendant under a raw intermediate change', () => {
      const [root] = compareSources(
        'export namespace API { export interface Nested { run(): void } }',
        'export namespace API { export interface Nested {} }',
      )
      const rawChild = root!.nestedChanges[0]!
      const descendant = classifyChange(
        rawChild.nestedChanges[0]!,
        semverDefaultPolicy,
      )
      const mixedTree = {
        ...classifyChange(root!, semverDefaultPolicy),
        nestedChanges: [
          {
            ...rawChild,
            nestedChanges: [descendant],
          },
        ],
      }

      expect(determineOverallRelease([mixedTree])).toBe('major')
      const report = createASTComparisonReport([mixedTree])
      expect(report.byReleaseType.major).toEqual([descendant])
      expect(report.stats).toMatchObject({ total: 2, major: 1, none: 1 })
    })
  })

  describe('formatASTReportAsText', () => {
    it('groups mixed-severity descendants by their own severity', () => {
      const report = createASTComparisonReport(
        createClassifiedChanges(
          'export declare namespace API { class Shape { run(): void; stop(): void; value: string } }',
          'export declare namespace API { class Shape { start?(): void; value: string | number } }',
        ),
      )
      const options = { includeUnchanged: false }
      for (const format of [formatASTReportAsText, formatASTReportAsMarkdown]) {
        const output = format(report, options)
        const [breaking, minor] = output.split('Minor Changes (1)')
        expect(breaking).toContain('Breaking Changes (3)')
        expect(breaking).toContain('API.Shape.run')
        expect(breaking).toContain('API.Shape.stop')
        expect(breaking).toContain('API.Shape.value')
        expect(breaking).not.toContain('API.Shape.start')
        expect(minor).toContain('API.Shape.start')
      }
      const json = formatASTReportAsJSON(report, options)
      expect(json.changes.major.map(({ path }) => path)).toEqual([
        'API.Shape.run',
        'API.Shape.stop',
        'API.Shape.value',
      ])
      expect(json.changes.minor.map(({ path }) => path)).toEqual([
        'API.Shape.start',
      ])
    })

    it('groups a tree by the severity of its visible rows in each format', () => {
      const report = createASTComparisonReport(
        createClassifiedChanges(
          'export declare namespace API { const stable: string; interface Shape { run(): void } }',
          'export declare namespace API { const stable: string; interface Shape {} const extra: string }',
        ),
      )

      expect(report.releaseType).toBe('major')
      const options = { maxDepth: 1, includeUnchanged: false }
      for (const format of [formatASTReportAsText, formatASTReportAsMarkdown]) {
        const output = format(report, options)
        expect(output).toMatch(/Minor Changes \(1\)[\s\S]*API\.extra/)
        expect(output).not.toContain('Breaking Changes (1)')
        expect(output).not.toContain('API.Shape')
      }
      const json = formatASTReportAsJSON(report, options)
      expect(json.releaseType).toBe('major')
      expect(json.changes.major).toEqual([])
      expect(json.changes.minor).toMatchObject([
        { path: 'API.extra', releaseType: 'minor' },
      ])
    })

    it('shows the change behind a deep release recommendation by default', () => {
      const report = createASTComparisonReport(
        createClassifiedChanges(
          'export declare namespace Outer { namespace A { namespace B { interface API { run(): void } } } }',
          'export declare namespace Outer { namespace A { namespace B { interface API {} } } }',
        ),
      )

      expect(report.releaseType).toBe('major')
      expect(formatASTReportAsText(report)).toContain('Outer.A.B.API.run')
      expect(formatASTReportAsMarkdown(report)).toContain('Outer.A.B.API.run')
      expect(formatASTReportAsText(report, { maxDepth: 3 })).not.toContain(
        'Outer.A.B.API.run',
      )
      expect(formatASTReportAsMarkdown(report, { maxDepth: 3 })).not.toContain(
        'Outer.A.B.API.run',
      )
    })

    it('formats report with breaking changes', () => {
      const classified = createClassifiedChanges(
        `export interface User { id: number; }`,
        ``,
      )

      const report = createASTComparisonReport(classified)
      const text = formatASTReportAsText(report)

      expect(text).toContain('Release Type: MAJOR')
      expect(text).toContain('Breaking Changes')
      expect(text).toContain('User')
    })

    it('formats report with minor changes', () => {
      const classified = createClassifiedChanges(
        `export interface User { id: number; }`,
        `export interface User { id: number; }
export interface Product { sku: string; }`,
      )

      const report = createASTComparisonReport(classified)
      const text = formatASTReportAsText(report)

      expect(text).toContain('Release Type: MINOR')
      expect(text).toContain('Minor Changes')
      expect(text).toContain('Product')
    })

    it('includes source locations when enabled', () => {
      const classified = createClassifiedChanges(
        `export interface User { id: number; }`,
        `export interface User { id: string; }`,
      )

      const report = createASTComparisonReport(classified)
      const text = formatASTReportAsText(report, {
        includeLocations: true,
        oldFilePath: 'old.d.ts',
        newFilePath: 'new.d.ts',
      })

      expect(text).toContain('at')
    })

    it('shows diff when enabled', () => {
      const classified = createClassifiedChanges(
        `export declare function getValue(): string;`,
        `export declare function getValue(): number;`,
      )

      const report = createASTComparisonReport(classified)
      const text = formatASTReportAsText(report, { showDiff: true })

      expect(text).toContain('string')
      expect(text).toContain('number')
    })

    it('includes summary statistics', () => {
      const classified = createClassifiedChanges(
        `export interface User { id: number; }`,
        `export interface User { id: string; }`,
      )

      const report = createASTComparisonReport(classified)
      const text = formatASTReportAsText(report)

      expect(text).toContain('Summary:')
      expect(text).toContain('Total changes:')
    })
  })

  describe.each([
    [
      'JSON',
      (report, options) =>
        JSON.stringify(formatASTReportAsJSON(report, options)),
    ],
    ['text', formatASTReportAsText],
    ['Markdown', formatASTReportAsMarkdown],
  ] satisfies Array<
    [
      string,
      (report: ASTComparisonReport, options: ASTReporterOptions) => string,
    ]
  >)('%s reporter', (_, format) => {
    const createReport = () =>
      createASTComparisonReport(
        createClassifiedChanges(
          'export declare class API { run(): void }',
          'export declare class API { stop?(): void }',
        ),
      )

    it.each([false, true])(
      'keeps distinct public alias paths with flattenNested=%s',
      (flattenNested) => {
        const source = (member: string) => `
          export declare namespace API {
            namespace Real { class Shape { ${member} } }
            import Member = Real.Shape;
            export { Real as Inner, Member as "Inner.Shape" };
          }
        `
        const report = createASTComparisonReport(
          createClassifiedChanges(source('run(): void'), source('')),
        )
        // A report may be supplied by release groups alone.
        report.changes = []

        expect(report.stats.major).toBe(2)
        const output = format(report, { flattenNested }).replaceAll('\\"', '"')
        expect(output.match(/API\.Inner\.Shape\.run/g)).toHaveLength(1)
        expect(output.match(/API\["Inner\.Shape"\]\.run/g)).toHaveLength(1)
      },
    )

    it.each([false, true])(
      'applies maxDepth with flattenNested=%s',
      (flattenNested) => {
        const report = createReport()
        expect(format(report, { flattenNested, maxDepth: 0 })).not.toContain(
          'API.run',
        )
        expect(format(report, { flattenNested, maxDepth: 1 })).toContain(
          'API.run',
        )
      },
    )

    it.each([false, true])(
      'lists group-only descendants once with includeUnchanged=%s',
      (includeUnchanged) => {
        const report = createReport()
        report.changes = []
        const output = format(report, { includeUnchanged })

        expect(output.match(/API\.run/g)).toHaveLength(1)
        expect(output.match(/API\.stop/g)).toHaveLength(1)
        expect(format(report, { includeUnchanged, maxDepth: 0 })).not.toContain(
          'API.run',
        )
      },
    )

    it('omits no-impact changes when includeUnchanged is false', () => {
      const report = createASTComparisonReport(
        createClassifiedChanges(
          'export declare class API { private hidden; run(): void }',
          'export declare class API {}',
        ),
      )
      report.changes = []

      expect(
        format(report, { includeUnchanged: true }).match(/API\.hidden/g),
      ).toHaveLength(1)
      expect(format(report, { includeUnchanged: false })).not.toContain(
        'API.hidden',
      )
      expect(format(report, { includeUnchanged: false })).toContain('API.run')
    })
  })

  describe('formatASTReportAsMarkdown', () => {
    it('preserves ordinary explanation punctuation from the original formatter', () => {
      const changes = createClassifiedChanges(
        'export {};',
        'export declare function greetWithPrefix(): void;',
      )
      changes[0]!.explanation = `Export 'greetWithPrefix' added. "Stable", version 2 (CJS): well-formed`
      const report = createASTComparisonReport(changes)

      expect(formatASTReportAsMarkdown(report)).toContain(
        `  - Export 'greetWithPrefix' added. "Stable", version 2 (CJS): well-formed`,
      )
    })

    it('formats many separate backticks within a bounded heap and output size', () => {
      const result = spawnSync(
        process.execPath,
        [
          '--max-old-space-size=128',
          fileURLToPath(
            new URL('../fixtures/markdown-memory-stress.mjs', import.meta.url),
          ),
        ],
        { encoding: 'utf8', timeout: 120_000 },
      )

      expect(result.status, result.stderr).toBe(0)
      const { length } = JSON.parse(result.stdout) as { length: number }
      // origin/main emits 6,400,268 characters for this input.
      expect(length).toBeLessThanOrEqual(6_401_292)
    })

    it.each([
      // Measured from origin/main with the same fixture and heap limit.
      ['HTML entities', 'entities', 11_000_268],
      ['line breaks', 'lines', 1_000_268],
    ] as const)(
      'formats an alias containing many %s within a bounded heap and output size',
      (_, scenario, mainLength) => {
        const result = spawnSync(
          process.execPath,
          [
            '--max-old-space-size=128',
            fileURLToPath(
              new URL(
                '../fixtures/markdown-memory-stress.mjs',
                import.meta.url,
              ),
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
      ['a long backtick run', '`'.repeat(200_000), 1],
      ['a backtick run at the Markdown delimiter limit', '`'.repeat(80), 1],
      ['many separate backtick runs', '`x'.repeat(200_000), 2],
    ] as const)('formats a public path with %s', (_, name, delimiterLength) => {
      const changes = createClassifiedChanges(
        `declare function run(): void; export { run as "${name}" };`,
        'export {};',
      )
      const report = createASTComparisonReport(changes)
      const delimiter = '`'.repeat(delimiterLength)

      const markdown = formatASTReportAsMarkdown(report)
      expect(
        markdown.includes(
          `**[MAJOR]** ${delimiter}["${name}"]${delimiter} (function)`,
        ),
      ).toBe(true)
    })

    it('preserves a path containing every supported delimiter and an HTML entity', () => {
      const runs = Array.from({ length: 80 }, (_, i) => '`'.repeat(i + 1)).join(
        'x',
      )
      const report = createASTComparisonReport(
        createClassifiedChanges(
          `declare function run(): void; export { run as "${runs}&amp;" };`,
          'export {};',
        ),
      )

      const markdown = formatASTReportAsMarkdown(report)
      expect(markdown).toContain(
        '**[MAJOR]** `["`\\``' + runs.slice(1) + '&amp;"]` (function)',
      )
    })

    it('keeps a long alias compact in both the path and explanation', () => {
      const ticks = '`'.repeat(3_200_000)
      const name = `a${ticks}x&`
      const source = (member: string) =>
        `export declare namespace API { class Shape { ${member} } export { Shape as "${name}" }; }`
      const report = createASTComparisonReport(
        createClassifiedChanges(source('run(): void;'), source('')),
      )

      const markdown = formatASTReportAsMarkdown(report)
      expect(markdown.length).toBeLessThan(2 * ticks.length + 1024)
      expect(markdown.includes('`API["' + name + '"].run`')).toBe(true)
      const explanation = markdown
        .split('\n')
        .find((line) => line.startsWith('  - Member'))
      expect(explanation?.includes(ticks)).toBe(true)
    })

    it('keeps a multiline signature inside its change when showing the diff', () => {
      const changes = createClassifiedChanges(
        'export declare function run(value: string): void;',
        'export {};',
      )
      changes[0]!.oldNode!.typeInfo.signature =
        'function run(value: `a\n~~~\nb`): void'
      const report = createASTComparisonReport(changes)

      const markdown = formatASTReportAsMarkdown(report, { showDiff: true })
      expect(markdown).not.toMatch(/^\s*(?:~{3,}|`{3,})/m)
      expect(markdown).toMatch(/Removed: .*a.*~~~.*b/)
      expect(markdown).toContain('### Summary')
    })

    it('keeps a generated multiline explanation inside its change row', () => {
      const name = 'a\n~~~ fence'
      const source = (member: string) =>
        `declare class C { ${member} } export { C as ${JSON.stringify(name)} };`
      const analysis = analyzeChanges(source('run(): void;'), source(''), ts)
      const report = createASTComparisonReport(analysis.results)

      const markdown = formatASTReportAsMarkdown(report)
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

      const explanations = formatASTReportAsMarkdown(report)
        .split('\n')
        .filter((line) => line.startsWith('  - '))
      expect(explanations).toHaveLength(2)
      expect(explanations[0]).toContain('¶')
      expect(new Set(explanations).size).toBe(2)
    })

    it('formats report with breaking changes', () => {
      const classified = createClassifiedChanges(
        `export interface User { id: number; }`,
        ``,
      )

      const report = createASTComparisonReport(classified)
      const md = formatASTReportAsMarkdown(report)

      expect(md).toContain('## API Change Report')
      expect(md).toContain('**Release Type:**')
      expect(md).toContain('MAJOR')
      expect(md).toContain(':boom:')
      expect(md).toContain('### :boom: Breaking Changes')
    })

    it('formats report with minor changes', () => {
      const classified = createClassifiedChanges(
        `export interface User { id: number; }`,
        `export interface User { id: number; }
export interface Product { sku: string; }`,
      )

      const report = createASTComparisonReport(classified)
      const md = formatASTReportAsMarkdown(report)

      expect(md).toContain('### :sparkles: Minor Changes')
      expect(md).toContain('`Product`')
    })

    it('includes code diff when enabled', () => {
      const classified = createClassifiedChanges(
        `export declare function getValue(): string;`,
        `export declare function getValue(): number;`,
      )

      const report = createASTComparisonReport(classified)
      const md = formatASTReportAsMarkdown(report, { showDiff: true })

      expect(md).toContain('Before:')
      expect(md).toContain('After:')
    })

    it('includes summary table', () => {
      const classified = createClassifiedChanges(
        `export interface User { id: number; }`,
        `export interface User { id: string; }`,
      )

      const report = createASTComparisonReport(classified)
      const md = formatASTReportAsMarkdown(report)

      expect(md).toContain('### Summary')
      expect(md).toContain('| Category | Count |')
      expect(md).toContain('| Total Changes |')
    })

    it('formats forbidden changes with warning', () => {
      // Create a report with manually set forbidden changes
      const classified = createClassifiedChanges(
        `export interface User { id: number; }`,
        ``,
      )
      // Manually set to forbidden for testing
      if (classified.length > 0) {
        classified[0]!.releaseType = 'forbidden'
      }

      const report = createASTComparisonReport(classified)
      const md = formatASTReportAsMarkdown(report)

      expect(md).toContain(':no_entry:')
      expect(md).toContain('not allowed')
    })
  })

  describe('formatASTReportAsJSON', () => {
    it('returns valid JSON structure', () => {
      const classified = createClassifiedChanges(
        `export interface User { id: number; }`,
        `export interface User { id: string; }`,
      )

      const report = createASTComparisonReport(classified)
      const json = formatASTReportAsJSON(report)

      expect(json.releaseType).toBeDefined()
      expect(json.stats).toBeDefined()
      expect(json.changes).toBeDefined()
      expect(json.changes.major).toBeDefined()
      expect(json.changes.minor).toBeDefined()
      expect(json.changes.patch).toBeDefined()
      expect(json.changes.none).toBeDefined()
      expect(json.changes.forbidden).toBeDefined()
    })

    it('includes source locations by default', () => {
      const classified = createClassifiedChanges(
        `export interface User { id: number; }`,
        `export interface User { id: string; }`,
      )

      const report = createASTComparisonReport(classified)
      const json = formatASTReportAsJSON(report, { flattenNested: true })

      const majorChanges = json.changes.major
      expect(majorChanges.length).toBeGreaterThan(0)

      // At least one change should have a location
      const hasLocation = majorChanges.some(
        (c) => c.oldLocation || c.newLocation,
      )
      expect(hasLocation).toBe(true)
    })

    it('includes signatures', () => {
      const classified = createClassifiedChanges(
        `export declare function getValue(): string;`,
        `export declare function getValue(): number;`,
      )

      const report = createASTComparisonReport(classified)
      const json = formatASTReportAsJSON(report)

      const changes = json.changes.major
      expect(changes.length).toBeGreaterThan(0)

      // Check for signature info
      const hasSignatures = changes.some(
        (c) => c.oldSignature || c.newSignature,
      )
      expect(hasSignatures).toBe(true)
    })

    it('groups each row by its own severity in both hierarchical and flat JSON', () => {
      const classified = createClassifiedChanges(
        `export interface API { run(): void }`,
        `export interface API {}`,
      )

      const report = createASTComparisonReport(classified)
      const json = formatASTReportAsJSON(report)
      expect(json.changes.none).toMatchObject([
        { path: 'API', releaseType: 'none' },
      ])
      expect(json.changes.none[0]?.nestedChanges).toBeUndefined()
      expect(json.changes.major).toMatchObject([
        { path: 'API.run', releaseType: 'major' },
      ])

      const flatJson = formatASTReportAsJSON(report, { flattenNested: true })
      expect(flatJson.changes.major).toMatchObject([{ path: 'API.run' }])
      expect(flatJson.changes.none).toMatchObject([{ path: 'API' }])
      expect(flatJson.changes.none[0]?.nestedChanges).toBeUndefined()
    })

    it('nests and counts rows that share the same severity', () => {
      const report = createASTComparisonReport(
        createClassifiedChanges(
          'export declare namespace API { interface Shape<T> { run(): void } }',
          'export declare namespace API { interface Shape<T extends string> {} }',
        ),
      )
      const options = { includeUnchanged: false }
      const json = formatASTReportAsJSON(report, options)
      expect(json.changes.major).toMatchObject([
        { path: 'API.Shape', nestedChanges: [{ path: 'API.Shape.run' }] },
      ])
      expect(formatASTReportAsText(report, options)).toContain(
        'Breaking Changes (2)',
      )
      expect(formatASTReportAsMarkdown(report, options)).toContain(
        'Breaking Changes (2)',
      )
    })

    it('omits locations when disabled', () => {
      const classified = createClassifiedChanges(
        `export interface User { id: number; }`,
        `export interface User { id: string; }`,
      )

      const report = createASTComparisonReport(classified)
      const json = formatASTReportAsJSON(report, {
        flattenNested: true,
        includeLocations: false,
      })

      const majorChanges = json.changes.major
      expect(majorChanges.length).toBeGreaterThan(0)

      // All changes should have no locations
      const hasNoLocations = majorChanges.every(
        (c) => !c.oldLocation && !c.newLocation,
      )
      expect(hasNoLocations).toBe(true)
    })

    it('is JSON serializable', () => {
      const classified = createClassifiedChanges(
        `export interface User { id: number; }`,
        `export interface User { id: string; }`,
      )

      const report = createASTComparisonReport(classified)
      const json = formatASTReportAsJSON(report)

      // Should not throw when serializing and parsed should conform to schema
      const serialized = JSON.stringify(json)
      const parsed = ASTReportJSONSchema.parse(JSON.parse(serialized))

      expect(parsed.releaseType).toBe(json.releaseType)
      expect(parsed.stats.total).toBe(json.stats.total)
    })
  })
})
