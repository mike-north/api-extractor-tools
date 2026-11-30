import { expect, it } from 'vitest'
import * as ts from 'typescript'
import {
  analyzeChanges,
  createASTComparisonReport,
  formatASTReportAsJSON,
  formatASTReportAsMarkdown,
  formatASTReportAsText,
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

const remainingBacktickRuns = Array.from({ length: 79 }, (_, i) =>
  '`'.repeat(i + 2),
).join('x')
const whitespacePrefixes = ['a b', 'a  b']
const whitespaceAliases = whitespacePrefixes.map((prefix) =>
  JSON.stringify(prefix + '`x' + remainingBacktickRuns + '&'),
)

const markdownPathFixtures = [
  {
    name: 'quoted aliases containing backticks and HTML entities',
    declarations: pair((member) =>
      n(
        `class Shape { ${member} } ` +
          'export { Shape as "a`x&", Shape as "a`x&amp;", Shape as "a`x&amp;amp;" };',
      ),
    ),
    consumer: take(
      'new API["a`x&"]().run(); new API["a`x&amp;"]().run(); new API["a`x&amp;amp;"]().run();',
    ),
    diagnostics: [2339, 2339, 2339],
    paths: [
      'API["a`x&"].run',
      'API["a`x&amp;"].run',
      'API["a`x&amp;amp;"].run',
    ],
    spans: [
      '``API["a`x&"].run``',
      '``API["a`x&amp;"].run``',
      '``API["a`x&amp;amp;"].run``',
    ],
  },
  {
    name: 'computed names containing a newline or a space',
    declarations: pair(
      (members) => `export declare class C { ${members} }`,
      '[`a\nb`](): void; [`a b`](): void;',
    ),
    consumer:
      'import { C } from "./api"; new C()["a\\nb"](); new C()["a b"]();',
    diagnostics: [7053, 7053],
    paths: ['C.`a\nb`', 'C.`a b`'],
    spans: ['``"C.`a\\nb`"``', '`` C.`a b` ``'],
  },
  ...[80, 81].map((length) => {
    const aliases = ['&', '&amp;'].map((suffix) =>
      JSON.stringify(`a${'`'.repeat(length)}x${suffix}`),
    )
    const paths = aliases.map((alias) => `API[${alias}].run`)
    return {
      name: `aliases with ${length} consecutive backticks and HTML entities`,
      declarations: pair((member) =>
        n(
          `class Shape { ${member} } export { ${aliases.map((alias) => `Shape as ${alias}`).join(', ')} };`,
        ),
      ),
      consumer: take(
        aliases.map((alias) => `new API[${alias}]().run();`).join(' '),
      ),
      diagnostics: [2339, 2339],
      paths,
      spans: paths.map((path) => '`' + path + '`'),
    }
  }),
  {
    name: 'aliases with different spaces and every supported backtick run',
    declarations: pair((member) =>
      n(
        `class Shape { ${member} } export { ${whitespaceAliases.map((alias) => `Shape as ${alias}`).join(', ')} };`,
      ),
    ),
    consumer: take(
      whitespaceAliases.map((alias) => `new API[${alias}]().run();`).join(' '),
    ),
    diagnostics: [2339, 2339],
    paths: whitespaceAliases.map((alias) => `API[${alias}].run`),
    spans: whitespacePrefixes.map(
      (prefix) =>
        '`API["' + prefix + '`&#96;`x' + remainingBacktickRuns + '&"].run`',
    ),
  },
  {
    name: 'computed names containing a Markdown fence',
    declarations: pair(
      (members) => `export declare class C { ${members} }`,
      '[`a\n~~~\nb`](): void; [`a ~~~ b`](): void;',
    ),
    consumer:
      'import { C } from "./api"; new C()["a\\n~~~\\nb"](); new C()["a ~~~ b"]();',
    diagnostics: [7053, 7053],
    paths: ['C.`a\n~~~\nb`', 'C.`a ~~~ b`'],
    spans: ['``"C.`a\\n~~~\\nb`"``', '`` C.`a ~~~ b` ``'],
  },
]

it.each(markdownPathFixtures)(
  'keeps breaking paths distinct in Markdown for $name',
  ({ declarations: [before, after], consumer, diagnostics, paths, spans }) => {
    expect(consumerErrors(before!, consumer, 'index.d.ts')).toEqual([])
    expect(consumerErrors(after!, consumer, 'index.d.ts')).toEqual(diagnostics)

    const result = analyzeChanges(before!, after!, ts)
    expect(result.releaseType).toBe('major')
    const report = createASTComparisonReport(result.results)
    expect(
      formatASTReportAsJSON(report).changes.major.map(({ path }) => path),
    ).toEqual(paths)
    const text = formatASTReportAsText(report, { useColors: false })
    const markdown = formatASTReportAsMarkdown(report)
    expect(markdown).not.toMatch(/^\s*(?:~{3,}|`{3,})/m)
    for (const [index, path] of paths.entries()) {
      expect(text).toContain(`[MAJOR] method: ${path}`)
      expect(markdown).toContain(`**[MAJOR]** ${spans[index]} (method)`)
    }
  },
)

it('prints the removed quoted alias as a copyable public path', () => {
  const removedAlias = JSON.stringify('a``x&\nb')
  const survivingAlias = JSON.stringify('a``x&\\nb')
  const removed = `API[${removedAlias}]`
  const surviving = `API[${survivingAlias}]`
  const source = (includeRemoved: boolean) =>
    n(
      'const left: "line break"; const right: "literal backslash"; export { ' +
        (includeRemoved ? `left as ${removedAlias}, ` : '') +
        `right as ${survivingAlias} };`,
    )
  const before = source(true)
  const after = source(false)
  const result = analyzeChanges(before, after, ts)
  const report = createASTComparisonReport(result.results)

  expect(result.releaseType).toBe('major')
  expect(
    formatASTReportAsJSON(report).changes.major.map(({ path }) => path),
  ).toEqual([removed])
  const markdown = formatASTReportAsMarkdown(report)
  const path = markdown.match(
    /\*\*\[MAJOR\]\*\* (`{1,80})(.+?)\1 \(variable\)/,
  )?.[2]
  const consumer = take(`const value: "line break" = ${path}`)
  expect(path).toBe(removed)
  expect(consumerErrors(before, consumer, 'index.d.ts')).toEqual([])
  expect(consumerErrors(after, consumer, 'index.d.ts')).toEqual([7053])
  expect(
    consumerErrors(
      after,
      take(`const value: "literal backslash" = ${surviving}`),
      'index.d.ts',
    ),
  ).toEqual([])
})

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
