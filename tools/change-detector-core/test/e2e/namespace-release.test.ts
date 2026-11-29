import { describe, expect, it } from 'vitest'
import * as ts from 'typescript'
import { analyzeChanges, createASTComparisonReport } from '../../src'

function compare(before: string, after: string, filename = 'index.d.ts') {
  const analysis = analyzeChanges(before, after, ts, {
    parseOptions: { filename },
  })
  return createASTComparisonReport(analysis.results)
}

const namespace = (body: string) => `export declare namespace API { ${body} }`

describe('namespace release recommendations', () => {
  it.each(['class', 'interface'])(
    'ignores formatting of a %s base type',
    (kind) => {
      const source = (argument: string) =>
        `export declare class Base<T> { value: T }
       export declare ${kind} Client extends Base<${argument}> {}`
      expect(compare(source('string'), source(' string ')).changes).toEqual([])
    },
  )

  it('compares implemented types without treating formatting as a change', () => {
    const source = (argument: string) =>
      `export interface Base<T> {}
       export declare class Client implements Base<${argument}> {}`
    expect(
      compare(source('string'), source(' /* value */ string ')).changes,
    ).toEqual([])
    expect(compare(source('string'), source('number')).changes).toMatchObject([
      { path: 'Client', descriptor: { aspect: 'implements-clause' } },
    ])
  })

  it('reports a declare modifier edit with the same explicit exports', () => {
    const source = (modifier: string) =>
      `export ${modifier}namespace API { export interface Shape {} }`
    const report = compare(source('declare '), source(''), 'index.ts')
    expect(report.byReleaseType.major.map(({ path }) => path)).toEqual(['API'])
  })

  it('reports member-only edits without counting descriptive container signatures', () => {
    const report = compare(
      namespace('interface Shape { value: string }'),
      namespace('interface Shape { value: string; other?: number }'),
    )
    expect(report.releaseType).toBe('minor')
    expect(report.byReleaseType.minor.map(({ path }) => path)).toEqual([
      'API.Shape.other',
    ])
  })

  it('detects removal of an exported name still used by a public signature', () => {
    const body = 'interface Local { run(): void } function get(): Local;'
    const report = compare(
      namespace(`${body} export { get, Local };`),
      namespace(`${body} export { get };`),
    )

    expect(report.byReleaseType.major.map(({ path }) => path)).toEqual([
      'API.Local',
    ])
  })

  it.each([
    'export type { Local as Public };',
    'export { type Local as Public };',
  ])('detects loss of value access with %s', (typeOnlyExport) => {
    const body = 'class Local { run(): void }'
    const report = compare(
      namespace(`${body} export { Local as Public };`),
      namespace(`${body} ${typeOnlyExport}`),
      String.raw`C:\api folder\index.d.mts`,
    )

    expect(report.byReleaseType.major.map(({ path }) => path)).toEqual([
      'API.Public',
    ])
  })

  it.each([
    [
      'a return type shadowed by a different public alias',
      (member: string) =>
        namespace(`
        interface Public { ${member} }
        interface Other { kind: string }
        function get(): Public;
        export { get, Other as Public };
      `),
      'index.d.ts',
    ],
    [
      'a type in an unexported sibling namespace',
      (member: string) => `
        declare namespace Hidden { interface Shape { ${member} } }
        ${namespace('function get(): Hidden.Shape;')}
      `,
      'index.d.ts',
    ],
    [
      'an inferred return type',
      (member: string) => `
        export namespace API {
          interface Hidden { ${member} }
          export function get() { return {} as Hidden }
        }
      `,
      'index.ts',
    ],
  ])('tracks edits to %s', (_, source, filename) => {
    const report = compare(source('run(): void'), source(''), filename)

    expect(report.releaseType).toBe('major')
    expect(
      report.byReleaseType.major.some(({ path }) => path.endsWith('.run')),
    ).toBe(true)
  })

  it('reports type declarations inside a namespace referred to by typeof', () => {
    const source = (member: string, valueType: string) =>
      namespace(`
      namespace Local {
        export interface Hidden { ${member} }
        export const visible: ${valueType};
      }
      function get(): typeof Local;
      export { get };
    `)
    const before = source('run(): void', 'string')

    expect(
      compare(before, source('', 'string')).byReleaseType.major.map(
        ({ path }) => path,
      ),
    ).toEqual(['API.Local.Hidden.run'])
    expect(
      compare(before, source('run(): void', 'number')).byReleaseType.major.map(
        ({ path }) => path,
      ),
    ).toEqual(['API.Local.visible'])
  })

  it('reports the first runtime member in a type namespace as an addition', () => {
    const report = compare(
      namespace('interface Shape {}'),
      namespace('interface Shape {} const value: string'),
    )
    expect(report.releaseType).toBe('minor')
    expect(report.byReleaseType.minor.map(({ path }) => path)).toEqual([
      'API.value',
    ])
  })

  it('reports changed values when an implicit const enum is reordered', () => {
    const report = compare(
      namespace('const enum E { A, B }'),
      namespace('const enum E { B, A }'),
    )

    expect(report.releaseType).toBe('major')
    expect(report.byReleaseType.major.map(({ path }) => path).sort()).toEqual([
      'API.E.A',
      'API.E.B',
    ])
  })

  it('ignores comments and whitespace in nested headers and enum initializers', () => {
    const before = namespace(
      'interface Shape<T> { run(): void } const enum E { A = 1 + 2 }',
    )
    const after = namespace(`
      interface Shape < T > /* same API */ { run(): void }
      const enum E { A = 1 /* same value */ + 2 }
    `)

    expect(compare(before, after).changes).toEqual([])
  })

  it.each([
    ['protected static run(): void; private run;', 'private run;'],
    ['run(x: string): void; run(x: number): void;', 'run(x: number): void;'],
  ])('detects removal from the nested class members %s', (before, after) => {
    const source = (members: string) => namespace(`class Client { ${members} }`)

    expect(compare(source(before), source(after)).releaseType).toBe('major')
  })
})
