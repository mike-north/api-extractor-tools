import { expect, it, vi } from 'vitest'
import * as ts from 'typescript'
import { parse } from '@typescript-eslint/typescript-estree'
import {
  analyzeChanges,
  createASTComparisonReport,
  formatASTReportAsJSON,
  formatASTReportAsMarkdown,
  formatASTReportAsText,
} from '../../src'

vi.mock('@typescript-eslint/typescript-estree', async (importOriginal) => {
  const original =
    await importOriginal<
      typeof import('@typescript-eslint/typescript-estree')
    >()
  return { ...original, parse: vi.fn(original.parse) }
})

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
const useClient = (consumer: string) =>
  `import { Client } from './api'; ${consumer}`

const aliasMemberTypes = [
  ['parameter', '(value: Value): void', 'new Client().run("")'],
  ['return type', '(): Value', 'const value: string = new Client().run()'],
  ['property type', ': Value', 'const value: string = new Client().run'],
  ['constraint', '<T extends Value>(value: T): void', 'new Client().run("")'],
  [
    'tuple element',
    '(): [Value, boolean]',
    'const value: [string, boolean] = new Client().run()',
  ],
] as const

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
    'a private rename rebinds a public typeof reference',
    [
      'declare class Internal { private brand; } export { Internal as Widget }; export declare const factory: typeof Internal;',
      'declare class Renamed { private brand; } declare class Internal { private brand; } export { Renamed as Widget }; export declare const factory: typeof Internal;',
    ],
    'import { Widget, factory } from "./api"; const C: typeof Widget = factory',
  ],
  [
    'a generic indexed access exposes a changed private field type',
    [
      'export declare class A { private x; } export declare class B { private y; } export declare class Box { private value: A; // @ts-ignore -- exercise a declaration accepted from upstream\n get<K extends "value">(): Box[K]; }',
      'export declare class A { private x; } export declare class B { private y; } export declare class Box { private value: B; // @ts-ignore -- exercise a declaration accepted from upstream\n get<K extends "value">(): Box[K]; }',
    ],
    'import { A, Box } from "./api"; const x: A = new Box().get()',
  ],
  [
    'an import type indexed access exposes a changed private field type',
    [
      'export declare class A { private x; } export declare class B { private y; } export declare class Box { private value: A; } // @ts-ignore -- exercise a declaration accepted from upstream\n export type Value = import("./api").Box["value"];',
      'export declare class A { private x; } export declare class B { private y; } export declare class Box { private value: B; } // @ts-ignore -- exercise a declaration accepted from upstream\n export type Value = import("./api").Box["value"];',
    ],
    'import { A, Value } from "./api"; declare const value: Value; const result: A = value',
  ],
  [
    'a qualified import type exposes a changed private field type',
    [
      'export declare class A { private x; } export declare class B { private y; } export declare namespace API { namespace Models { class Box { private value: A; } } } // @ts-ignore -- exercise a declaration accepted from upstream\n export type Value = import("./api").API.Models.Box["value"];',
      'export declare class A { private x; } export declare class B { private y; } export declare namespace API { namespace Models { class Box { private value: B; } } } // @ts-ignore -- exercise a declaration accepted from upstream\n export type Value = import("./api").API.Models.Box["value"];',
    ],
    'import { A, Value } from "./api"; declare const value: Value; const result: A = value',
  ],
  [
    'a typeof import indexed access exposes a changed private field type',
    [
      'export declare class A { private x; } export declare class B { private y; } export declare class Box { private value: A; } // @ts-ignore -- exercise a declaration accepted from upstream\n export type Value = (typeof import("./api").Box)["prototype"]["value"];',
      'export declare class A { private x; } export declare class B { private y; } export declare class Box { private value: B; } // @ts-ignore -- exercise a declaration accepted from upstream\n export type Value = (typeof import("./api").Box)["prototype"]["value"];',
    ],
    'import { A, Value } from "./api"; declare const value: Value; const result: A = value',
  ],
  [
    'an import type through a namespace re-export exposes a changed private field type',
    [
      'export declare class A { private x; } export declare class B { private y; } declare namespace Internal { class Box { private value: A; } } export { Internal as API }; // @ts-ignore -- exercise a declaration accepted from upstream\n export type Value = import("./api").API.Box["value"];',
      'export declare class A { private x; } export declare class B { private y; } declare namespace Internal { class Box { private value: B; } } export { Internal as API }; // @ts-ignore -- exercise a declaration accepted from upstream\n export type Value = import("./api").API.Box["value"];',
    ],
    'import { A, Value } from "./api"; declare const value: Value; const result: A = value',
  ],
  [
    'an export import class alias indexed access exposes a changed private field type',
    [
      'export declare class A { private x; } export declare class B { private y; } declare namespace Internal { class Box { private value: A; } } export import PublicBox = Internal.Box; // @ts-ignore -- exercise a declaration accepted from upstream\n export type Value = PublicBox["value"];',
      'export declare class A { private x; } export declare class B { private y; } declare namespace Internal { class Box { private value: B; } } export import PublicBox = Internal.Box; // @ts-ignore -- exercise a declaration accepted from upstream\n export type Value = PublicBox["value"];',
    ],
    'import { A, Value } from "./api"; declare const value: Value; const result: A = value',
  ],
  [
    'an export assignment rename rebinds a public static return type',
    [
      'declare class Local { private x; static make(): Local; } export = Local;',
      'declare class Renamed { private x; static make(): Local; } declare class Local { private x; } export = Renamed;',
    ],
    'import Widget = require("./api"); const x: Widget = Widget.make()',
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
  [
    'explicit public method becomes protected',
    pair((m) => n(`class Client { ${m} run(): void }`), 'public', 'protected'),
    take('new API.Client().run()'),
  ],
  [
    'method return type widens as explicit public is added',
    pair(
      (m) => n(`class Client { ${m} }`),
      'run(): string',
      'public run(): string | number',
    ),
    take('const value: string = new API.Client().run()'),
  ],
  [
    'quoted enum member changes value',
    pair((m) => n(`enum Result { ${m} }`), '"Good" = 1', 'Good = 2'),
    take('const value: 1 = API.Result.Good'),
  ],
  [
    'computed string method is renamed',
    pair((m) => n(`class Client { [${m}](): void }`), '"run"', "'run2'"),
    take('new API.Client().run()'),
  ],
  [
    'quoted property is renamed',
    pair((m) => n(shape(`${m}: string`)), '"run"', 'run2'),
    take('const value: API.Shape = { run: "" }'),
  ],
  [
    'quoted property containing a hyphen is renamed',
    pair((m) => n(shape(`${m}: string`)), '"a-b"', 'a_b'),
    take('const value: API.Shape = { "a-b": "" }'),
  ],
  [
    'quoted property type widens as its quotes are removed',
    pair((m) => n(shape(m)), '"run": string', 'run: string | number'),
    take('declare const shape: API.Shape; const value: string = shape.run'),
  ],
  [
    'generic constraint changes beside a whitespace edit',
    pair(
      (m) => n(`class Client { read(): <T extends ${m}>(value: T) => T }`),
      ' string',
      'number',
    ),
    take('const value: string = new API.Client().read()("value")'),
  ],
  [
    'tuple return element changes beside a whitespace edit',
    pair(
      (m) => n(`class Client { read(): [string,${m}] }`),
      'number',
      ' boolean',
    ),
    take('const value: [string, number] = new API.Client().read()'),
  ],
  [
    'tuple return literal changes its whitespace',
    pair((m) => n(`class Client { read(): ["${m}"] }`), 'a  b', 'a b'),
    take('const value: ["a  b"] = new API.Client().read()'),
  ],
  [
    'computed method changes its inferred return type as its quotes change',
    pair(
      (m) => s(`export class Client { ${m} }`),
      '["run"]() { return 1 }',
      "['run']() { return 'value' }",
    ),
    take('const value: number = new API.Client().run()'),
    'index.ts',
  ],
  [
    'computed method loses an overload as its quotes change',
    pair(
      (m) => `export declare class Client { ${m} }`,
      '["run"](): string; ["run"](value: number): number;',
      "['run'](value: number): number;",
    ),
    'import { Client } from "./api"; new Client().run()',
  ],
  [
    'method loses an overload as explicit public is added',
    pair(
      (m) => `export declare class Client { ${m} }`,
      'run(): string; run(value: number): number;',
      'public run(value: number): number;',
    ),
    'import { Client } from "./api"; new Client().run()',
  ],
  [
    'method loses an overload as tuple spacing changes',
    pair(
      (m) => `export declare class Client { ${m} }`,
      'run(): string; run(value: number): [string,number];',
      'run(value: number): [string, number];',
    ),
    'import { Client } from "./api"; new Client().run()',
  ],
  [
    'destructured parameter changes type as explicit public is added',
    pair(
      client,
      'run({ x }: { x: string }): void',
      'public run({ x }: { x: number }): void',
    ),
    useClient('new Client().run({ x: "" })'),
  ],
  [
    'destructured parameter changes type as computed quotes change',
    pair(
      client,
      '["run"]({ x }: { x: string }): void',
      "['run']({ x }: { x: number }): void",
    ),
    useClient('new Client().run({ x: "" })'),
  ],
  [
    'destructured parameter changes type as tuple spacing changes',
    pair(
      client,
      'run({ x }: { x: string }): [string,number]',
      'run({ x }: { x: number }): [string, number]',
    ),
    useClient('new Client().run({ x: "" })'),
  ],
  [
    'positional parameter becomes a this parameter as explicit public is added',
    pair(client, 'run(value: string): void', 'public run(this: string): void'),
    useClient('new Client().run("")'),
  ],
  [
    'positional parameter becomes a this parameter as computed quotes change',
    pair(client, '["run"](value: string): void', "['run'](this: string): void"),
    useClient('new Client().run("")'),
  ],
  [
    'interface overloads with numeric and computed string keys reorder',
    pair(
      (member) => `export interface Client { ${member} }`,
      '1(): string; ["1"](): number',
      "['1'](): number; 1(): string",
    ),
    useClient('declare const c: Client; const value: string = c[1]()'),
  ],
  [
    'class overloads with numeric and computed string keys reorder',
    pair(
      client,
      '1(): string; ["1"](): number',
      "['1'](): number; 1(): string",
    ),
    useClient('const value: string = new Client()[1]()'),
  ],
  [
    'computed method changes inferred type beside a static method with the same name',
    [
      'function read() { return 1 } export class Client { ["run"]() { return read() } static ["run"](): void {} }',
      `function read() { return "value" } export class Client { ['run']() { return read() } static ['run'](): void {} }`,
    ],
    useClient('const value: number = new Client().run()'),
    'index.ts',
  ],
  [
    'a computed method loses its externally declared key beside a quote edit',
    [
      'declare const key: "run"; export interface Client { [key](): string; "other"(): void }',
      'declare const key: "gone"; export interface Client { [key](): string; other(): void }',
    ],
    useClient(
      'declare const client: Client; const result: string = client.run()',
    ),
  ],
  [
    'a computed property loses its externally declared key beside a quote edit',
    [
      'declare const key: "run"; export interface Client { [key]: string; "other": number }',
      'declare const key: "gone"; export interface Client { [key]: string; other: number }',
    ],
    useClient(
      'declare const client: Client; const result: string = client.run',
    ),
  ],
  [
    'a computed method loses its externally declared key as a sibling gains explicit public',
    [
      `declare const key: "run"; ${client('[key](): string; other(): void')}`,
      `declare const key: "gone"; ${client('[key](): string; public other(): void')}`,
    ],
    useClient('const result: string = new Client().run()'),
  ],
  [
    'a computed method loses its externally declared key as it gains explicit public',
    [
      `declare const key: "run"; ${client('[key](): string')}`,
      `declare const key: "gone"; ${client('public [key](): string')}`,
    ],
    useClient('const result: string = new Client().run()'),
  ],
  [
    'a computed property in a method return loses its externally declared key beside a quote edit',
    [
      `declare const key: "run"; ${client('"read"(): { [key]: string }')}`,
      `declare const key: "gone"; ${client('read(): { [key]: string }')}`,
    ],
    useClient('const result: string = new Client().read().run'),
  ],
  [
    'a computed property in an object type alias loses its externally declared key beside a quote edit',
    [
      'declare const key: "run"; export type Client = { [key]: string; "other": number }',
      'declare const key: "gone"; export type Client = { [key]: string; other: number }',
    ],
    useClient(
      'declare const client: Client; const result: string = client.run',
    ),
  ],
  ...aliasMemberTypes.flatMap(([type, signature, consumer]): Fixture[] => [
    [
      `a non-exported alias changes a member ${type} beside a quote edit`,
      [
        `type Value = string; ${client(`"run"${signature}`)}`,
        `type Value = number; ${client(`run${signature}`)}`,
      ],
      useClient(consumer),
    ],
    [
      `a non-exported alias changes a member ${type} as it gains explicit public`,
      [
        `type Value = string; ${client(`run${signature}`)}`,
        `type Value = number; ${client(`public run${signature}`)}`,
      ],
      useClient(consumer),
    ],
  ]),
  [
    'a non-exported alias changes a tuple element beside a spacing edit',
    [
      `type Value = string; ${client('run(): [Value,boolean]')}`,
      `type Value = number; ${client('run(): [Value, boolean]')}`,
    ],
    useClient('const value: [string, boolean] = new Client().run()'),
  ],
  [
    'a transitive alias changes a member parameter beside a quote edit',
    [
      `type Item = string; type Value = { item: Item }; ${client('"run"(value: Value): void')}`,
      `type Item = number; type Value = { item: Item }; ${client('run(value: Value): void')}`,
    ],
    useClient('new Client().run({ item: "" })'),
  ],
  ...[
    ['member quotes', '"run"(): void', 'run(): void'],
    ['explicit public', 'run(): void', 'public run(): void'],
    ['computed key quotes', '["run"](): void', "['run'](): void"],
    [
      'method tuple spacing',
      'run(): [string,number]',
      'run(): [string, number]',
    ],
    [
      'getter tuple spacing',
      'get run(): [string,number]',
      'get run(): [string, number]',
    ],
    [
      'computed accessor quotes',
      'get ["run"](): string; set ["run"](value: string)',
      "get ['run'](): string; set ['run'](value: string)",
    ],
    [
      'public overloads',
      'run(): string; run(value: number): number',
      'public run(): string; public run(value: number): number',
    ],
    [
      'public static method',
      'run(): void; static run(): void',
      'run(): void; public static run(): void',
    ],
  ].map(
    ([spelling, before, after]): Fixture => [
      `private member rename alongside ${spelling}`,
      [
        client(`${before}; private x: string`),
        client(`${after}; private y: string`),
      ],
      useClient('class D extends Client { private y: string = "" }'),
    ],
  ),
  [
    'class alias in a namespace merged with a class',
    pair(
      (m) =>
        `declare class Local { ${m} } export declare class API {} export declare namespace API { export { Local as Public }; }`,
      'run(): void',
    ),
    take('new API.Public().run()'),
  ],
  [
    'class aliases in a namespace merged with a function',
    pair(
      (m) =>
        `declare class Local { ${m} } export declare function API(): void; export declare namespace API { export { Local as Public, Local as "Public.Inner" }; }`,
      'run(): void',
    ),
    take('new API.Public().run(); new API["Public.Inner"]().run()'),
  ],
  [
    'private namespace shadowed by a public alias',
    pair(
      (m) =>
        `declare namespace Hidden { interface Shape { ${m} } } interface Decoy { marker: string } export { Decoy as Hidden }; export declare function get(): Hidden.Shape;`,
      'run(): void',
    ),
    'import { get } from "./api"; get().run()',
  ],
  [
    'private interface returned by a top-level function',
    pair(
      (m) => `interface Hidden { ${m} } export declare function get(): Hidden;`,
      'run(): void',
    ),
    'import { get } from "./api"; get().run()',
  ],
  [
    'private interface exposed by a protected field',
    pair(
      (m) =>
        `interface Hidden { ${m} } export declare class Client { protected value: Hidden }`,
      'run(): void',
    ),
    useClient('class Derived extends Client { read() { this.value.run() } }'),
  ],
  [
    'private interface exposed by a public method',
    pair(
      (m) =>
        `interface Hidden { ${m} } export declare class Client { read(): Hidden }`,
      'run(): void',
    ),
    useClient('new Client().read().run()'),
  ],
  [
    'private declaration exposed through a public typeof query',
    pair(
      (m) =>
        `interface Hidden { ${m} } declare const hidden: Hidden; export declare function read(): typeof hidden;`,
      'run(): void',
    ),
    'import { read } from "./api"; read().run()',
  ],
  [
    'private declaration exposed through a public indexed access',
    pair(
      (m) =>
        `interface Hidden { ${m} } interface Box { value: Hidden } export declare function read(): Box["value"];`,
      'run(): void',
    ),
    'import { read } from "./api"; read().run()',
  ],
  [
    'selected member of a private interface changes type',
    pair(
      (type) =>
        `interface Hidden { stable: ${type}; run(): void } export declare function get(): Hidden["stable"];`,
      'string',
      'number',
    ),
    'import { get } from "./api"; const value: string = get()',
  ],
  ...[
    ['a template literal key', 'Hidden[`stable`]'],
    [
      'a type parameter constrained to a literal key',
      'Pick<"stable">',
      'type Pick<K extends "stable"> = Hidden[K];',
    ],
    [
      'a unique symbol key',
      'Hidden[typeof key]',
      'declare const key: unique symbol;',
      '[key]',
    ],
  ].map(
    ([keyKind, returnType, prefix = '', member = 'stable']): Fixture => [
      `selected member reached through ${keyKind} changes type`,
      pair(
        (type) =>
          `${prefix} interface Hidden { ${member}: ${type}; run(): void } export declare function get(): ${returnType};`,
        'string',
        'number',
      ),
      'import { get } from "./api"; const value: string = get()',
    ],
  ),
  [
    'type parameter constrained to all interface keys',
    pair(
      (member) =>
        `interface Hidden { stable: string; ${member} } export declare function get<K extends keyof Hidden>(key: K): Hidden[K];`,
      'run(): void',
    ),
    'import { get } from "./api"; get("run")()',
  ],
  [
    'string index type changes',
    pair(
      (type) =>
        `interface Hidden { [key: string]: ${type} } export declare function get(): Hidden[string];`,
      'string',
      'number',
    ),
    'import { get } from "./api"; const value: string = get()',
  ],
  [
    'union key including a non-literal changes its selected type',
    pair(
      (type) =>
        `interface Hidden { [key: string]: string | ${type}; [key: number]: ${type}; stable: string } export declare function get(): Hidden["stable" | number];`,
      'boolean',
      'number',
    ),
    'import { get } from "./api"; const value: string | boolean = get()',
  ],
  [
    'keyof exposes every member of a private interface',
    pair(
      (member) =>
        `interface Hidden { stable: string; ${member} } export declare function get(): keyof Hidden;`,
      'run(): void',
    ),
    'import { get } from "./api"; const key: ReturnType<typeof get> = "run"',
  ],
  [
    'keyof indexed access exposes every member of a private interface',
    pair(
      (member) =>
        `interface Hidden { stable: string; ${member} } export declare function get(): Hidden[keyof Hidden];`,
      'run(): void',
    ),
    'import { get } from "./api"; const run: Extract<ReturnType<typeof get>, () => void> = () => {}',
  ],
  [
    'direct private interface reference alongside an indexed access',
    pair(
      (member) =>
        `interface Hidden { stable: string; ${member} } export declare function get(): Hidden["stable"]; export declare function getAll(): Hidden;`,
      'run(): void',
    ),
    'import { get, getAll } from "./api"; const value: string = get(); getAll().run()',
  ],
  [
    'interface in a quoted ambient module',
    pair(
      (m) => `declare module "pkg" { export interface Shape { ${m} } }`,
      'run(): void',
    ),
    'import { Shape } from "pkg"; declare const shape: Shape; shape.run()',
  ],
]

const equivalentFixtures: Fixture[] = [
  ...[
    ['a template literal key', 'Hidden[`stable`]', '', 'stable'],
    [
      'a type parameter constrained to a literal key',
      'Pick<"stable">',
      'type Pick<K extends "stable"> = Hidden[K];',
      'stable',
    ],
    [
      'a unique symbol key',
      'Hidden[typeof key]',
      'declare const key: unique symbol;',
      '[key]',
    ],
  ].map(
    ([keyKind, returnType, prefix, member]): Fixture => [
      `unselected private interface member removal through ${keyKind}`,
      pair(
        (other) =>
          `${prefix} interface Hidden { ${member}: string; ${other} } export declare function get(): ${returnType};`,
        'run(): void',
      ),
      'import { get } from "./api"; const value: string = get()',
    ],
  ),
  [
    'unselected private interface member removal',
    pair(
      (member) =>
        `interface Hidden { stable: string; ${member} } export declare function get(): Hidden["stable"];`,
      'run(): void',
    ),
    'import { get } from "./api"; const value: string = get()',
  ],
  [
    'unselected private interface member removal through union keys',
    pair(
      (member) =>
        `interface Hidden { a: string; b: number; ${member} } export declare function get(): Hidden["a" | "b"];`,
      'run(): void',
    ),
    'import { get } from "./api"; const value: string | number = get()',
  ],
  [
    'unselected nested private interface member removal',
    pair(
      (member) =>
        `interface Hidden { a: { b: string; ${member} }; outside(): void } export declare function get(): Hidden["a"]["b"];`,
      'run(): void',
    ),
    'import { get } from "./api"; const value: string = get()',
  ],
  ...[
    ['field', 'private value: Hidden'],
    ['method parameter and return types', 'private run(value: Hidden): Hidden'],
    ['static field', 'private static value: Hidden'],
    [
      'constructor parameter property',
      'private constructor(private value: Hidden) {}',
      'index.ts',
    ],
  ].map(
    ([memberKind, member, filename]): Fixture => [
      `private interface used only by a private ${memberKind}`,
      pair(
        (m) =>
          `interface Hidden { ${m} } export ${filename ? '' : 'declare '}class Client { ${member} }`,
        'run(): void',
      ),
      useClient('declare const value: Client; const copy: Client = value'),
      filename,
    ],
  ),
  [
    'implicit and explicit public methods',
    pair(
      (m) => `export declare class Client { ${m} }`,
      'run(): void',
      'public run(): void',
    ),
    'import { Client } from "./api"; new Client().run()',
  ],
  [
    'quoted and unquoted enum member names',
    pair((m) => `export declare enum Result { ${m} = 1 }`, '"Good"', 'Good'),
    'import { Result } from "./api"; const value: 1 = Result.Good',
  ],
  [
    'single and double quotes in computed method names',
    pair(
      (m) => `export declare class Client { [${m}](): void }`,
      '"run"',
      "'run'",
    ),
    'import { Client } from "./api"; new Client().run()',
  ],
  [
    'quoted and unquoted class property names',
    pair((m) => `export declare class Client { ${m}: string }`, '"run"', 'run'),
    'import { Client } from "./api"; const value: string = new Client().run',
  ],
  [
    'whitespace in a generic constraint',
    pair(
      (m) => n(`class Client { read(): <T extends ${m}>(value: T) => T }`),
      ' string',
      'string',
    ),
    take('const value: string = new API.Client().read()("value")'),
  ],
  [
    'whitespace in a tuple return type',
    pair(
      (m) => n(`class Client { read(): [string,${m}] }`),
      'number',
      ' number',
    ),
    take('const value: [string, number] = new API.Client().read()'),
  ],
  [
    'whitespace in a namespace function tuple return type',
    pair((m) => n(`function read(): [string,${m}];`), 'number', ' number'),
    take('const value: [string, number] = API.read()'),
  ],
  [
    'explicit public on method overloads',
    pair(
      client,
      'run(): string; run(x: number): number',
      'public run(): string; public run(x: number): number',
    ),
    useClient('new Client().run()'),
  ],
  [
    'computed string quotes on method overloads',
    pair(
      client,
      '["run"](): string; ["run"](x: number): number',
      "['run'](): string; ['run'](x: number): number",
    ),
    useClient('new Client().run()'),
  ],
  [
    'computed string quotes on getter and setter',
    pair(
      client,
      'get ["run"](): string; set ["run"](x: string)',
      "get ['run'](): string; set ['run'](x: string)",
    ),
    useClient('const value: string = new Client().run'),
  ],
  [
    'explicit public on a static method with the same name as an instance method',
    pair(
      client,
      'run(): void; static run(): void',
      'run(): void; public static run(): void',
    ),
    useClient('Client.run(); new Client().run()'),
  ],
  [
    'tuple return spacing in a getter',
    pair(client, 'get run(): [string,number]', 'get run(): [string, number]'),
    useClient('const value: [string, number] = new Client().run'),
  ],
  [
    'constraint spacing in a getter return type',
    pair(
      client,
      'get run(): <T extends  string>(x: T) => T',
      'get run(): <T extends string>(x: T) => T',
    ),
    useClient('const value: string = new Client().run("")'),
  ],
  ...(
    [
      ['():', 'c()'],
      ['new():', 'new c()'],
      ['run: () =>', 'c.run()'],
    ] as const
  ).map(
    ([signature, expression]): Fixture => [
      `tuple return spacing in interface member ${signature}`,
      pair(
        (m) => `export ${shape(m)}`,
        `${signature} [string,number]`,
        `${signature} [string, number]`,
      ),
      `import { Shape } from './api'; declare const c: Shape; const value: [string, number] = ${expression}`,
    ],
  ),
  [
    'quoted and unquoted property names in an object type alias',
    pair((m) => `export type Client = { ${m}: string }`, '"run"', 'run'),
    useClient('const c: Client = { run: "" }'),
  ],
  [
    'quoted and unquoted methods with unchanged transitive aliases',
    pair(
      (name) =>
        `type Item = string; type Value = { item: Item }; ${client(`${name}(value: Value): Value`)}`,
      '"run"',
      'run',
    ),
    useClient('const value: string = new Client().run({ item: "" }).item'),
  ],
]

const unchangedFixtures: Array<
  [name: string, declarations: string, consumer: string]
> = [
  [
    'class alias in a namespace merged with a class',
    'declare class Local { run(): void } export declare class API {} export declare namespace API { export { Local as Public }; }',
    take('new API.Public().run()'),
  ],
  [
    'class aliases in a namespace merged with a function',
    'declare class Local { run(): void } export declare function API(): void; export declare namespace API { export { Local as Public, Local as "Public.Inner" }; }',
    take('new API.Public().run(); new API["Public.Inner"]().run()'),
  ],
  [
    'private namespace shadowed by a public alias',
    'declare namespace Hidden { interface Shape { run(): void } } interface Decoy { marker: string } export { Decoy as Hidden }; export declare function get(): Hidden.Shape;',
    'import { get } from "./api"; get().run()',
  ],
  [
    'private interface returned by a top-level function',
    'interface Hidden { run(): void } export declare function get(): Hidden;',
    'import { get } from "./api"; get().run()',
  ],
  [
    'interface in a quoted ambient module',
    'declare module "pkg" { export interface Shape { run(): void } }',
    'import { Shape } from "pkg"; declare const shape: Shape; shape.run()',
  ],
]

const compatibleFixtures: Fixture[] = [
  [
    'an export assignment target is privately renamed with its self reference',
    [
      'declare class Local { private x; static make(): Local; } export = Local;',
      'declare class Renamed { private x; static make(): Renamed; } export = Renamed;',
    ],
    'import Widget = require("./api"); const x: Widget = Widget.make()',
  ],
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
    expect(new Set(diagnostics)).toEqual(new Set([2551]))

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
        '`API["' + prefix + '`\\``x' + remainingBacktickRuns + '&"].run`',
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

it.each(equivalentFixtures)(
  '%s recommends no release when the consumer still compiles',
  (_, [before, after], consumer, filename = 'index.d.ts') => {
    expect(consumerErrors(before!, consumer, filename)).toEqual([])
    expect(consumerErrors(after!, consumer, filename)).toEqual([])
    const result = analyzeChanges(before!, after!, ts, {
      parseOptions: { filename },
    })
    expect(result.releaseType).toBe('none')
  },
)

it.each(unchangedFixtures)(
  '%s recommends no release when the declarations are unchanged',
  (_, declarations, consumer) => {
    expect(consumerErrors(declarations, consumer, 'index.d.ts')).toEqual([])
    const result = analyzeChanges(declarations, declarations, ts)
    expect(result.releaseType).toBe('none')
  },
)

it('compares tuple return spacing once per aliased declaration', () => {
  const aliases = Array.from({ length: 64 }, (_, i) => `read as read${i}`)
  const tuple = Array.from({ length: 64 }, () => 'number')
  const declaration = (separator: string) =>
    n(
      `function read(): [${tuple.join(separator)}]; export { ${aliases.join(', ')} };`,
    )
  const before = declaration(',')
  const after = declaration(', ')
  const consumer = take('const value: number = API.read63()[0]')
  expect(consumerErrors(before, consumer, 'index.d.ts')).toEqual([])
  expect(consumerErrors(after, consumer, 'index.d.ts')).toEqual([])
  vi.mocked(parse).mockClear()
  const result = analyzeChanges(before, after, ts)
  expect(result.releaseType).toBe('none')
  expect(vi.mocked(parse)).toHaveBeenCalledTimes(2)
})

it('keeps the rating when a computed expression and a literal overlap', () => {
  const [before, after] = pair(
    (member) =>
      `declare const key: "run"; export interface Client { ${member} }`,
    '["run"](): string; [key](): number',
    "[key](): number; ['run'](): string",
  )
  const consumer = useClient(
    'declare const c: Client; const value: string = c.run()',
  )
  expect(consumerErrors(before!, consumer, 'index.d.ts')).toEqual([])
  expect(consumerErrors(after!, consumer, 'index.d.ts')).toEqual([])
  expect(analyzeChanges(before!, after!, ts).releaseType).toBe('major')
})

it('reports a quoted property type change using its normalized path', () => {
  const [before, after] = pair(
    (m) => `export ${shape(m)}`,
    '"run": string',
    'run: number',
  )
  const consumer =
    'import { Shape } from "./api"; declare const c: Shape; const value: string = c.run'
  expect(consumerErrors(before!, consumer, 'index.d.ts')).toEqual([])
  expect(consumerErrors(after!, consumer, 'index.d.ts')).not.toEqual([])
  const analysis = analyzeChanges(before!, after!, ts)
  expect(analysis.releaseType).toBe('major')
  const report = createASTComparisonReport(analysis.results)
  const { changes } = formatASTReportAsJSON(report)
  expect(changes.major).toMatchObject([
    { path: 'Shape.run', action: 'modified' },
  ])
  expect(changes.minor ?? []).toEqual([])
})

it('compares every path exported from a function and namespace merge', () => {
  const declarations = (member: string) =>
    `declare class Local { ${member} } export declare function API(): void; export declare namespace API { export { Local as Public, Local as "Public.Inner" }; }`
  const result = analyzeChanges(
    declarations('run(): void'),
    declarations(''),
    ts,
  )
  const report = createASTComparisonReport(result.results)

  expect(report.byReleaseType.major.map(({ path }) => path)).toEqual(
    expect.arrayContaining(['API.Public.run', 'API["Public.Inner"].run']),
  )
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
