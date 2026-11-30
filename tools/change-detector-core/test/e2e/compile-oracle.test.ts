import { expect, it } from 'vitest'
import * as ts from 'typescript'
import {
  analyzeChanges,
  createASTComparisonReport,
  formatASTReportAsJSON,
} from '../../src'

type Fixture = [
  name: string,
  declarations: string[],
  consumer: string,
  filename?: string,
]

const n = (body: string) => `export declare namespace API { ${body} }`
const s = (body: string) => `export namespace API { ${body} }`
const pair = (
  source: (member: string) => string,
  before = 'run(): void',
  after = '',
) => [source(before), source(after)]
const shape = (member: string) => `interface Shape { ${member} }`
const take = (consumer: string) => `import { API } from './api'; ${consumer}`

const fixtures: Fixture[] = [
  [
    'a private rename rebinds a public typeof reference',
    [
      'declare class Internal { private brand; } export { Internal as Widget }; export declare const factory: typeof Internal;',
      'declare class Renamed { private brand; } declare class Internal { private brand; } export { Renamed as Widget }; export declare const factory: typeof Internal;',
    ],
    'import { Widget, factory } from "./api"; const C: typeof Widget = factory',
  ],
  [
    'renaming swaps two private classes behind public aliases',
    [
      'declare class First { private first; } declare class Second { private second; } declare function make(): First; export { First as Widget, Second as Peer, make };',
      'declare class Second { private first; } declare class First { private second; } declare function make(): First; export { Second as Widget, First as Peer, make };',
    ],
    'import { Widget, make } from "./api"; const value: Widget = make()',
  ],
  [
    'a private rename rebinds a public reference to a same-shaped declaration',
    [
      'declare class Internal { private brand; } export { Internal as Widget }; export declare function make(): Internal;',
      'declare class Renamed { private brand; } declare class Internal { private brand; } export { Renamed as Widget }; export declare function make(): Internal;',
    ],
    'import { Widget, make } from "./api"; const value: Widget = make()',
  ],
  [
    'a private field type change is exposed through a public member',
    [
      'export declare class First { private first; } export declare class Second { private second; } export declare class Box { private value: First; get(): typeof this.value; }',
      'export declare class First { private first; } export declare class Second { private second; } export declare class Box { private value: Second; get(): typeof this.value; }',
    ],
    'import { Box, First } from "./api"; const value: First = new Box().get()',
  ],
  [
    'an export list alias retargets a private class',
    [
      'declare class First { private first; } declare class Second { private second; } export { First as Widget, First as Peer };',
      'declare class First { private first; } declare class Second { private second; } export { Second as Widget, First as Peer };',
    ],
    'import { Widget, Peer } from "./api"; const value: Widget = new Peer()',
  ],
  [
    'an export assignment namespace alias retargets a private class',
    [
      'declare class First { private first; } declare class Second { private second; } declare namespace API { export { First as Widget, First as Peer }; } export = API;',
      'declare class First { private first; } declare class Second { private second; } declare namespace API { export { Second as Widget, First as Peer }; } export = API;',
    ],
    'import API = require("./api"); const value: API.Widget = new API.Peer()',
  ],
  [
    'abstract class with a changed generic default',
    pair(
      (declaration) => `export declare ${declaration} { get(): T }`,
      'class Client<T = string>',
      'abstract class Client<T = number>',
    ),
    'import { Client } from "./api"; const value = new Client<string>().get()',
  ],
  [
    'first runtime namespace member changes exhaustive module keys',
    pair(
      (member) =>
        `export declare const stable: string; ${n(`interface Shape {} ${member}`)}`,
      '',
      'const extra: string;',
    ),
    'const labels: Record<keyof typeof import("./api"), string> = { stable: "Stable" }',
  ],
  [
    'field replaces a getter with an accessor override',
    pair(
      (member) => n(`class C { ${member} }`),
      'get value(): string',
      'value: string',
    ),
    take(
      'class Derived extends API.C { override get value(): string { return "" } }',
    ),
  ],
  [
    'getter replaces a field with a property override',
    pair(
      (member) => n(`class C { ${member} }`),
      'value: string',
      'get value(): string',
    ),
    take('class Derived extends API.C { override value = "" }'),
  ],
  [
    'public alias switches between unique symbols',
    pair(
      (target) =>
        n(
          `const a: unique symbol; const b: unique symbol; export { a, b, ${target} as key };`,
        ),
      'a',
      'b',
    ),
    take('const value: typeof API.a = API.key'),
  ],
  [
    'public alias switches between classes with private brands',
    pair(
      (target) =>
        n(
          `class A { private brand; } class B { private brand; } function make(): A; export { A, B, make, ${target} as Client };`,
        ),
      'A',
      'B',
    ),
    take('const client: API.Client = API.make()'),
  ],
  [
    'public alias switches away from a class with a private brand',
    pair(
      (target) =>
        n(
          `class A { private brand; } class B {} export { A, B, ${target} as Client };`,
        ),
      'A',
      'B',
    ),
    take('const client: API.A = new API.Client()'),
  ],
  [
    'generic constraint changes its required property type',
    pair(
      (type) =>
        `export declare class Client<T extends { id: ${type} }> { get(): T }`,
      'string',
      'number',
    ),
    'import { Client } from "./api"; new Client<{ id: string }>()',
  ],
  [
    'protected member removal',
    pair((m) => n(`class Client { ${m} }`), 'protected run(): void'),
    take('class C extends API.Client { go() { this.run() } }'),
  ],
  [
    'first required interface method',
    pair((m) => n(shape(m)), '', 'run(): void'),
    take('const shape: API.Shape = {}'),
  ],
  [
    'first required interface property',
    pair((m) => n(shape(m)), '', 'value: string'),
    take('const shape: API.Shape = {}'),
  ],
  [
    'namespace export list alias',
    pair((m) =>
      n(`namespace Local { export ${shape(m)} } export { Local as Public };`),
    ),
    take('declare const shape: API.Public.Shape; shape.run()'),
  ],
  [
    'namespace export import alias',
    pair((m) =>
      n(
        `namespace Local { ${shape(m)} } export import Public = Local; export {};`,
      ),
    ),
    take('declare const shape: API.Public.Shape; shape.run()'),
  ],
  [
    'private return interface',
    pair((m) =>
      n(`interface Hidden { ${m} } function get(): Hidden; export { get };`),
    ),
    take('API.get().run()'),
  ],
  [
    'required call signature',
    pair(shape, '', '(): void').map((source) => `export ${source}`),
    'import { Shape } from "./api"; const shape: Shape = {}',
  ],
  [
    'required construct signature',
    pair(shape, '', 'new(): object').map((source) => `export ${source}`),
    'import { Shape } from "./api"; const shape: Shape = {}',
  ],
  [
    'required index signature',
    pair(shape, '', '[key: string]: string').map(
      (source) => `export ${source}`,
    ),
    'import { Shape } from "./api"; class Existing implements Shape {}',
  ],
  [
    'removed export still named in a signature',
    pair(
      (exports) =>
        n(
          `interface Local { run(): void } function get(): Local; export { get ${exports} };`,
        ),
      ', Local',
    ),
    take('const x: API.Local = API.get()'),
  ],
  [
    'type-only export replaces a value export',
    pair(
      (modifier) =>
        n(`class Local { run(): void } export ${modifier}{ Local as Public };`),
      '',
      'type ',
    ),
    take('new API.Public()'),
  ],
  [
    'private interface shares a name with a public alias',
    pair((m) =>
      n(
        `interface Public { ${m} } interface Other { kind: string } function get(): Public; export { get, Other as Public };`,
      ),
    ),
    take('API.get().run()'),
  ],
  [
    'signature uses an unexported sibling namespace',
    pair(
      (m) =>
        `declare namespace Hidden { ${shape(m)} } ` +
        n('function get(): Hidden.Shape;'),
    ),
    take('API.get().run()'),
  ],
  [
    'private interface in an inferred return',
    pair((m) =>
      s(
        `interface Hidden { ${m} } export function get() { return {} as Hidden }`,
      ),
    ),
    take('API.get().run()'),
    'index.ts',
  ],
  [
    'implicit const enum values change on reorder',
    pair((m) => n(`const enum E { ${m} }`), 'A, B', 'B, A'),
    take('const first: 0 = API.E.A'),
  ],
  ...['API.Inner.Shape', 'API["Inner.Shape"]'].map(
    (access): Fixture => [
      `member removal through ${access}`,
      pair((m) =>
        n(
          `namespace Real { class Shape { ${m} } } import Member = Real.Shape; export { Real as Inner, Member as "Inner.Shape" };`,
        ),
      ),
      take(`new ${access}().run()`),
    ],
  ),
  [
    'inferred direct function return',
    pair((m) => s(`export function get() { return { ${m} } }`), 'run() {}'),
    take('API.get().run()'),
    'index.ts',
  ],
  [
    'inferred direct exported variable',
    pair((m) => s(`export const val = { ${m} }`), 'run() {}'),
    take('API.val.run()'),
    'index.ts',
  ],
  [
    'inferred nested class property',
    pair((m) => s(`export class Client { value = { ${m} } }`), 'run() {}'),
    take('new API.Client().value.run()'),
    'index.ts',
  ],
  [
    'inferred nested class method',
    pair(
      (m) => s(`export class Client { get() { return { ${m} } } }`),
      'run() {}',
    ),
    take('new API.Client().get().run()'),
    'index.ts',
  ],
  [
    'inferred namespace type via class instance',
    pair(
      (m) =>
        s(
          `class Hidden { ${m} } export function get() { return new Hidden() }`,
        ),
      'run() {}',
    ),
    take('API.get().run()'),
    'index.ts',
  ],
  [
    'inferred namespace type via anonymous object property',
    pair((m) =>
      s(
        `interface Hidden { ${m} } export function get() { return { x: {} as Hidden } }`,
      ),
    ),
    take('API.get().x.run()'),
    'index.ts',
  ],
  [
    'inferred function returned as named local function',
    pair((m) =>
      s(
        `interface Hidden { ${m} } function local(): Hidden { return {} as Hidden } export function get() { return local }`,
      ),
    ),
    take('API.get()().run()'),
    'index.ts',
  ],
  [
    'inferred class expression extends local via qualified access',
    pair(
      (m) =>
        s(
          `namespace Hidden { export class Base { ${m} } } export const Client = class extends Hidden.Base {};`,
        ),
      'run() {}',
    ),
    take('new API.Client().run()'),
    'index.ts',
  ],
  [
    'inferred assignment from private generic type',
    pair((m) =>
      s(
        `interface Hidden { ${m} } class Container<T> { constructor(public value: T) {} } export function get() { return new Container({} as Hidden) }`,
      ),
    ),
    take('API.get().value.run()'),
    'index.ts',
  ],
  [
    'namespace constrains public function through a transitive annotation',
    pair((m) =>
      n(
        `interface Hidden { ${m} } interface Wrapper { value: Hidden } function get(): Wrapper; export { get };`,
      ),
    ),
    take('API.get().value.run()'),
  ],
  [
    'signature dependency in a sibling nested namespace',
    pair((m) =>
      s(
        `namespace Hidden { export interface Shape { ${m} } } export namespace Public { export function get(): Hidden.Shape { return {} as Hidden.Shape } }`,
      ),
    ),
    take('API.Public.get().run()'),
    'index.ts',
  ],
  [
    'top-level exported function exposes a private shape in a private namespace',
    pair(
      (m) =>
        `declare namespace Hidden { ${shape(m)} } export declare function get(): Hidden.Shape;`,
    ),
    'import {get} from "./api"; get().run()',
  ],
  [
    'class parameter property removed',
    pair(
      (m) => s(`export class Client { constructor(${m} value: string) {} }`),
      'public',
    ),
    take('new API.Client("").value'),
    'index.ts',
  ],
  [
    'protected class parameter property removed',
    pair(
      (m) => s(`export class Client { constructor(${m} value: string) {} }`),
      'protected',
    ),
    take('class C extends API.Client { go() { return this.value } }'),
    'index.ts',
  ],
  [
    'named default exported before its local namespace',
    pair(
      (m) =>
        `export default API; declare namespace API { interface Inner { ${m} } }`,
    ),
    'import API from "./api"; declare const x: API.Inner; x.run()',
  ],
  [
    'top-level import-equals alias becomes a type-only export',
    pair(
      (m) =>
        `declare namespace Local { class Shape {run(): void} } import API = Local; export ${m}{ API };`,
      '',
      'type ',
    ),
    take('new API.Shape().run()'),
  ],
  [
    'nested import-equals alias becomes a type-only export',
    pair(
      (m) =>
        n(
          `namespace Local { class Shape {run(): void} } import Public = Local; export { ${m}Public };`,
        ),
      '',
      'type ',
    ),
    take('new API.Public.Shape().run()'),
  ],
  [
    'top-level alias only exported via export import',
    pair(
      (m) =>
        `declare namespace Local { ${shape(m)} } export import API = Local;`,
    ),
    take('declare const x: API.Shape; x.run()'),
  ],
  [
    'top-level type-only namespace alias',
    pair(
      (m) =>
        `declare namespace Local { class Shape {run(): void} } export ${m}{ Local as API };`,
      '',
      'type ',
    ),
    take('new API.Shape().run()'),
  ],
  [
    'nested typeof containing a value returning a hidden type',
    pair((m) =>
      n(
        `namespace Hidden { interface Shape { ${m} } function get(): Shape; export { get }; } function open(): typeof Hidden; export { open };`,
      ),
    ),
    take('API.open().get().run()'),
  ],
  [
    'type-only downgrade of an ambient class also used in typeof',
    pair(
      (m) =>
        n(
          `class Local { run(): void } function get(): typeof Local; export { get }; export ${m}{ Local as Public };`,
        ),
      '',
      'type ',
    ),
    take('new API.Public()'),
  ],
  [
    'namespace-scoped enum member through qualified type query',
    pair(
      (m) =>
        n(
          `enum Hidden { A = ${m} } function get(): typeof Hidden.A; export { get };`,
        ),
      '1',
      '2',
    ),
    take('const old: 1 = API.get()'),
  ],
  [
    'namespace-scoped unique symbol via computed public property',
    pair((m) =>
      n(
        `const key: unique symbol; interface Hidden { ${m} } interface Shape { [key]: Hidden } export { Shape, key };`,
      ),
    ),
    take('declare const x: API.Shape; x[API.key].run()'),
  ],
  [
    'class merged with a namespace loses a member',
    pair((m) =>
      n(`class Shape { ${m} } namespace Shape { const version: string }`),
    ),
    take('new API.Shape().run()'),
  ],
  [
    'enum merged with a namespace changes member value',
    pair(
      (m) => n(`enum E { A = ${m} } namespace E { const marker: string }`),
      '1',
      '2',
    ),
    take('const first: 1 = API.E.A'),
  ],
  [
    'hidden enum reorders implicit values exposed via a qualified typeof',
    pair(
      (m) =>
        s(
          `enum Hidden { ${m} } export function get(): typeof Hidden.A { return Hidden.A }`,
        ),
      'A, B',
      'B, A',
    ),
    take('const first: 0 = API.get()'),
    'index.ts',
  ],
  [
    'hidden static method exposed via a qualified typeof',
    pair(
      (m) =>
        n(
          `class Hidden { static factory(): { ${m} } } function get(): typeof Hidden.factory; export { get };`,
        ),
      'run(): void;',
    ),
    take('API.get()().run()'),
  ],
  [
    'hidden object property exposed via a qualified typeof',
    pair(
      (m) =>
        n(
          `const hidden: { box: { ${m} } }; function get(): typeof hidden.box; export { get };`,
        ),
      'run(): void;',
    ),
    take('API.get().run()'),
  ],
  [
    'private interface via an inferred function constraint',
    pair(
      (m) =>
        s(
          `interface Hidden { ${m} } export const get = <T extends Hidden>(value: T) => value;`,
        ),
      '',
      'run(): void',
    ),
    take('API.get({})'),
    'index.ts',
  ],
  [
    'class getter changes into a method',
    pair((m) => n(`class Shape { ${m} value(): string; }`), 'get', ''),
    take('const value: string = new API.Shape().value'),
  ],
  [
    'class parameter property is removed in otherwise unchanged emitted declarations',
    pair(
      (m) => n(`class Shape { ${m} constructor(value: string); }`),
      'protected value: string;',
    ),
    take('class C extends API.Shape { read() { return this.value } }'),
  ],
  [
    'public nested enum becomes const without a child edit',
    pair((m) => n(`${m} enum E { A, B }`), '', 'const'),
    take('const v = API.E'),
  ],
  [
    'a class becomes an interface with the same members',
    pair((kind) => n(`${kind} Client { run(): void }`), 'class', 'interface'),
    take('new API.Client().run()'),
  ],
  [
    'an interface loses its inherited member',
    pair(
      (base) => n(`interface Base<T> { value: T } interface Shape ${base} {}`),
      'extends Base<string>',
    ),
    take('declare const shape: API.Shape; const value: string = shape.value'),
  ],
  [
    'declared namespace members become local to the namespace',
    pair(
      (modifier) => `export ${modifier}namespace API { interface Shape {} }`,
      'declare ',
    ),
    take('const shape: API.Shape = {}'),
    'index.ts',
  ],
  [
    'a class tightens its type parameter constraint',
    pair(
      (constraint) => n(`class Box<T ${constraint}> { value: T }`),
      '',
      'extends string',
    ),
    take('declare const box: API.Box<number>;'),
  ],
  [
    'member removal below the default nesting limit',
    pair((m) =>
      n(
        Array.from({ length: 10 }, (_, i) => `namespace N${i} {`).join(' ') +
          shape(m) +
          '}'.repeat(10),
      ),
    ),
    take(
      'declare const x: API.' +
        Array.from({ length: 10 }, (_, i) => `N${i}`).join('.') +
        '.Shape; x.run()',
    ),
  ],
  [
    'literal content changes in an interface constraint',
    pair(
      (literal) => n('interface Shape<T extends ' + literal + '> { value: T }'),
      '`x${number}end/*tag*/word`',
      '`x${number}end word`',
    ),
    take('declare const x: API.Shape<"x1end/*tag*/word">;'),
  ],
  [
    'literal content changes in a class base type',
    pair(
      (literal) =>
        n(
          'class Base<T> { value: T } class Shape extends Base<' +
            literal +
            '> {}',
        ),
      '`x${number}end/*tag*/word`',
      '`x${number}end word`',
    ),
    take('new API.Shape().value = "x1end/*tag*/word"'),
  ],
  [
    'nested namespace dependency in a top-level type alias using typeof',
    pair(
      (m) =>
        `declare namespace Hidden { const val: { ${m} } } export type Public = typeof Hidden.val;`,
    ),
    'import { Public } from "./api"; declare const x: Public; x.run()',
  ],
  [
    'a valid namespace export removed with the root runtime namespace erased',
    pair((m) => n('interface Shape {} ' + m), 'const x: string;'),
    take('const x: string = API.x'),
  ],
  [
    'spaces in a literal type carry meaning',
    pair((m) => n(shape(`value: "${m}"`)), 'a  b', 'a b'),
    take('const shape: API.Shape = { value: "a  b" }'),
  ],
]

const compatibleFixtures: Fixture[] = [
  [
    'a private class binding is renamed behind a stable export',
    [
      'declare class Local { private brand; clone(): Local; run(): void; } export { Local as Widget };',
      'declare class Renamed { private brand; clone(): Renamed; public run(): void; } export { Renamed as Widget };',
    ],
    'import { Widget } from "./api"; const value: Widget = new Widget().clone(); value.run()',
  ],
  [
    'an exported class private field changes type',
    [
      'export declare class Widget { private value: string; run(): void; }',
      'export declare class Widget { private value: number; run(): void; }',
    ],
    'import { Widget } from "./api"; new Widget().run()',
  ],
  [
    'an unreachable namespace const changes with identical declarations',
    [
      'export namespace API { const hidden = "before"; export interface Widget { run(): void } }',
      'export namespace API { const hidden = 123; export interface Widget { run(): void } }',
    ],
    'import { API } from "./api"; declare const value: API.Widget; value.run()',
    'index.ts',
  ],
]

const compilerOptions: ts.CompilerOptions = {
  strict: true,
  target: ts.ScriptTarget.ESNext,
  module: ts.ModuleKind.Node16,
  types: [],
  lib: ['lib.es5.d.ts'],
}
const host = ts.createCompilerHost(compilerOptions)
const libraryFiles = new Map<string, ts.SourceFile>()

function compile(sources: Record<string, string>, emitDeclaration = false) {
  const files = new Map(
    Object.entries(sources).map(([name, source]) => [
      `/fixtures/${name}`,
      ts.createSourceFile(`/fixtures/${name}`, source, ts.ScriptTarget.ESNext),
    ]),
  )
  const program = ts.createProgram(
    [...files.keys()],
    {
      ...compilerOptions,
      declaration: emitDeclaration,
      emitDeclarationOnly: emitDeclaration,
      noEmit: !emitDeclaration,
    },
    {
      ...host,
      directoryExists: (path) =>
        path === '/fixtures' || host.directoryExists?.(path) === true,
      fileExists: (path) => files.has(path) || host.fileExists(path),
      getSourceFile(path, languageVersion) {
        const existing = files.get(path) ?? libraryFiles.get(path)
        if (existing) return existing
        const library = host.getSourceFile(path, languageVersion)
        if (library) libraryFiles.set(path, library)
        return library
      },
    },
  )
  return program
}

function consumerErrors(source: string, consumer: string, filename: string) {
  let declarations = source
  if (filename === 'index.ts') {
    const program = compile({ 'api.ts': source }, true)
    const emit = program.emit(undefined, (_, text) => {
      declarations = text
    })
    expect(emit.emitSkipped).toBe(false)
    expect(declarations).not.toBe(source)
  }
  const program = compile({ 'api.d.ts': declarations, 'consumer.ts': consumer })
  const consumerFile = program.getSourceFile('/fixtures/consumer.ts')!
  const diagnostics = ts.getPreEmitDiagnostics(program)
  expect(
    diagnostics
      .filter(({ file }) => file !== consumerFile)
      .map(({ code, messageText }) => [
        code,
        ts.flattenDiagnosticMessageText(messageText, '\n'),
      ]),
  ).toEqual([])
  return diagnostics
    .filter(({ file }) => file === consumerFile)
    .map(({ code }) => code)
}

it.each(fixtures)(
  '%s recommends a major release when the consumer stops compiling',
  (_, [before, after], consumer, filename = 'index.d.ts') => {
    expect(consumerErrors(before!, consumer, filename)).toEqual([])
    expect(consumerErrors(after!, consumer, filename)).not.toEqual([])
    const result = analyzeChanges(before!, after!, ts, {
      parseOptions: { filename },
    })
    expect(['major', 'forbidden']).toContain(result.releaseType)
  },
)

it.each(compatibleFixtures)(
  '%s recommends no release when consumers compile against both versions',
  (_, [before, after], consumer, filename = 'index.d.ts') => {
    expect(consumerErrors(before!, consumer, filename)).toEqual([])
    expect(consumerErrors(after!, consumer, filename)).toEqual([])
    const result = analyzeChanges(before!, after!, ts, {
      parseOptions: { filename },
    })
    expect(result.releaseType).toBe('none')
  },
)

it('reports a deep break on the deepest compared ancestor', () => {
  const [before, after] = pair((member) =>
    n(
      Array.from({ length: 10 }, (_, i) => `namespace N${i} {`).join(' ') +
        shape(member) +
        '}'.repeat(10),
    ),
  )
  const analysis = analyzeChanges(before!, after!, ts)
  const report = createASTComparisonReport(analysis.results)
  expect(report.byReleaseType.major.map(({ path }) => path)).toEqual([
    'API.N0.N1.N2.N3.N4.N5.N6.N7.N8.N9.Shape.run',
  ])
  expect(formatASTReportAsJSON(report).changes.major).toMatchObject([
    { path: 'API.N0.N1.N2.N3.N4.N5.N6.N7.N8.N9' },
  ])

  const custom = analyzeChanges(before!, after!, ts, {
    policy: {
      name: 'preserve methods',
      defaultReleaseType: 'none',
      rules: [
        {
          name: 'method removals',
          releaseType: 'forbidden',
          matches: (change) =>
            change.descriptor.action === 'removed' &&
            change.path.endsWith('.run'),
        },
      ],
    },
  })
  expect(custom.releaseType).toBe('forbidden')
  const customReport = createASTComparisonReport(custom.results)
  expect(customReport.byReleaseType.forbidden.map(({ path }) => path)).toEqual([
    'API.N0.N1.N2.N3.N4.N5.N6.N7.N8.N9.Shape.run',
  ])
  expect(formatASTReportAsJSON(customReport).changes.forbidden).toMatchObject([
    { path: 'API.N0.N1.N2.N3.N4.N5.N6.N7.N8.N9' },
  ])
})
