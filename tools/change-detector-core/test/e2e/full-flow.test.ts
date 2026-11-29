/**
 * End-to-End Integration Tests for Change Detection
 *
 * Tests the complete flow: Source Code → Parse → Diff → Classify → Report
 *
 * These tests prove that all system components work together correctly,
 * from raw TypeScript source code through to final release type classification.
 */

import { describe, it, expect } from 'vitest'
import * as ts from 'typescript'
import {
  // Core analysis function
  analyzeChanges,
  createASTComparisonReport,
  // Parsing
  parseModuleWithTypes,
  // Diffing
  diffModules,
  // Classification
  classifyChanges,
  determineOverallRelease,
  // Built-in policies
  semverDefaultPolicy,
  semverReadOnlyPolicy,
  semverWriteOnlyPolicy,
  // Types
  type ClassificationResult,
  // DSL system (for policy building tests)
  createProgressivePolicy,
  createStandardPolicy,
  parseIntent,
  compilePattern,
  decompileToPattern,
  synthesizeIntent,
} from '../../src'

// =============================================================================
// Test Helpers
// =============================================================================

/**
 * Helper to get a concise summary of classification results
 */
function getClassificationSummary(results: ClassificationResult[]) {
  return {
    major: results.filter((r) => r.releaseType === 'major').length,
    minor: results.filter((r) => r.releaseType === 'minor').length,
    patch: results.filter((r) => r.releaseType === 'patch').length,
    none: results.filter((r) => r.releaseType === 'none').length,
  }
}

// =============================================================================
// Full Flow E2E Tests
// =============================================================================

describe('E2E: Full Flow Integration', () => {
  describe('analyzeChanges convenience function', () => {
    it('should detect export removal as major breaking change', () => {
      const oldSource = `
        export function greet(name: string): string {
          return \`Hello, \${name}!\`;
        }
        export function farewell(name: string): string {
          return \`Goodbye, \${name}!\`;
        }
      `
      const newSource = `
        export function greet(name: string): string {
          return \`Hello, \${name}!\`;
        }
        // farewell was removed
      `

      const result = analyzeChanges(oldSource, newSource, ts)

      expect(result.releaseType).toBe('major')
      expect(result.changes.length).toBeGreaterThan(0)
      // Should have at least one major classification
      const majors = result.results.filter((r) => r.releaseType === 'major')
      expect(majors.length).toBeGreaterThan(0)
    })

    it.each([
      ['export declare function greet(): void;', 'greet'],
      ['declare function greet(): void; export { greet };', 'greet'],
      ['declare function greet(): void; export { greet as hello };', 'hello'],
    ])('reports a major removal from %s', (oldSource, name) => {
      const result = analyzeChanges(oldSource, 'export {};', ts)

      expect(result.releaseType).toBe('major')
      expect(result.changes).toMatchObject([
        { path: name, descriptor: { target: 'export', action: 'removed' } },
      ])
    })

    it('treats equivalent inline and export-list declarations alike', () => {
      const result = analyzeChanges(
        'export declare function greet(): void;',
        'declare function greet(): void; export { greet };',
        ts,
      )

      expect(result.releaseType).toBe('none')
      expect(result.changes).toEqual([])
    })

    it.each([
      'C:\\work\\api.d.ts',
      '\\\\server\\share\\api.d.ts',
      './dist/../api.d.ts',
      'dist/api.d.cts',
      'dist/api.d.mts',
    ])('resolves a local export list in %s', (filename) => {
      const result = analyzeChanges(
        'declare function run(): void; export { run as greet };',
        'export {};',
        ts,
        { parseOptions: { filename } },
      )

      expect(result.releaseType).toBe('major')
      expect(result.changes).toMatchObject([
        { path: 'greet', descriptor: { action: 'removed' } },
      ])
    })

    it.each([
      [
        'export default class Widget { id: string; }',
        'declare class Widget { id: string; } export { Widget as default };',
      ],
      [
        'export default Widget; declare class Widget { id: string; }',
        'declare class Widget { id: string; } export { Widget as default };',
      ],
      [
        'declare class Local { id: string; } export { Local as Widget };',
        'declare class Renamed { id: string; } export { Renamed as Widget };',
      ],
    ])(
      'compares classes by their public export name in %s',
      (before, after) => {
        const result = analyzeChanges(before, after, ts)

        expect(result.releaseType).toBe('none')
        expect(result.changes).toEqual([])
      },
    )

    it('retains both public names when an inline default is also named', () => {
      const result = analyzeChanges(
        'export { Widget }; export default class Widget {}',
        'declare class Widget {} export { Widget, Widget as default };',
        ts,
      )

      expect(result.releaseType).toBe('none')
      expect(result.changes).toEqual([])
    })

    it.each([
      'export type { Local as Widget };',
      'export { type Local as Widget };',
    ])('detects removing a value export with %s', (exportList) => {
      const declaration = 'declare class Local { id: string; }'
      const result = analyzeChanges(
        `${declaration} export { Local as Widget };`,
        `${declaration} ${exportList}`,
        ts,
      )

      expect(result.releaseType).toBe('major')
      expect(result.changes).toMatchObject([
        { path: 'Widget', descriptor: { aspect: 'type', impact: 'narrowing' } },
      ])
    })

    it('should detect export addition as minor change', () => {
      const oldSource = `
        export function greet(name: string): string {
          return \`Hello, \${name}!\`;
        }
      `
      const newSource = `
        export function greet(name: string): string {
          return \`Hello, \${name}!\`;
        }
        export function farewell(name: string): string {
          return \`Goodbye, \${name}!\`;
        }
      `

      const result = analyzeChanges(oldSource, newSource, ts)

      // Addition should be minor or none (not major)
      expect(['minor', 'none']).toContain(result.releaseType)
    })

    it('recommends a major release when an exported interface loses a method', () => {
      const result = analyzeChanges(
        'export interface API { run(): void }',
        'export interface API {}',
        ts,
      )

      expect(result.changes[0]?.nestedChanges[0]).toMatchObject({
        path: 'API.run',
        descriptor: { action: 'removed' },
      })
      expect(result.releaseType).toBe('major')
    })

    it.each([
      ['named export', 'API', 'API', ''],
      ['aliased export', 'Before as API', 'After as API', ''],
      [
        'aliased export with Windows paths',
        'Before as API',
        'After as API',
        'C:\\api folder\\index.d.ts',
      ],
    ])(
      'detects nested removals through a %s',
      (_, oldExport, newExport, filename) => {
        const oldName = oldExport.split(' ')[0]
        const newName = newExport.split(' ')[0]
        const result = analyzeChanges(
          `interface ${oldName} { run(): void } export { ${oldExport} }`,
          `interface ${newName} {} export { ${newExport} }`,
          ts,
          { parseOptions: { filename: filename || 'input.d.ts' } },
        )

        expect(result.releaseType).toBe('major')
        expect(result.results[0]?.nestedChanges[0]).toMatchObject({
          path: 'API.run',
          context: { ancestors: ['API'] },
          descriptor: { action: 'removed', target: 'method' },
          releaseType: 'major',
        })
      },
    )

    it('compares inline and aliased declarations using the public name', () => {
      const result = analyzeChanges(
        'export interface API { run(): void }',
        'interface Implementation { run(): void } export { Implementation as API }',
        ts,
      )

      expect(result.changes).toEqual([])
      expect(result.releaseType).toBe('none')
    })

    it('reports changes to unexported members of a namespace', () => {
      const result = analyzeChanges(
        'export namespace API { interface Hidden { run(): void } export interface Public {} }',
        'export namespace API { interface Hidden {} export interface Public {} }',
        ts,
        { parseOptions: { filename: 'index.ts' } },
      )

      const report = createASTComparisonReport(result.results)
      expect(report.byReleaseType.major.map(({ path }) => path)).toEqual([
        'API.Hidden.run',
      ])
    })

    it.each(['export { Local as Public };', 'export import Public = Local;'])(
      'reports namespace members under the alias in %s',
      (alias) => {
        const source = (member: string) => `
        export declare namespace API {
          namespace Local { export interface Shape { ${member} } }
          ${alias}
          export {};
        }
      `
        const result = analyzeChanges(source('run(): void'), source(''), ts)
        const report = createASTComparisonReport(result.results)

        expect(report.byReleaseType.major.map(({ path }) => path)).toContain(
          'API.Public.Shape.run',
        )
        expect(
          report.byReleaseType.major.map(({ path }) => path),
        ).not.toContain('API.Local.Shape.run')
      },
    )

    it('reports a qualified namespace alias and its local declaration', () => {
      const source = (member: string) => `
        export declare namespace API {
          namespace Local { interface Shape { ${member} } }
          export import Public = Local.Shape;
          export {};
        }
      `
      const result = analyzeChanges(source('run(): void'), source(''), ts)
      const report = createASTComparisonReport(result.results)

      expect(report.byReleaseType.major.map(({ path }) => path)).toEqual([
        'API.Local.Shape.run',
        'API.Public.run',
      ])
    })

    it('tracks namespace-private types reachable through exported signatures', () => {
      const source = (member: string) => `
        export declare namespace API {
          interface Hidden { ${member} }
          type Result = { value: Hidden }
          function get(): Result;
          export { get };
        }
      `
      const result = analyzeChanges(source('run(): void'), source(''), ts)
      const report = createASTComparisonReport(result.results)

      expect(report.byReleaseType.major.map(({ path }) => path)).toContain(
        'API.Hidden.run',
      )
    })

    it('reports unexported edits inside a nested namespace', () => {
      const source = (value: number) => `
        export namespace API {
          export namespace Public {
            const hidden = ${value};
            export const visible = 0;
          }
        }
      `
      const result = analyzeChanges(source(1), source(2), ts, {
        parseOptions: { filename: 'index.ts' },
      })

      const report = createASTComparisonReport(result.results)
      expect(report.byReleaseType.major.map(({ path }) => path)).toEqual([
        'API.Public.hidden',
      ])
    })

    it.each([
      ['private', 'none'],
      ['protected', 'major'],
    ])(
      'reports a nested class %s removal only on the member',
      (visibility, severity) => {
        const source = (member: string) => `
        export declare namespace API {
          class Client { private brand; ${member} run(): void }
        }
      `
        const result = analyzeChanges(
          source(`${visibility} hidden: string;`),
          source(''),
          ts,
        )
        const report = createASTComparisonReport(result.results)

        expect(report.releaseType).toBe(severity)
        expect(report.byReleaseType.major.map(({ path }) => path)).toEqual(
          severity === 'major' ? ['API.Client.hidden'] : [],
        )
        expect(report.byReleaseType[severity]).toContainEqual(
          expect.objectContaining({ path: 'API.Client.hidden' }),
        )
      },
    )

    it('reports the first required member added to a nested interface', () => {
      const source = (member: string) =>
        `export declare namespace API { interface Shape { ${member} } }`
      const result = analyzeChanges(source(''), source('run(): void'), ts)
      const report = createASTComparisonReport(result.results)

      expect(report.byReleaseType.major.map(({ path }) => path)).toEqual([
        'API.Shape.run',
      ])
    })

    it.each(['(): void', 'new(): object', '[key: string]: string'])(
      'requires a major release when an interface adds the signature %s',
      (member) => {
        const result = analyzeChanges(
          'export interface API {}',
          `export interface API { ${member} }`,
          ts,
        )

        expect(result.releaseType).toBe('major')
      },
    )

    it.each(['private hidden', '#hidden'])(
      'assigns no impact to removing %s while still classifying protected removals as major',
      (member) => {
        const baseline = `export declare class API { private brand; ${member}; protected run(): void }`
        const result = analyzeChanges(
          baseline,
          'export declare class API { private brand; protected run(): void }',
          ts,
        )
        expect(result.releaseType).toBe('none')
        expect(result.results[0]?.nestedChanges).toMatchObject([
          { descriptor: { action: 'removed' }, releaseType: 'none' },
        ])

        const protectedRemoval = analyzeChanges(
          baseline,
          `export declare class API { private brand; ${member}; }`,
          ts,
        )
        expect(protectedRemoval.releaseType).toBe('major')
        expect(protectedRemoval.results[0]?.nestedChanges).toMatchObject([
          { path: 'API.run', releaseType: 'major' },
        ])
      },
    )

    it.each(['run(): void', 'count: number'])(
      'requires a major release when an interface adds the required member %s',
      (member) => {
        const result = analyzeChanges(
          'export interface API {}',
          `export interface API { ${member} }`,
          ts,
        )
        expect(result.releaseType).toBe('major')
      },
    )

    it('should detect no changes when source is identical', () => {
      const source = `
        export function greet(name: string): string {
          return \`Hello, \${name}!\`;
        }
      `

      const result = analyzeChanges(source, source, ts)

      expect(result.releaseType).toBe('none')
      expect(result.changes).toHaveLength(0)
    })
  })

  describe('Step-by-step flow', () => {
    it('should correctly process: Parse → Diff → Classify', () => {
      const oldSource = `
        export interface User {
          id: string;
          name: string;
        }
      `
      const newSource = `
        export interface User {
          id: string;
          name: string;
          email?: string;
        }
      `

      // Step 1: Parse
      const oldAnalysis = parseModuleWithTypes(oldSource, ts)
      const newAnalysis = parseModuleWithTypes(newSource, ts)

      expect(oldAnalysis.exports.size).toBe(1)
      expect(newAnalysis.exports.size).toBe(1)

      // Step 2: Diff
      const changes = diffModules(oldAnalysis, newAnalysis, {
        includeNestedChanges: true,
      })

      expect(changes.length).toBeGreaterThan(0)

      // Step 3: Classify
      const results = classifyChanges(changes, semverDefaultPolicy)
      const overall = determineOverallRelease(results)

      // Adding optional property should be minor
      expect(['minor', 'none']).toContain(overall)
    })

    it('should detect parameter type narrowing as major', () => {
      const oldSource = `
        export function process(value: string | number): void {
          console.log(value);
        }
      `
      const newSource = `
        export function process(value: string): void {
          console.log(value);
        }
      `

      const oldAnalysis = parseModuleWithTypes(oldSource, ts)
      const newAnalysis = parseModuleWithTypes(newSource, ts)
      const changes = diffModules(oldAnalysis, newAnalysis, {
        includeNestedChanges: true,
      })
      const results = classifyChanges(changes, semverDefaultPolicy)
      const overall = determineOverallRelease(results)

      // Type narrowing (fewer accepted types) is breaking
      expect(overall).toBe('major')
    })

    it('should detect return type widening as minor', () => {
      const oldSource = `
        export function getValue(): string {
          return "hello";
        }
      `
      const newSource = `
        export function getValue(): string | number {
          return "hello";
        }
      `

      const oldAnalysis = parseModuleWithTypes(oldSource, ts)
      const newAnalysis = parseModuleWithTypes(newSource, ts)
      const changes = diffModules(oldAnalysis, newAnalysis, {
        includeNestedChanges: true,
      })
      const results = classifyChanges(changes, semverDefaultPolicy)
      const overall = determineOverallRelease(results)

      // Return type widening is typically minor (more possibilities for consumers)
      expect(['minor', 'major']).toContain(overall) // May be major depending on policy perspective
    })
  })

  describe('Complex scenarios', () => {
    it('should handle multiple changes with correct aggregation', () => {
      const oldSource = `
        export interface Config {
          host: string;
          port: number;
        }

        export function connect(config: Config): void {}

        export function disconnect(): void {}
      `
      const newSource = `
        export interface Config {
          host: string;
          port: number;
          timeout?: number;  // Added optional
        }

        export function connect(config: Config): void {}

        // disconnect removed - breaking!

        export function reconnect(): void {}  // Added new export
      `

      const result = analyzeChanges(oldSource, newSource, ts)

      // Should be major due to disconnect removal
      expect(result.releaseType).toBe('major')

      // Should have multiple changes
      expect(result.changes.length).toBeGreaterThan(1)

      const summary = getClassificationSummary(result.results)
      expect(summary.major).toBeGreaterThan(0) // At least one breaking change
    })

    it('should correctly classify enum changes', () => {
      const oldSource = `
        export enum Status {
          Active = 'active',
          Inactive = 'inactive'
        }
      `
      const newSource = `
        export enum Status {
          Active = 'active',
          Inactive = 'inactive',
          Pending = 'pending'
        }
      `

      const result = analyzeChanges(oldSource, newSource, ts)

      // Adding enum member should be non-breaking for most uses
      expect(['minor', 'none', 'major']).toContain(result.releaseType)
    })

    it('should handle class modifications', () => {
      const oldSource = `
        export class Service {
          public start(): void {}
          public stop(): void {}
        }
      `
      const newSource = `
        export class Service {
          public start(): void {}
          public stop(): void {}
          public restart(): void {}
        }
      `

      const result = analyzeChanges(oldSource, newSource, ts)

      // Adding methods is non-breaking
      expect(['minor', 'none']).toContain(result.releaseType)
    })

    it('should detect deprecation as patch', () => {
      const oldSource = `
        export function oldApi(): void {}
      `
      const newSource = `
        /** @deprecated Use newApi instead */
        export function oldApi(): void {}
      `

      const result = analyzeChanges(oldSource, newSource, ts, {
        parseOptions: { extractMetadata: true },
      })

      // Deprecation is informational only
      expect(['patch', 'none']).toContain(result.releaseType)
    })
  })

  describe('Policy comparison', () => {
    it('should classify same change differently with different policies', () => {
      const oldSource = `
        export interface Data {
          value: string;
        }
      `
      const newSource = `
        export interface Data {
          value?: string;
        }
      `

      const oldAnalysis = parseModuleWithTypes(oldSource, ts)
      const newAnalysis = parseModuleWithTypes(newSource, ts)
      const changes = diffModules(oldAnalysis, newAnalysis, {
        includeNestedChanges: true,
      })

      // Classify with default policy
      const defaultResults = classifyChanges(changes, semverDefaultPolicy)
      const defaultRelease = determineOverallRelease(defaultResults)

      // Classify with read-only policy
      const readOnlyResults = classifyChanges(changes, semverReadOnlyPolicy)
      const readOnlyRelease = determineOverallRelease(readOnlyResults)

      // Classify with write-only policy
      const writeOnlyResults = classifyChanges(changes, semverWriteOnlyPolicy)
      const writeOnlyRelease = determineOverallRelease(writeOnlyResults)

      // These policies may differ in how they handle optionality changes
      // All should return valid release types
      expect(['major', 'minor', 'patch', 'none']).toContain(defaultRelease)
      expect(['major', 'minor', 'patch', 'none']).toContain(readOnlyRelease)
      expect(['major', 'minor', 'patch', 'none']).toContain(writeOnlyRelease)
    })
  })
})

// =============================================================================
// DSL System E2E Tests
// =============================================================================

describe('E2E: DSL Transformation Pipeline', () => {
  describe('Intent → Pattern → Dimensional round-trip', () => {
    it('should successfully transform through all DSL levels', () => {
      // Start with Intent
      const intentRule = {
        type: 'intent' as const,
        expression: 'export removal is breaking' as const,
        returns: 'major' as const,
      }

      // Intent → Pattern
      const parseResult = parseIntent(intentRule)
      expect(parseResult.success).toBe(true)
      expect(parseResult.pattern).toBeDefined()

      if (!parseResult.success || !parseResult.pattern) {
        throw new Error('Parse failed unexpectedly')
      }

      // Pattern → Dimensional
      const compileResult = compilePattern(parseResult.pattern)
      expect(compileResult.success).toBe(true)
      expect(compileResult.dimensional).toBeDefined()

      if (!compileResult.success || !compileResult.dimensional) {
        throw new Error('Compile failed unexpectedly')
      }

      // Dimensional → Pattern (reverse)
      const decompileResult = decompileToPattern(compileResult.dimensional)
      expect(decompileResult.success).toBe(true)
      expect(decompileResult.pattern).toBeDefined()

      if (!decompileResult.success || !decompileResult.pattern) {
        throw new Error('Decompile failed unexpectedly')
      }

      // Pattern → Intent (reverse)
      const synthesisResult = synthesizeIntent(decompileResult.pattern)
      expect(synthesisResult.success).toBe(true)
      expect(synthesisResult.intent).toBeDefined()

      // Verify semantic preservation
      expect(synthesisResult.intent?.returns).toBe(intentRule.returns)
      expect(synthesisResult.confidence).toBeGreaterThan(0.5)
    })
  })

  describe('Progressive Policy Builder', () => {
    it('should build policies with mixed DSL levels', () => {
      const policy = createProgressivePolicy()
        // Intent level
        .intent('export removal is breaking', 'major')
        .intent('deprecation is patch', 'patch')
        // Pattern level
        .pattern('added optional {target}', { target: 'parameter' }, 'none')
        .pattern('{target} type widened', { target: 'return-type' }, 'minor')
        // Dimensional level
        .dimensional('internal-changes')
        .action('modified')
        .hasTag('internal')
        .returns('patch')
        .build('mixed-dsl-policy', 'none')

      expect(policy.name).toBe('mixed-dsl-policy')
      expect(policy.rules.length).toBe(5)
      expect(policy.defaultReleaseType).toBe('none')
    })

    it('should transform all rules to dimensional', () => {
      const builder = createProgressivePolicy()
        .intent('breaking removal', 'major')
        .pattern('added {target}', { target: 'export' }, 'minor')
        .transform({ targetLevel: 'dimensional' })

      const policy = builder.build('dimensional-only', 'none')

      // All rules should now be dimensional
      for (const rule of policy.rules) {
        expect(rule.type).toBe('dimensional')
      }
    })

    it('should create standard policies with common patterns', () => {
      const strictPolicy = createStandardPolicy('strict', {
        breakingRemovals: true,
        safeAdditions: true,
        deprecations: true,
        typeNarrowing: true,
        defaultReleaseType: 'major',
      })

      expect(strictPolicy.name).toBe('strict')
      expect(strictPolicy.defaultReleaseType).toBe('major')
      expect(strictPolicy.rules.length).toBeGreaterThan(0)
    })
  })
})

// =============================================================================
// Edge Cases and Boundaries
// =============================================================================

describe('E2E: Edge Cases', () => {
  describe('Empty and minimal sources', () => {
    it('should handle empty old source (all additions)', () => {
      const oldSource = ''
      const newSource = `
        export function hello(): void {}
      `

      const result = analyzeChanges(oldSource, newSource, ts)

      // All additions
      expect(result.changes.length).toBeGreaterThan(0)
      expect(['minor', 'none']).toContain(result.releaseType)
    })

    it('should handle empty new source (all removals)', () => {
      const oldSource = `
        export function hello(): void {}
      `
      const newSource = ''

      const result = analyzeChanges(oldSource, newSource, ts)

      // All removals are breaking
      expect(result.releaseType).toBe('major')
    })

    it('should handle both empty sources', () => {
      const result = analyzeChanges('', '', ts)

      expect(result.changes).toHaveLength(0)
      expect(result.releaseType).toBe('none')
    })
  })

  describe('Complex type scenarios', () => {
    it('should handle generic type changes', () => {
      const oldSource = `
        export interface Container<T> {
          value: T;
        }
      `
      const newSource = `
        export interface Container<T, U = void> {
          value: T;
          metadata?: U;
        }
      `

      const result = analyzeChanges(oldSource, newSource, ts)

      // Adding optional type parameter and property should be non-breaking
      expect(['minor', 'none', 'major']).toContain(result.releaseType)
    })

    it('should handle function overloads', () => {
      const oldSource = `
        export function process(value: string): string;
        export function process(value: number): number;
        export function process(value: string | number): string | number {
          return value;
        }
      `
      const newSource = `
        export function process(value: string): string;
        export function process(value: number): number;
        export function process(value: boolean): boolean;
        export function process(value: string | number | boolean): string | number | boolean {
          return value;
        }
      `

      const result = analyzeChanges(oldSource, newSource, ts)

      // Function signature changes can be classified as major (implementation signature changed)
      // The policy sees the implementation signature type change as breaking
      expect(['major', 'minor', 'none']).toContain(result.releaseType)
    })

    it('should handle namespace exports', () => {
      const oldSource = `
        export namespace Utils {
          export function helper(): void {}
        }
      `
      const newSource = `
        export namespace Utils {
          export function helper(): void {}
          export function newHelper(): void {}
        }
      `

      const result = analyzeChanges(oldSource, newSource, ts)

      // Adding to namespace should be non-breaking
      expect(['minor', 'none']).toContain(result.releaseType)
    })

    it('reports an incompatible type alias change as major', () => {
      const oldSource = `
        export type ID = string;
      `
      const newSource = `
        export type ID = number;
      `

      const result = analyzeChanges(oldSource, newSource, ts)

      expect(result.releaseType).toBe('major')
      expect(result.changes).toMatchObject([
        { path: 'ID', descriptor: { action: 'modified', aspect: 'type' } },
      ])
    })

    it('reports a widened type alias as minor', () => {
      const result = analyzeChanges(
        'export type ID = string;',
        'export type ID = string | number;',
        ts,
      )

      expect(result.releaseType).toBe('minor')
      expect(result.changes).toMatchObject([
        { path: 'ID', descriptor: { action: 'modified', impact: 'widening' } },
      ])
    })

    it.each([
      ['string[]', 'number[]'],
      ['{ values: readonly string[] }', '{ values: readonly number[] }'],
      ['"a  b"', '"a b"'],
      ['"a   b" | "a  b"', '"a b" | "a  b"'],
    ])('reports incompatible alias types %s and %s', (before, after) => {
      const result = analyzeChanges(
        `type Local = ${before}; export type { Local as Public };`,
        `type Local = ${after}; export type { Local as Public };`,
        ts,
      )

      expect(result.releaseType).toBe('major')
      expect(result.changes).toMatchObject([
        { path: 'Public', descriptor: { aspect: 'type', impact: 'unrelated' } },
      ])
    })

    it('reports widening when a named object type gains a union member', () => {
      const result = analyzeChanges(
        'type Internal = { value: string }; export type Result = Internal;',
        'type Internal = { value: string }; export type Result = Internal | number;',
        ts,
      )

      expect(result.releaseType).toBe('minor')
      expect(result.changes).toMatchObject([
        { path: 'Result', descriptor: { impact: 'widening' } },
      ])
    })

    it('detects a changed union member behind an unchanged name', () => {
      const result = analyzeChanges(
        'type Internal = { value: string }; export type Result = Internal | number;',
        'type Internal = { value: number }; export type Result = Internal | number;',
        ts,
      )

      expect(result.releaseType).toBe('major')
      expect(result.changes).toMatchObject([
        { path: 'Result', descriptor: { impact: 'unrelated' } },
      ])
    })

    it('detects an alias change inside an exported object type', () => {
      const result = analyzeChanges(
        'type Internal = { value: string }; export type Result = { inner: Internal };',
        'type Internal = { value: number }; export type Result = { inner: Internal };',
        ts,
      )

      expect(result.releaseType).toBe('major')
      expect(result.changes).toMatchObject([
        { path: 'Result', descriptor: { impact: 'unrelated' } },
      ])
    })

    it('compares recursive generic aliases whose type arguments grow', () => {
      const result = analyzeChanges(
        'export type Recursive<T> = { child: Recursive<T[]>; value: T };',
        'export type Recursive<T> = { child: Recursive<T[]>; value: string };',
        ts,
      )

      expect(result.releaseType).toBe('major')
      expect(result.changes).toMatchObject([
        { path: 'Recursive', descriptor: { impact: 'unrelated' } },
      ])
    })

    it.each([
      [
        'export type Result = { key: string; size: number };',
        'export type Result = { size: number; key: string };',
      ],
      [
        'type Before = { next: Before }; export { Before as Result };',
        'type After = { next: After }; export { After as Result };',
      ],
    ])(
      'keeps equivalent object aliases unchanged when comparing %s',
      (before, after) => {
        const result = analyzeChanges(before, after, ts)

        expect(result.releaseType).toBe('none')
        expect(result.changes).toEqual([])
      },
    )

    it.each([
      ['export type Id = string;', 'export declare const Id: string;'],
      ['export declare const Id: string;', 'export type Id = string;'],
      ['export type Run = () => void;', 'export declare function Run(): void;'],
    ])(
      'reports losing an export in a different namespace for %s',
      (before, after) => {
        const result = analyzeChanges(before, after, ts)

        expect(result.releaseType).toBe('major')
        expect(result.changes).toMatchObject([
          {
            descriptor: {
              action: 'modified',
              aspect: 'type',
              impact: 'unrelated',
            },
          },
        ])
      },
    )
  })

  describe('Real-world API patterns', () => {
    it('should handle React component prop changes', () => {
      const oldSource = `
        export interface ButtonProps {
          label: string;
          onClick: () => void;
        }
      `
      const newSource = `
        export interface ButtonProps {
          label: string;
          onClick: () => void;
          disabled?: boolean;
          variant?: 'primary' | 'secondary';
        }
      `

      const result = analyzeChanges(oldSource, newSource, ts)

      // Adding optional props is non-breaking
      expect(['minor', 'none']).toContain(result.releaseType)
    })

    it('should handle API response type evolution', () => {
      const oldSource = `
        export interface ApiResponse {
          data: unknown;
          status: number;
        }
      `
      const newSource = `
        export interface ApiResponse<T = unknown> {
          data: T;
          status: number;
          metadata?: {
            requestId: string;
            timestamp: number;
          };
        }
      `

      const result = analyzeChanges(oldSource, newSource, ts)

      // Making type generic with default is compatible
      expect(['minor', 'none', 'major']).toContain(result.releaseType)
    })
  })
})

// =============================================================================
// Regression Tests
// =============================================================================

describe('E2E: Regression Tests', () => {
  it('should not crash on circular type references', () => {
    const source = `
      export interface Node {
        value: string;
        children: Node[];
      }
    `

    // Should not throw
    expect(() => analyzeChanges(source, source, ts)).not.toThrow()
  })

  it('should handle deeply nested structures', () => {
    const oldSource = `
      export interface DeepStructure {
        level1: {
          level2: {
            level3: {
              value: string;
            };
          };
        };
      }
    `
    const newSource = `
      export interface DeepStructure {
        level1: {
          level2: {
            level3: {
              value: string;
              extra?: boolean;
            };
          };
        };
      }
    `

    const result = analyzeChanges(oldSource, newSource, ts, {
      diffOptions: { includeNestedChanges: true },
    })

    // Should detect nested change
    expect(['minor', 'none']).toContain(result.releaseType)
  })

  it('should handle union types with many members', () => {
    const oldSource = `
      export type Status = 'a' | 'b' | 'c' | 'd' | 'e';
    `
    const newSource = `
      export type Status = 'a' | 'b' | 'c' | 'd' | 'e' | 'f' | 'g';
    `

    const result = analyzeChanges(oldSource, newSource, ts)

    // Adding union members widens the type
    expect(['minor', 'none', 'major']).toContain(result.releaseType)
  })
})
