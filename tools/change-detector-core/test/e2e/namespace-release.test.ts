import { describe, expect, it } from 'vitest'
import * as ts from 'typescript'
import {
  analyzeChanges,
  classifyChanges,
  createASTComparisonReport,
  determineOverallRelease,
  flattenChanges,
  formatASTReportAsJSON,
  formatASTReportAsMarkdown,
  formatASTReportAsText,
  semverDefaultPolicy,
} from '../../src'

function compare(before: string, after: string, filename = 'index.d.ts') {
  const analysis = analyzeChanges(before, after, ts, {
    parseOptions: { filename },
  })
  return createASTComparisonReport(analysis.results)
}

const namespace = (body: string) => `export declare namespace API { ${body} }`

describe('namespace release recommendations', () => {
  it.each([
    [
      'branded class',
      (name: string) =>
        `declare class ${name} { private brand; run(): void; } export { ${name} as Widget };`,
    ],
    [
      'branded class referenced in public signatures',
      (name: string) =>
        `declare class ${name} { private brand; clone(): ${name}; }
         export { ${name} as Widget };
         export declare function create(): ${name};`,
    ],
    [
      'type-only class',
      (name: string) =>
        `declare class ${name} { private brand; run(): void; } export type { ${name} as Widget };`,
    ],
    [
      'unique symbol',
      (name: string) =>
        `declare const ${name}: unique symbol; export { ${name} as key };`,
    ],
    [
      'class with two public names',
      (name: string) =>
        `declare class ${name} { private brand; run(): void; } export { ${name} as Widget, ${name} as Peer };`,
    ],
  ])(
    'ignores the private binding name for a top-level %s export',
    (_name, source) => {
      const report = compare(source('Internal'), source('Renamed'))
      expect(report.releaseType).toBe('none')
      expect(report.changes).toEqual([])
    },
  )

  it.each([
    ['run(): void', 'public run(): void'],
    ['public value: string', 'value: string'],
    ['static open(): void', 'public static open(): void'],
    ['get value(): string', 'public get value(): string'],
    ['constructor()', 'public constructor()'],
  ])('treats %s and %s as the same class member', (before, after) => {
    const source = (member: string) => `export declare class C { ${member}; }`
    expect(compare(source(before), source(after)).changes).toEqual([])
  })

  it('reports explicitly restricted visibility becoming implicit public', () => {
    const report = compare(
      'export declare class C { protected run(): void }',
      'export declare class C { run(): void }',
    )
    expect(report.byReleaseType.major).toMatchObject([
      { path: 'C.run', descriptor: { aspect: 'visibility' } },
    ])
  })

  it.each([
    ['"Good"', 'Good'],
    ["'Good'", 'Good'],
    ["'01'", '"01"'],
    ["'0x1'", '"0x1"'],
    ["'1.0'", '"1.0"'],
  ])('treats %s and %s as the same enum member', (before, after) => {
    const source = (member: string) => `export declare enum E { ${member} = 1 }`
    expect(compare(source(before), source(after)).changes).toEqual([])
  })

  it('compares enum member spellings with nested changes disabled', () => {
    const source = (member: string) => `export declare enum E { ${member} = 1 }`
    const compareEnums = (member: string) =>
      analyzeChanges(source('"Good"'), source(member), ts, {
        diffOptions: { includeNestedChanges: false },
      })
    expect(compareEnums('Good').changes).toEqual([])
    expect(compareEnums('Other').releaseType).toBe('major')
  })

  it('applies the active policy to every changed aspect of a declaration', () => {
    const result = analyzeChanges(
      'export declare abstract class Client<T = string> { get(): T }',
      'export declare class Client<T = number> { get(): T }',
      ts,
      {
        policy: {
          name: 'Require stable class declarations',
          defaultReleaseType: 'none',
          rules: [
            {
              name: 'generic default',
              releaseType: 'minor',
              matches: ({ descriptor }) => descriptor.aspect === 'default-type',
            },
            {
              name: 'abstractness',
              releaseType: 'forbidden',
              matches: ({ descriptor }) => descriptor.aspect === 'abstractness',
            },
          ],
        },
      },
    )
    const report = createASTComparisonReport(result.results)
    expect(report.releaseType).toBe('forbidden')
    expect(report.stats.total).toBe(1)
    expect(report.byReleaseType.forbidden[0]?.descriptor.aspect).toBe(
      'abstractness',
    )
  })

  it.each(['extends', '='])(
    'ignores comments and whitespace inside a generic %s type',
    (operator) => {
      const source = (type: string) =>
        `export declare class Client<T ${operator} ${type}> { get(): T }`
      expect(
        compare(source('{id:string}'), source('{ id: string }')).changes,
      ).toEqual([])
      expect(
        compare(
          source('{ id: string }'),
          source('{ id: /* user ID */ string }'),
        ).changes,
      ).toEqual([])
    },
  )

  it('ignores generic constraint and default formatting in a namespace function', () => {
    const source = (constraint: string, defaultType: string) =>
      namespace(`function get<T extends ${constraint} = ${defaultType}>(): T;`)
    expect(
      compare(
        source('{id:string}', '{id:string}'),
        source('{ id: /* ID */ string }', '{ id: string }'),
      ).changes,
    ).toEqual([])
  })

  it('reports a private namespace member once through its public alias', () => {
    const source = (member: string) => `
      declare namespace Real { class Shape { ${member} } }
      ${namespace('export import Public = Real;')}
    `
    const report = compare(source('run(): void'), source(''))
    expect(report.stats.major).toBe(1)
    expect(report.byReleaseType.major.map(({ path }) => path)).toEqual([
      'API.Public.Shape.run',
    ])
    expect(formatASTReportAsJSON(report).changes.major).toMatchObject([
      { path: 'API.Public.Shape.run' },
    ])
  })

  it('distinguishes shadowed local declarations from public aliases in every format', () => {
    const source = (local: string, exported: string) =>
      namespace(`
      interface Public { run(): ${local} }
      interface Other { run(): ${exported} }
      function get(): Public;
      export { get, Other as Public };
    `)
    const before = source('string', 'boolean')
    const localPaths = compare(
      before,
      source('number', 'boolean'),
    ).byReleaseType.major.map(({ path }) => path)
    expect(localPaths).toHaveLength(1)
    expect(localPaths[0]).not.toBe('API.Public.run')

    const report = compare(before, source('number', 'null'))
    const paths = [...localPaths, 'API.Public.run'].sort()
    expect(report.byReleaseType.major.map(({ path }) => path).sort()).toEqual(
      paths,
    )
    expect(
      formatASTReportAsJSON(report)
        .changes.major.map(({ path }) => path)
        .sort(),
    ).toEqual(paths)
    for (const format of [formatASTReportAsText, formatASTReportAsMarkdown]) {
      const output = format(report)
      for (const path of paths) expect(output).toContain(path)
    }
  })

  it.each([0, 2])(
    'flattens removals and classifies them once at nesting depth %i',
    (maxNestingDepth) => {
      const source = (member: string) => namespace(`class Shape { ${member} }`)
      const result = analyzeChanges(source('run(): void'), source(''), ts, {
        diffOptions: { maxNestingDepth },
      })
      const flattened = flattenChanges(result.changes)
      const removals = flattened.filter(
        ({ descriptor }) => descriptor.action === 'removed',
      )
      expect(removals.map(({ path }) => path)).toEqual(['API.Shape.run'])
      expect(
        determineOverallRelease(classifyChanges(removals, semverDefaultPolicy)),
      ).toBe(result.releaseType)
      expect(
        createASTComparisonReport(
          classifyChanges(flattened, semverDefaultPolicy),
        ).stats.major,
      ).toBe(1)
    },
  )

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

  it.each([
    ['Shape.flag', (body: string) => `export ${body}`],
    ['API.Shape.flag', namespace],
  ])(
    'retains the default release recommendation for optional interface members at %s',
    (path, wrap) => {
      const source = (member: string) =>
        wrap(`interface Shape { id: string; ${member} }`)
      const report = compare(source(''), source('flag?: boolean'))

      expect(report.releaseType).toBe('none')
      expect(
        report.byReleaseType.none
          .filter(({ descriptor }) => descriptor.action === 'added')
          .map((change) => change.path),
      ).toEqual([path])
    },
  )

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

  it('reports the first runtime member and the new namespace value', () => {
    const report = compare(
      namespace('interface Shape {}'),
      namespace('interface Shape {} const value: string'),
    )
    expect(report.releaseType).toBe('major')
    expect(report.byReleaseType.major.map(({ path }) => path)).toEqual(['API'])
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
