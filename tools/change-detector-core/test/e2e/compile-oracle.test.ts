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

const runOverloads = (declaration: (parameter: string) => string) =>
  pair(
    (overloads) => `${overloads} ${declaration('n: number')}`,
    declaration('s: string'),
  )

const client = (members: string) => `export declare class Client { ${members} }`
const importClient = 'import { Client } from "./api"; '
const importRun = 'import { run } from "./api"; '
const duplicateOverload = (declare: (parameter: string) => string) =>
  pair(
    (duplicate) =>
      `${declare('s: string')} ${declare('n: number')} ${duplicate}`,
    declare('n: number'),
  )
const inferThreeArgs = (signature: string, constructor = '') =>
  `type Args<T> = T extends { ${constructor}(x: infer A): ${signature}; ${constructor}(x: infer B): ${signature}; ${constructor}(x: infer C): ${signature} } ? [A, B, C] : never; `
const signatureConsumer = (expression: string) =>
  `${inferThreeArgs('void')} const args: Args<typeof ${expression}> = ["", 1, 2];`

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
    'same-name private instance field does not hide protected static method removal',
    pair(
      (member) => `export declare class Client { ${member} private run; }`,
      'protected static run(): void;',
    ),
    'import { Client } from "./api"; class C extends Client { static go() { this.run() } }',
  ],
  [
    'same-name static method does not hide instance method removal',
    pair(
      (member) =>
        `export declare class Client { ${member} static run(): void; }`,
      'run(): void;',
    ),
    'import { Client } from "./api"; new Client().run()',
  ],
  [
    'same-name interface method loses its first overload',
    runOverloads((parameter) => `run(${parameter}): void;`).map(
      (members) => `export ${shape(members)}`,
    ),
    'import { Shape } from "./api"; declare const shape: Shape; shape.run("x")',
  ],
  [
    'same-name class method loses its first overload',
    runOverloads((parameter) => `run(${parameter}): void;`).map(
      (members) => `export declare class Client { ${members} }`,
    ),
    'import { Client } from "./api"; new Client().run("x")',
  ],
  [
    'same-name class method loses an overload with the implementation intact',
    runOverloads((parameter) => `run(${parameter}): void;`).map(
      (members) =>
        `export class Client { ${members} run(value: string | number): void {} }`,
    ),
    'import { Client } from "./api"; new Client().run("x")',
    'index.ts',
  ],
  [
    'same-name class constructor loses its first overload',
    runOverloads((parameter) => `constructor(${parameter});`).map(
      (members) => `export declare class Client { ${members} }`,
    ),
    'import { Client } from "./api"; new Client("x")',
  ],
  [
    'same-name interface call signature loses its first overload',
    runOverloads((parameter) => `(${parameter}): void;`).map(
      (members) => `export ${shape(members)}`,
    ),
    'import { Shape } from "./api"; declare const shape: Shape; shape("x")',
  ],
  [
    'same-name interface construct signature loses its first overload',
    runOverloads((parameter) => `new (${parameter}): object;`).map(
      (members) => `export ${shape(members)}`,
    ),
    'import { Shape } from "./api"; declare const Shape: Shape; new Shape("x")',
  ],
  [
    'same-name class method loses a const type parameter overload',
    pair(
      (overload) =>
        `export declare class Client { ${overload} run<T extends readonly string[]>(s: T): T; }`,
      'run<const T extends readonly string[]>(s: T): T;',
    ),
    'import { Client } from "./api"; const result = new Client().run(["x"]); const tuple: readonly ["x"] = result',
  ],
  [
    'same-name interface method loses a destructured parameter overload',
    pair(
      (overload) =>
        `export interface Shape { ${overload} run({ value }: { value: number }): void; }`,
      'run({ value }: { value: string }): void;',
    ),
    'import { Shape } from "./api"; declare const shape: Shape; shape.run({ value: "x" })',
  ],
  [
    'same-name interface method loses an explicit this parameter overload',
    pair(
      (overload) =>
        `export interface Shape { ${overload} run(self: Shape, value: string): void; }`,
      'run(this: Shape, value: string): void;',
    ),
    'import { Shape } from "./api"; declare const shape: Shape; shape.run("x")',
  ],
  [
    'same-name exported function loses its first overload',
    runOverloads(
      (parameter) => `export declare function run(${parameter}): void;`,
    ),
    'import { run } from "./api"; run("x")',
  ],
  [
    'same-name nested function loses its first overload',
    runOverloads((parameter) => `function run(${parameter}): void;`).map(n),
    take('API.run("x")'),
  ],
  [
    'same-name static addition conflicts with a subclass static method',
    pair(
      (member) => client(`run(): void; ${member}`),
      '',
      'static run(): string;',
    ),
    importClient +
      'class Derived extends Client { static run(): number { return 1 } }',
  ],
  [
    'same-name static addition before the instance member conflicts with a subclass',
    pair(
      (member) => client(`${member} run(): void;`),
      '',
      'static run(): string;',
    ),
    importClient +
      'class Derived extends Client { static run(): number { return 1 } }',
  ],
  [
    'same-name instance addition conflicts with a subclass instance method',
    pair(
      (member) => client(`static run(): void; ${member}`),
      '',
      'run(): string;',
    ),
    importClient +
      'class Derived extends Client { run(): number { return 1 } }',
  ],
  ...[false, true].map(
    (asserts): Fixture => [
      `overload ${asserts ? 'assertion' : 'predicate'} changes the narrowed parameter position`,
      pair(
        (parameters) =>
          `export declare function run(${parameters}): ${asserts ? 'asserts ' : ''}a is string; export declare function run(n: number): void;`,
        'a: unknown, b: unknown',
        'c: unknown, a: unknown',
      ),
      importRun +
        'declare let x: unknown, y: unknown; ' +
        (asserts
          ? 'run(x, y); x.toUpperCase();'
          : 'if (run(x, y)) x.toUpperCase();'),
    ],
  ),
  [
    'duplicate function overload removal changes conditional inference',
    duplicateOverload((p) => `export declare function run(${p}): void;`),
    importRun + signatureConsumer('run'),
  ],
  ...(
    [
      [
        'interface methods',
        (body: string) => `export interface Client { ${body} }`,
        importClient,
        'Client',
      ],
      ['class methods', client, importClient, 'Client'],
      [
        'nested class methods',
        (body: string) => n(`class Client { ${body} }`),
        take(''),
        'API.Client',
      ],
    ] as const
  ).map(
    ([label, declaration, imports, type]): Fixture => [
      `duplicate overload removal changes conditional inference for ${label}`,
      duplicateOverload((p) => `run(${p}): void;`).map(declaration),
      `${imports} declare const cli: ${type}; ${signatureConsumer('cli.run')}`,
    ],
  ),
  [
    'duplicate constructor overload removal changes conditional inference',
    duplicateOverload((p) => `constructor(${p});`).map(client),
    importClient +
      inferThreeArgs('Client', 'new ') +
      'const args: Args<typeof Client> = ["", 1, 2];',
  ],
  [
    'function overload changes an implicit any return to void',
    pair(
      (annotation) =>
        `export function run(n: number)${annotation}; export function run(s: string): void; export function run(arg: string | number): any {}`,
      '',
      ': void',
    ),
    importRun + 'const result: string = run(1);',
    'index.ts',
  ],
  [
    'method overload changes an implicit any return to void',
    pair(
      (annotation) =>
        `export class Client { run(n: number)${annotation}; run(s: string): void; run(arg: string | number): any {} }`,
      '',
      ': void',
    ),
    importClient + 'const result: string = new Client().run(1);',
    'index.ts',
  ],
  ...['', 'static '].map(
    (modifier): Fixture => [
      `computed symbol removal beside an ordinary ${modifier}method`,
      pair(
        (member) =>
          `export declare const run: unique symbol; ${client(`${member} ${modifier}run(): void;`)}`,
        `${modifier}[run](): void;`,
      ),
      'import { Client, run } from "./api"; ' +
        (modifier ? 'Client' : 'new Client()') +
        '[run]();',
    ],
  ),
  [
    'computed symbol method does not hide an ordinary method removal',
    pair(
      (member) =>
        `export declare const run: unique symbol; ${client(`${member} [run](): void;`)}`,
      'run(): void;',
    ),
    importClient + 'new Client().run();',
  ],
  [
    'computed literal with a different value does not share the identifier key',
    pair(
      (member) =>
        `declare const run: "other"; ${client(`${member} run(): void;`)}`,
      '[run](): void;',
    ),
    importClient + 'new Client().other();',
  ],
  [
    'a large overload list loses its first signature',
    pair(
      (member) =>
        `export interface Client { ${member} ${Array.from({ length: 1500 }, (_, i) => `run(n: ${i}): void;`).join(' ')} }`,
      'run(s: string): void;',
    ),
    importClient + 'declare const cli: Client; cli.run("x");',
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
  // Compiling large fixtures (such as the 1,500-overload list) is slow under
  // coverage instrumentation, so the table gets more than the 5 s default.
  30_000,
)

it.each([
  [
    'interface methods',
    (first: string, second: string) =>
      `export interface API { run(${first}): void; run(${second}): void; }`,
    'import { API } from "./api"; declare const api: API; const args: Parameters<typeof api.run> = [1]',
  ],
  [
    'class methods',
    (first: string, second: string) =>
      `export declare class API { run(${first}): void; run(${second}): void; }`,
    'import { API } from "./api"; const api = new API(); const args: Parameters<typeof api.run> = [1]',
  ],
  [
    'exported functions',
    (first: string, second: string) =>
      `export declare function run(${first}): void; export declare function run(${second}): void;`,
    'import { run } from "./api"; const args: Parameters<typeof run> = [1]',
  ],
  [
    'named default-exported functions',
    (first: string, second: string) =>
      `export default function run(${first}): void; export default function run(${second}): void;`,
    'import run from "./api"; const args: Parameters<typeof run> = [1]',
  ],
] as const)(
  'reordered overloads break a Parameters consumer of %s',
  (_, source, consumer) => {
    const before = source('s: string', 'n: number')
    const after = source('n: number', 's: string')

    expect(consumerErrors(before, consumer, 'index.d.ts')).toEqual([])
    expect(consumerErrors(after, consumer, 'index.d.ts')).toEqual([2322])
    expect(analyzeChanges(before, after, ts).releaseType).toBe('major')
  },
)

it('a staticness move preserves the instance removal seen by a policy', () => {
  const [before, after] = pair(
    (modifier) => n(`class Client { ${modifier}run(): void; }`),
    '',
    'static ',
  )
  const consumer = take('new API.Client().run();')
  expect(consumerErrors(before!, consumer, 'index.d.ts')).toEqual([])
  expect(consumerErrors(after!, consumer, 'index.d.ts')).toEqual([2576])

  const analysis = analyzeChanges(before!, after!, ts, {
    policy: {
      name: 'preserve instance methods',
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
  expect(analysis.releaseType).toBe('forbidden')
})

it.each([
  ['"run"', 'run', 'cli.run'],
  ['"1"', '1', 'cli[1]'],
])(
  'a member spelled %s or %s keeps the same overloads',
  (quoted, plain, expression) => {
    const [before, after] = pair(
      (name) =>
        `export interface Client { ${name}(s: string): void; ${plain}(n: number): void; }`,
      quoted,
      plain,
    )
    const consumer =
      importClient +
      `declare const cli: Client; ${expression}("x"); ${expression}(1);`
    expect(consumerErrors(before!, consumer, 'index.d.ts')).toEqual([])
    expect(consumerErrors(after!, consumer, 'index.d.ts')).toEqual([])

    const analysis = analyzeChanges(before!, after!, ts)
    expect(analysis.releaseType).toBe('major')
    const report = formatASTReportAsJSON(
      createASTComparisonReport(analysis.results),
    )
    expect(report.changes.major).toHaveLength(1)
    expect(report.changes.major[0]?.action).toBe('modified')
    expect(report.changes.major[0]?.explanation).toMatch(/spelling/)
  },
)

it('equivalent union overloads preserve the type observed by Parameters', () => {
  const [before, after] = pair(
    (overloads) => overloads,
    'export declare function run(x: string | number): void; export declare function run(x: number | string): void;',
    'export declare function run(x: number | string): void; export declare function run(x: string | number): void;',
  )
  const consumer =
    importRun + 'const args: Parameters<typeof run> = [1]; run("x"); run(1);'
  expect(consumerErrors(before!, consumer, 'index.d.ts')).toEqual([])
  expect(consumerErrors(after!, consumer, 'index.d.ts')).toEqual([])
  expect(analyzeChanges(before!, after!, ts).releaseType).toBe('none')
})

const uniqueSymbolMembers = [
  [
    'an interface method',
    (key: string) => `export interface Client { [${key}](): void; }`,
    'declare const cli: Client; cli[a]();',
  ],
  [
    'overloaded interface methods',
    (key: string) =>
      `export interface Client { [${key}](s: string): void; [${key}](n: number): void; }`,
    'declare const cli: Client; cli[a]("x"); cli[a](1);',
  ],
  [
    'overloaded static class methods',
    (key: string) =>
      client(
        `static [${key}](s: string): void; static [${key}](n: number): void;`,
      ),
    'Client[a]("x"); Client[a](1);',
  ],
] as const

it.each(uniqueSymbolMembers)(
  'retargeting a private unique-symbol alias removes %s',
  (_, declaration, calls) => {
    const [before, after] = pair(
      (target) =>
        `export declare const a: unique symbol; export declare const b: unique symbol; declare const key: typeof ${target}; ${declaration('key')}`,
      'a',
      'b',
    )
    const consumer = `import { Client, a } from './api'; ${calls}`
    expect(consumerErrors(before!, consumer, 'index.d.ts')).toEqual([])
    const diagnostics = consumerErrors(after!, consumer, 'index.d.ts')
    expect(diagnostics.length).toBeGreaterThan(0)
    expect(new Set(diagnostics)).toEqual(new Set([7053]))

    const analysis = analyzeChanges(before!, after!, ts)
    expect(analysis.releaseType).toBe('major')
    const report = createASTComparisonReport(analysis.results)
    expect(
      report.byReleaseType.major.map(({ descriptor }) => descriptor.action),
    ).toContain('removed')
  },
)

it.each(uniqueSymbolMembers)(
  'renaming a private unique-symbol alias preserves %s',
  (_, declaration, calls) => {
    const [before, after] = pair(
      (key) =>
        `export declare const a: unique symbol; declare const ${key}: typeof a; ${declaration(key)}`,
      'key',
      'renamed',
    )
    const consumer = `import { Client, a } from './api'; ${calls}`
    expect(consumerErrors(before!, consumer, 'index.d.ts')).toEqual([])
    expect(consumerErrors(after!, consumer, 'index.d.ts')).toEqual([])

    expect(analyzeChanges(before!, after!, ts).releaseType).toBe('none')
  },
)

it.each([
  ['members', 'static run(): void; run(): void;', '', '', 'removed'],
  [
    'overloads',
    'static run(s: string): void; static run(n: number): void; run(s: string): void; run(n: number): void;',
    'static run(n: number): void; run(n: number): void;',
    '"x"',
    'modified',
  ],
])(
  'the JSON report distinguishes removed static and instance %s',
  (_, oldMembers, newMembers, argument, action) => {
    const before = client(oldMembers)
    const after = client(newMembers)
    const consumer =
      importClient + `Client.run(${argument}); new Client().run(${argument});`
    expect(consumerErrors(before, consumer, 'index.d.ts')).toEqual([])
    expect(consumerErrors(after, consumer, 'index.d.ts')).toHaveLength(2)

    const analysis = analyzeChanges(before, after, ts)
    const report = formatASTReportAsJSON(
      createASTComparisonReport(analysis.results),
      { includeLocations: false },
    )
    expect(analysis.releaseType).toBe('major')
    expect(
      report.changes.major.map(({ path, action }) => [path, action]).sort(),
    ).toEqual([
      ['Client.prototype.run', action],
      ['Client.run', action],
    ])
    expect(
      new Set(report.changes.major.map(({ explanation }) => explanation)).size,
    ).toBe(2)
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
