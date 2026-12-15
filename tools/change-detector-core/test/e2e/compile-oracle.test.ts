import { expect, it, vi } from 'vitest'
import * as ts from 'typescript'
import { parse } from '@typescript-eslint/typescript-estree'
import {
  analyzeChanges,
  createASTComparisonReport,
  formatASTReportAsJSON,
  formatASTReportAsMarkdown,
  formatASTReportAsText,
  semverWriteOnlyPolicy,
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

type GenericDeclarationKind = 'interface' | 'type alias' | 'class' | 'function'

const genericDeclarationKinds: GenericDeclarationKind[] = [
  'interface',
  'type alias',
  'class',
  'function',
]

const recursiveDefault = (childArgument: string) => {
  const before = `export {}; interface Tree<T> { value: T; children: Tree<${childArgument}>[] }
    export interface Shape<T = Tree<string>> { readonly value: T }`
  return [
    before,
    before.replace('T = Tree<string>', 'T = Tree<string> & object'),
  ]
}

function sharedDefaultSchemas(
  operations: number,
  fields: number,
  refactor = false,
) {
  const sequence = (length: number, declaration: (index: number) => string) =>
    Array.from({ length }, (_, index) => declaration(index)).join('\n')
  const schemaField = refactor
    ? (index: number) =>
        `event${index}: { topic: "event${index}"; options: { requestId: string; region?: string } }`
    : (index: number) => `field${index}: Field`
  const declarations = `
    export {};
    interface Field { requestId: string; count?: number }
    interface EventSchemas { ${sequence(fields, schemaField)} }
    ${refactor ? 'interface RouteOptions<R extends string> { schemas: EventSchemas; route: R }' : ''}
    ${sequence(operations, (index) =>
      refactor
        ? `interface Options${index} extends RouteOptions<"route${index}"> {}`
        : `interface Options${index} { schemas: EventSchemas; route: "route${index}" }`,
    )}
  `
  return [false, true].map(
    (after) =>
      declarations +
      sequence(operations, (index) => {
        const type = !after
          ? `Options${index}`
          : refactor
            ? `RouteOptions<"route${index}">`
            : `Options${index} & object`
        return `export interface Operation${index}<T = ${type}> { readonly options: T }`
      }),
  )
}

function countDefaultRenderingWork(
  declarations: string[],
  typeNodeLimit = Infinity,
) {
  let typeNodes = 0
  let memberLookups = 0
  const instrumentedTs = Object.create(ts, {
    createProgram: {
      value: (...args: Parameters<typeof ts.createProgram>) => {
        const program = ts.createProgram(...args)
        const checker = program.getTypeChecker()
        const instrumentedChecker = Object.create(checker, {
          typeToTypeNode: {
            value: (...args: Parameters<typeof checker.typeToTypeNode>) => {
              if (++typeNodes > typeNodeLimit)
                throw new Error('Type rendering work limit exceeded')
              return checker.typeToTypeNode(...args)
            },
          },
          getTypeOfSymbol: {
            value: (...args: Parameters<typeof checker.getTypeOfSymbol>) => {
              memberLookups++
              return checker.getTypeOfSymbol(...args)
            },
          },
        }) as ts.TypeChecker
        return Object.create(program, {
          getTypeChecker: { value: () => instrumentedChecker },
        }) as ts.Program
      },
    },
  }) as typeof ts
  const { releaseType } = analyzeChanges(
    declarations[0]!,
    declarations[1]!,
    instrumentedTs,
  )
  return { releaseType, typeNodes, memberLookups }
}

function genericDeclaration(
  kind: GenericDeclarationKind,
  typeParameters: string,
  parameterName = 'T',
): string {
  switch (kind) {
    case 'interface':
      return n(
        `interface Shape<${typeParameters}> { readonly value: ${parameterName} }`,
      )
    case 'type alias':
      return n(
        `type Shape<${typeParameters}> = { readonly value: ${parameterName} }`,
      )
    case 'class':
      return n(
        `class Shape<${typeParameters}> { readonly value: ${parameterName} }`,
      )
    case 'function':
      return n(`function shape<${typeParameters}>(): ${parameterName}`)
  }
}

function genericConsumer(
  kind: GenericDeclarationKind,
  typeArguments = '',
): string {
  return kind === 'function'
    ? typeArguments
      ? take(`const value: string = API.shape${typeArguments}()`)
      : take('API.shape().toUpperCase()')
    : take(
        `declare const shape: API.Shape${typeArguments}; const value: string = shape.value`,
      )
}

const breakingGenericFixtures: Fixture[] = [
  [
    'an old private default gains a readonly property',
    [
      'declare namespace Hidden { export interface V { value: string } } export interface Shape<T = Hidden.V> { value: T }',
      'export interface Shape<T = { readonly value: string }> { value: T }',
    ],
    'import { Shape } from "./api"; declare const shape: Shape; shape.value.value = "x"',
  ],
  [
    'an any property in an old private default narrows to string',
    [
      'declare namespace Hidden { export interface V { value: any } } export interface Shape<T = Hidden.V> { value: T }',
      'export interface Shape<T = { value: string }> { value: T }',
    ],
    'import { Shape } from "./api"; declare const shape: Shape; shape.value.value.run()',
  ],
  [
    'an any property in an old private default narrows to unknown',
    [
      'declare namespace Hidden { export interface V { value: any } } export interface Shape<T = Hidden.V> { value: T }',
      'export interface Shape<T = { value: unknown }> { value: T }',
    ],
    'import { Shape } from "./api"; declare const shape: Shape; shape.value.value.run()',
  ],
  [
    'a required property in an old private default becomes optional',
    [
      'declare namespace Hidden { export interface V { value: string } } export interface Shape<T = Hidden.V> { value: T }',
      'export interface Shape<T = { value?: string }> { value: T }',
    ],
    'import { Shape } from "./api"; declare const shape: Shape; const length: number = shape.value.value.length',
  ],
  [
    'an incompatible default removes its old private namespace',
    [
      'declare namespace Hidden { export interface V { run(): void } } export interface Shape<T = Hidden.V> { value: T }',
      'export interface Shape<T = { other(): void }> { value: T }',
    ],
    'import { Shape } from "./api"; declare const x: Shape; x.value.run()',
  ],
  [
    'an incompatible default leaves a changed old private namespace',
    [
      'declare namespace Hidden { export interface V { run(): void } } export interface Shape<T = Hidden.V> { value: T }',
      'declare namespace Hidden { export interface V { other(): void } } export interface Shape<T = { other(): void }> { value: T }',
    ],
    'import { Shape } from "./api"; declare const x: Shape; x.value.run()',
  ],
  [
    'an incompatible typeof default leaves a changed old private namespace',
    [
      'declare namespace Hidden { export const options: { run(): void } } export interface Shape<T = typeof Hidden.options> { value: T }',
      'declare namespace Hidden { export const options: { other(): void } } export interface Shape<T = { other(): void }> { value: T }',
    ],
    'import { Shape } from "./api"; declare const x: Shape; x.value.run()',
  ],
  [
    'an incompatible indexed default leaves a changed old private namespace',
    [
      'declare namespace Hidden { export const options: { run(): void } } export interface Shape<T = (typeof Hidden)["options"]> { value: T }',
      'declare namespace Hidden { export const options: { other(): void } } export interface Shape<T = { other(): void }> { value: T }',
    ],
    'import { Shape } from "./api"; declare const x: Shape; x.value.run()',
  ],
  [
    'indexed namespace default changes to an incompatible object',
    [
      'export {}; declare namespace Defaults { const options: { path: string } } declare namespace Defaults { const version: string } export interface Shape<T = (typeof Defaults)["options"]> { readonly value: T }',
      'export {}; declare namespace Defaults { const options: { path: string } } declare namespace Defaults { const version: string } export interface Shape<T = { url: string }> { readonly value: T }',
    ],
    'import { Shape } from "./api"; declare const shape: Shape; const path: string = shape.value.path',
  ],
  [
    'covariant type parameter becomes explicitly invariant',
    [
      'export interface Shape<out T> { readonly value: T }',
      'export interface Shape<in out T> { readonly value: T }',
    ],
    'import { Shape } from "./api"; declare const literal: Shape<"literal">; const widened: Shape<string> = literal',
    '/fixture/index.d.ts',
  ],
  [
    'type parameter default changes between distinct interface types',
    [
      n(
        'interface Internal { x: string } interface Other { y: number } interface Shape<T = Internal> { readonly value: T }',
      ),
      n(
        'interface Internal { x: string } interface Other { y: number } interface Shape<T = Other> { readonly value: T }',
      ),
    ],
    take('declare const shape: API.Shape; const value: string = shape.value.x'),
  ],
  ...genericDeclarationKinds.map(
    (kind): Fixture => [
      `${kind} type parameter default changes`,
      [
        genericDeclaration(kind, 'T = string'),
        genericDeclaration(kind, 'T = number'),
      ],
      genericConsumer(kind),
    ],
  ),
  ...genericDeclarationKinds.map(
    (kind): Fixture => [
      `${kind} type parameter default is removed`,
      [genericDeclaration(kind, 'T = string'), genericDeclaration(kind, 'T')],
      genericConsumer(kind),
    ],
  ),
  ...genericDeclarationKinds.map(
    (kind): Fixture => [
      `${kind} gains a required type parameter`,
      [genericDeclaration(kind, 'T'), genericDeclaration(kind, 'T, U')],
      genericConsumer(kind, '<string>'),
    ],
  ),
  ...(['interface', 'type alias', 'class'] as const).map(
    (kind): Fixture => [
      `${kind} type parameter becomes invariant`,
      [genericDeclaration(kind, 'out T'), genericDeclaration(kind, 'in out T')],
      take(
        `declare const literal: API.Shape<"literal">; const widened: API.Shape<string> = literal`,
      ),
    ],
  ),
]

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
  ...breakingGenericFixtures,
  [
    'a namespace value type widens',
    pair((type) => n(`const value: ${type};`), 'string', 'string | number'),
    take('const value: string = API.value'),
  ],
  [
    'an interface property type widens',
    pair(
      (type) => n(`interface Shape { value: ${type} }`),
      'string',
      'string | number',
    ),
    take('declare const shape: API.Shape; const value: string = shape.value'),
  ],
  [
    'a class property type widens',
    pair(
      (type) => n(`class Shape { value: ${type} }`),
      'string',
      'string | number',
    ),
    take('const value: string = new API.Shape().value'),
  ],
  [
    'a class getter type widens',
    pair(
      (type) => n(`class Shape { get value(): ${type} }`),
      'string',
      'string | number',
    ),
    take('const value: string = new API.Shape().value'),
  ],
  [
    'a namespace value widens to unknown',
    pair((type) => n(`const value: ${type};`), 'string', 'string | unknown'),
    take('const value: string = API.value'),
  ],
  [
    'a unique symbol value type widens',
    pair(
      (suffix) =>
        n(`const token: unique symbol; const value: typeof token ${suffix};`),
      '',
      '| string',
    ),
    take('const value: typeof API.token = API.value'),
  ],
  [
    'a private-brand class value type widens',
    pair(
      (suffix) =>
        n(
          `class Brand { private brand: string } const value: Brand ${suffix};`,
        ),
      '',
      '| number',
    ),
    take('const value: API.Brand = API.value'),
  ],
  [
    'a generic property type widens',
    pair(
      (suffix) => n(`interface Shape<T> { value: T ${suffix} }`),
      '',
      '| number',
    ),
    take(
      'declare const shape: API.Shape<string>; const value: string = shape.value',
    ),
  ],
  [
    'an enum value type widens',
    pair(
      (suffix) => n(`enum Status { Ready } const value: Status ${suffix};`),
      '',
      '| string',
    ),
    take('const value: API.Status = API.value'),
  ],
  [
    'a class value widens with an unrelated class',
    pair(
      (suffix) =>
        n(
          `class Base { base: string } class Other { other: string } const value: Base ${suffix};`,
        ),
      '',
      '| Other',
    ),
    take('const value: API.Base = API.value'),
  ],
  [
    'a public property becomes protected',
    pair(
      (visibility) => n(`class Shape { ${visibility} value: string }`),
      'public',
      'protected',
    ),
    take('new API.Shape().value'),
  ],
  [
    'a public property becomes private while its type widens',
    pair(
      (member) => n(`class Shape { ${member} }`),
      'public value: string',
      'private value: string | number',
    ),
    take('const value: string = new API.Shape().value'),
  ],
  [
    'a mutable property type narrows',
    pair(
      (type) => n(`class Shape { value: ${type} }`),
      'string | number',
      'string',
    ),
    take('new API.Shape().value = 1'),
  ],
  [
    'a property becomes readonly',
    pair(
      (modifier) => n(`interface Shape { ${modifier} value: string }`),
      '',
      'readonly',
    ),
    take('declare const shape: API.Shape; shape.value = "updated"'),
  ],
  [
    'a namespace variable becomes const',
    pair((kind) => n(`export ${kind} value: string;`), 'let', 'const'),
    take('API.value = "updated"'),
  ],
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
    'required class property addition',
    pair((m) => n(`class Shape { id: string; ${m} }`), '', 'name: string'),
    take('const shape: API.Shape = { id: "shape" }'),
  ],
  [
    'named subclass adds a new required member',
    pair(
      (m) =>
        `export declare class Parent { p: string } export declare class Base extends Parent { ${m} }`,
      '',
      'q: string',
    ),
    'import { Base, Parent } from "./api"; const value: Base = new Parent()',
  ],
  ...[
    [
      'resolved mixin base',
      'declare class Parent { p: string } declare function mix<T extends typeof Parent>(base: T): T; export declare class Base extends mix(Parent)',
    ],
    [
      'resolved intersection base',
      'declare const Parent: new () => { p: string } & { r: number }; export declare class Base extends Parent',
    ],
    [
      'resolved merged interface base',
      'interface Parent { p: string } export interface Base extends Parent {} export declare class Base',
    ],
  ].map(
    ([name, declaration]): Fixture => [
      `a new required member with a ${name}`,
      pair((m) => `${declaration} { ${m} }`, '', 'q: string'),
      'import { Base } from "./api"; const existing = { p: "", r: 0 }; const value: Base = existing',
    ],
  ),
  ...['export declare', 'export default'].map(
    (exportClass): Fixture => [
      `${exportClass === 'export default' ? 'default' : 'named'} subclass makes an inherited optional field required`,
      pair(
        (m) =>
          `declare class Parent { p?: string } ${exportClass} class Base extends Parent { ${m} }`,
        '',
        'p: string',
      ),
      `import ${exportClass === 'export default' ? 'Base' : '{ Base }'} from "./api"; const value: Base = {}`,
    ],
  ),
  [
    'named subclass makes an inherited optional field abstract',
    pair(
      (m) =>
        `declare class Parent { p?: string } export declare abstract class Base extends Parent { ${m} }`,
      '',
      'abstract p?: string',
    ),
    'import { Base } from "./api"; class Existing extends Base {}',
  ],
  [
    'abstract class method addition',
    pair((m) => n(`abstract class Base { ${m} }`), '', 'abstract run(): void'),
    take('class Existing extends API.Base {}'),
  ],
  ...[
    ['optional abstract method', 'abstract run?(): void'],
    ['abstract property', 'abstract value: string'],
    ['optional abstract property', 'abstract value?: string'],
    ['abstract accessor', 'abstract get value(): string'],
  ].map(
    ([kind, member]): Fixture => [
      `${kind} addition`,
      pair((m) => n(`abstract class Base { ${m} }`), '', member),
      take('class Existing extends API.Base {}'),
    ],
  ),
  [
    'abstract property becomes implicitly public',
    [
      'export declare abstract class Base { protected abstract value: string }',
      'export declare abstract class Base { abstract value: string }',
    ],
    'import { Base } from "./api"; class Existing extends Base { protected value = "" }',
  ],
  [
    'abstract property in a namespace becomes implicitly public',
    [
      'export declare namespace API { abstract class Base { protected abstract value: string } }',
      'export declare namespace API { abstract class Base { abstract value: string } }',
    ],
    'import { API } from "./api"; class Existing extends API.Base { protected value = "" }',
  ],
  [
    'readonly abstract property becomes implicitly public',
    [
      'export declare abstract class Base { protected abstract readonly value: string }',
      'export declare abstract class Base { abstract readonly value: string }',
    ],
    'import { Base } from "./api"; class Existing extends Base { protected readonly value = "" }',
  ],
  [
    'optional abstract property becomes implicitly public',
    [
      'export declare abstract class Base { protected abstract value?: string }',
      'export declare abstract class Base { abstract value?: string }',
    ],
    'import { Base } from "./api"; class Existing extends Base { protected value?: string }',
  ],
  [
    'abstract property including undefined becomes implicitly public',
    [
      'export declare abstract class Base { protected abstract value: string | undefined }',
      'export declare abstract class Base { abstract value: string | undefined }',
    ],
    'import { Base } from "./api"; class Existing extends Base { protected value: string | undefined }',
  ],
  [
    'private enum rename changes a public function return',
    [
      'declare enum E { X } export { E as Key }; export declare namespace Peer { enum E { X } } export declare function get(): E;',
      'declare enum F { X } export { F as Key }; export declare namespace Peer { enum E { X } } export declare function get(): F;',
    ],
    'import { get, Peer } from "./api"; const value: Peer.E = get()',
  ],
  [
    'private enum rename changes a public interface property',
    [
      'declare enum E { X } export { E as Key }; export declare namespace Peer { enum E { X } } export interface Box { value: E }',
      'declare enum F { X } export { F as Key }; export declare namespace Peer { enum E { X } } export interface Box { value: F }',
    ],
    'import { Box, Peer } from "./api"; declare const box: Box; const value: Peer.E = box.value',
  ],
  [
    'private enum rename changes a public type alias',
    [
      'declare enum E { X } export { E as Key }; export declare namespace Peer { enum E { X } } export type Read = E;',
      'declare enum F { X } export { F as Key }; export declare namespace Peer { enum E { X } } export type Read = F;',
    ],
    'import { Read, Peer } from "./api"; declare const read: Read; const value: Peer.E = read',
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
  [
    'conditional type keeps its rating when covariance is made explicit',
    [
      'export type Shape<T extends string | number> = { value: T extends number ? T : string }',
      'export type Shape<out T extends string | number> = { value: T extends number ? T : string }',
    ],
    'import { Shape } from "./api"; declare const one: Shape<1>; const wide: Shape<string | number> = one',
    '/fixture/index.d.ts',
  ],
  [
    'numeric conditional type keeps its rating when covariance is made explicit',
    [
      'export type Shape<T extends number> = { value: T extends number ? T : never }',
      'export type Shape<out T extends number> = { value: T extends number ? T : never }',
    ],
    'import { Shape } from "./api"; declare const one: Shape<1>; const wide: Shape<number> = one',
    '/fixture/index.d.ts',
  ],
  ...(['interface', 'type alias', 'class'] as const).map((kind): Fixture => {
    const declaration = (variance: string) => {
      const body = `${kind === 'type alias' ? 'type Shape' : `${kind} Shape`}<${variance}T> ${kind === 'type alias' ? '= ' : ''}{ get: () => T; set: (value: T) => void }`
      return n(body)
    }
    return [
      `${kind} keeps its effective invariant variance`,
      [declaration(''), declaration('in out ')],
      take(
        'declare const shape: API.Shape<string>; const value: string = shape.get(); shape.set(value)',
      ),
    ]
  }),
  ...genericDeclarationKinds.map(
    (kind): Fixture => [
      `${kind} type parameter default has equivalent whitespace`,
      [
        genericDeclaration(kind, 'T=string'),
        genericDeclaration(kind, 'T = string'),
      ],
      genericConsumer(kind),
    ],
  ),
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

const nestedRemovalFixtures: Fixture[] = [
  [
    'anonymous default class loses a member',
    pair((m) => `export default class { ${m} }`),
    'import Client from "./api"; new Client().run()',
  ],
  [
    'parenthesized anonymous default class loses a member',
    pair((m) => `export default (class { ${m} })`),
    'import Client from "./api"; new Client().run()',
    'index.ts',
  ],
  [
    'nested parenthesized anonymous default class loses a member',
    pair((m) => `export default (((class { ${m} })))`),
    'import Client from "./api"; new Client().run()',
    'index.ts',
  ],
  [
    'anonymous default class in a satisfies expression loses a member',
    pair(
      (m) => `export default ((class { ${m} }) satisfies { new(): object })`,
    ),
    'import Client from "./api"; new Client().run()',
    'index.ts',
  ],
  [
    'non-null anonymous default class loses a member',
    pair((m) => `export default (class { ${m} })!`),
    'import Client from "./api"; new Client().run()',
    'index.ts',
  ],
  [
    'anonymous default abstract class loses a member',
    pair(
      (m) => `export default abstract class { ${m} }`,
      'protected run(): void',
    ),
    'import Client from "./api"; abstract class Derived extends Client { start() { this.run() } }',
  ],
  [
    'interface in a dotted namespace loses a member',
    pair((m) => `export declare namespace API.Inner { ${shape(m)} }`),
    take('declare const x: API.Inner.Shape; x.run()'),
  ],
  [
    'interface in a deeper dotted namespace loses a member',
    pair((m) => `export declare namespace API.Inner.Deep { ${shape(m)} }`),
    take('declare const x: API.Inner.Deep.Shape; x.run()'),
  ],
  [
    'interface in a nested dotted namespace in source loses a member',
    pair((m) => s(`export namespace Inner.Deep { export ${shape(m)} }`)),
    take('declare const x: API.Inner.Deep.Shape; x.run()'),
    'index.ts',
  ],
  [
    'interface in the first merged namespace block loses a member',
    pair((m) => `${n(shape(m))} ${n('const stable: string;')}`),
    take('declare const x: API.Shape; x.run()'),
  ],
  [
    'interface in the second merged namespace block loses a member',
    pair((m) => `${n('const stable: string;')} ${n(shape(m))}`),
    take('declare const x: API.Shape; x.run()'),
  ],
  [
    'interface in a namespace merged across dotted and braced blocks loses a member',
    pair(
      (m) =>
        `export declare namespace API.Inner { ${shape(m)} } ${n('namespace Inner { const stable: string; }')}`,
    ),
    take('declare const x: API.Inner.Shape; x.run()'),
  ],
  [
    'class exposed through export assignment loses a member',
    pair((m) => `declare class API { ${m} } export = API;`),
    'import API = require("./api.cjs"); new API().run()',
    'index.d.cts',
  ],
  [
    'interface in a namespace exposed through export assignment loses a member',
    pair((m) => `declare namespace API { ${shape(m)} } export = API;`),
    'import API = require("./api.cjs"); declare const x: API.Shape; x.run()',
    'index.d.cts',
  ],
  [
    'qualified class exposed through export assignment loses a member',
    pair(
      (m) =>
        `declare namespace Local { class Client { ${m} } } export = Local.Client;`,
    ),
    'import Client = require("./api.cjs"); new Client().run()',
    'index.d.cts',
  ],
  [
    'class merged with a namespace and exposed through export assignment loses a member',
    pair(
      (m) =>
        `declare class API { ${m} } declare namespace API { const stable: string; } export = API;`,
    ),
    'import API = require("./api.cjs"); new API().run(); const value: string = API.stable;',
    'index.d.cts',
  ],
  [
    'public interface loses a method also declared in a private namespace from an earlier block',
    pair(
      (m) =>
        `${n('namespace Shape { function run(): void } export {};')} ${n(`export ${shape(m)}`)}`,
    ),
    take('declare const x: API.Shape; x.run()'),
  ],
  [
    'public class loses a method also declared in a private namespace from an earlier block',
    pair(
      (m) =>
        `${s('namespace Shape { export function run() {} }')} ${s(`export class Shape { ${m} }`)}`,
      'run() {}',
    ),
    take('new API.Shape().run()'),
    'index.ts',
  ],
  [
    'interface loses a method that shares a name with an export of its merged namespace',
    pair(
      (m) =>
        `${n('namespace Shape { export function run(): void } export const stable: 1;')} ${n(`export ${shape(m)}`)}`,
    ),
    take('declare const x: API.Shape; x.run()'),
  ],
  [
    'namespace loses an export that shares a name with a method of its merged interface',
    pair(
      (m) =>
        `${n(`namespace Shape { ${m} } export const stable: 1;`)} ${n(`export ${shape('run(): void')}`)}`,
      'export function run(): void',
    ),
    take('API.Shape.run()'),
  ],
  [
    'public interface loses a method when a later block declares a private interface of the same name',
    pair((m) => `${s(`export ${shape(m)}`)} ${s(shape(''))}`),
    take('declare const x: API.Shape; x.run()'),
    'index.ts',
  ],
  [
    'public factory exposes a private class distinct from a later block’s class of the same name',
    pair(
      (m) =>
        `${s(`class Local { ${m} } export function make() { return new Local() }`)} ${s('class Local {}')}`,
      'run() {}',
    ),
    take('API.make().run()'),
    'index.ts',
  ],
  [
    'recursive generic return type exposes a private interface from an earlier block',
    pair(
      (m) =>
        `${n(`interface Local { ${m} } type Recursive<T> = { value: T; next: Recursive<{ wrap: T }> }; function get(): Recursive<Local>; export { get };`)} ${n('const stable: 1')}`,
    ),
    take('API.get().value.run()'),
  ],
  [
    'public return type reaches a 2,000-link private interface chain',
    pair((member) => {
      const links = 2000
      const interfaces = Array.from(
        { length: links },
        (_, i) =>
          `interface N${i} { ${i === 0 ? member : ''} next: N${i + 1} }`,
      )
      return `${n(`${interfaces.join('\n')} interface N${links} {} function get(): N0; export { get };`)} ${n('const stable: 1')}`
    }, 'run(): void;'),
    take('API.get().run()'),
  ],
  [
    'public alias on a CommonJS assignment is renamed',
    pair(
      (alias) =>
        `declare class API {} declare namespace API { class Local { run(): void } export { Local as ${alias} }; } export = API;`,
      'Public',
      'Other',
    ),
    'import API = require("./api.cjs"); new API.Public().run()',
    'index.d.cts',
  ],
]

const unchangedFixtures: [
  name: string,
  declarations: string,
  consumer: string,
][] = [
  ...genericDeclarationKinds.map((kind): [string, string, string] => [
    `unchanged generic ${kind}`,
    genericDeclaration(kind, 'T = string'),
    genericConsumer(kind),
  ]),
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

type PolicyFixture = [
  name: string,
  declarations: string[],
  consumer: string,
  expectedRelease: string,
  expectedDiagnostics?: number[],
  filename?: string,
  extraFiles?: Record<string, string>,
]

const inaccessibleClassConsumer =
  'import { API } from "./api"; const value: 0 = API.ok; const key: keyof typeof API = "ok"; // @ts-expect-error Hidden is private\nAPI.Hidden'
const inaccessibleNestedClassConsumer =
  'import { API } from "./api"; const value: 0 = API.ok; const key: keyof typeof API = "ok"; // @ts-expect-error Internal is private\nAPI.Internal.Hidden'

const inaccessibleClassFixtures: PolicyFixture[] = [
  [
    'required property added to a private source namespace class',
    [
      'export namespace API { const ok = 0 as const; class Hidden {} export { ok }; }',
      'export namespace API { const ok = 0 as const; class Hidden { name!: string } export { ok }; }',
    ],
    inaccessibleClassConsumer,
    'minor',
    [],
    'index.ts',
  ],
  [
    'abstract method added to a private source namespace class',
    [
      'export namespace API { const ok = 0 as const; abstract class Hidden {} export { ok }; }',
      'export namespace API { const ok = 0 as const; abstract class Hidden { abstract run(): void } export { ok }; }',
    ],
    inaccessibleClassConsumer,
    'minor',
    [],
    'index.ts',
  ],
  [
    'required property added below a private source namespace',
    [
      'export namespace API { const ok = 0 as const; namespace Internal { export class Hidden {} } export { ok }; }',
      'export namespace API { const ok = 0 as const; namespace Internal { export class Hidden { name!: string } } export { ok }; }',
    ],
    inaccessibleNestedClassConsumer,
    'minor',
    [],
    'index.ts',
  ],
  [
    'abstract method added below a private source namespace',
    [
      'export namespace API { const ok = 0 as const; namespace Internal { export abstract class Hidden {} } export { ok }; }',
      'export namespace API { const ok = 0 as const; namespace Internal { export abstract class Hidden { abstract run(): void } } export { ok }; }',
    ],
    inaccessibleNestedClassConsumer,
    'minor',
    [],
    'index.ts',
  ],
  [
    'required property added to a private ambient namespace class',
    [
      'export declare namespace API { const ok: 0; class Hidden {} export { ok }; }',
      'export declare namespace API { const ok: 0; class Hidden { name: string } export { ok }; }',
    ],
    inaccessibleClassConsumer,
    'minor',
  ],
  [
    'abstract method added to a private ambient namespace class',
    [
      'export declare namespace API { const ok: 0; abstract class Hidden {} export { ok }; }',
      'export declare namespace API { const ok: 0; abstract class Hidden { abstract run(): void } export { ok }; }',
    ],
    inaccessibleClassConsumer,
    'minor',
  ],
  [
    'required property added below a private ambient namespace',
    [
      'export declare namespace API { const ok: 0; namespace Internal { export class Hidden {} } export { ok }; }',
      'export declare namespace API { const ok: 0; namespace Internal { export class Hidden { name: string } } export { ok }; }',
    ],
    inaccessibleNestedClassConsumer,
    'minor',
  ],
  [
    'abstract method added below a private ambient namespace',
    [
      'export declare namespace API { const ok: 0; namespace Internal { export abstract class Hidden {} } export { ok }; }',
      'export declare namespace API { const ok: 0; namespace Internal { export abstract class Hidden { abstract run(): void } } export { ok }; }',
    ],
    inaccessibleNestedClassConsumer,
    'minor',
  ],
]

const exportedSubclassForms = [
  {
    name: 'named subclass',
    type: 'Base',
    imports: '{ Base, Parent }',
    declaration: (body: string, ambient: string) => `export ${ambient}${body}`,
  },
  {
    name: 'namespace subclass',
    type: 'API.Base',
    imports: '{ API, Parent }',
    declaration: (body: string, ambient: string) =>
      `export ${ambient}namespace API { export ${body} }`,
  },
  {
    name: 'aliased subclass',
    type: 'Widget',
    imports: '{ Widget, Parent }',
    declaration: (body: string, ambient: string) =>
      `${ambient}${body} export { Base as Widget }`,
  },
]

const subclassRedeclarationFixtures: PolicyFixture[] =
  exportedSubclassForms.flatMap(({ name, type, imports, declaration }) => {
    const use = `import ${imports} from './api';`
    const concreteConsumer = `${use} const literal: ${type} = { p: '' }; const parent: ${type} = new Parent(); class Existing extends ${type} {}; const value: string = new Existing().p`
    const abstractConsumer = `${use} class Existing extends ${type} { p = ''; run() {} }; const parent: Parent = new Existing(); const child: ${type} = parent; const literal: ${type} = { p: '', run() {} }`
    return (['index.d.ts', 'index.ts'] as const).flatMap((filename) => {
      const ambient = filename === 'index.d.ts' ? 'declare ' : ''
      const concrete = (m: string) =>
        `export ${ambient}class Parent { ${ambient ? 'p: string' : 'p = ""'} } ` +
        declaration(`class Base extends Parent { ${m} }`, ambient)
      const abstract = (m: string) =>
        `export ${ambient}abstract class Parent { abstract p: string; abstract run(): void } ` +
        declaration(`abstract class Base extends Parent { ${m} }`, ambient)
      return [
        ...(ambient
          ? ['p: string']
          : ['declare p: string', 'override p = ""']
        ).map(
          (member): PolicyFixture => [
            `${name} redeclares an inherited concrete field as ${member}`,
            pair(concrete, '', member),
            concreteConsumer,
            'minor',
            [],
            filename,
          ],
        ),
        ...['abstract p: string', 'abstract run(): void'].map(
          (member): PolicyFixture => [
            `${name} restates ${member} in ${filename}`,
            pair(abstract, '', member),
            abstractConsumer,
            'minor',
            [],
            filename,
          ],
        ),
      ]
    })
  })

const unresolvedBaseFixtures: PolicyFixture[] = [
  ...(
    [
      ['name', '"XError"'],
      ['message', '"failure"'],
    ] as const
  ).flatMap(([field, value]) =>
    (['index.d.ts', 'index.ts'] as const).map(
      (filename): PolicyFixture => [
        `unresolved Error base redeclares ${field} in ${filename}`,
        pair(
          (m) =>
            `export ${filename === 'index.d.ts' ? 'declare ' : ''}class XError extends Error { ${m} }`,
          '',
          filename === 'index.d.ts'
            ? `${field}: string`
            : `${field} = ${value}`,
        ),
        `import { XError } from "./api"; const value: XError = new Error(); const field: string = new XError().${field}`,
        'minor',
        [],
        filename,
      ],
    ),
  ),
  ...[
    ['TypeError', 'name: string', 'new TypeError()'],
    ['RangeError', 'message: string', 'new RangeError()'],
    ['Array<string>', 'length: number', '[]'],
  ].map(
    ([base, member, value]): PolicyFixture => [
      `unresolved ${base} base redeclares ${member}`,
      pair(
        (m) => `export declare class Derived extends ${base} { ${m} }`,
        '',
        member,
      ),
      `import { Derived } from "./api"; const value: Derived = ${value}`,
      'minor',
    ],
  ),
  ...[
    [
      'a relative import',
      'import { Parent } from "./base"; export declare class Base extends Parent',
      'base.d.ts',
      'export declare class Parent { p: string }',
    ],
    [
      'a missing package',
      'import { Parent } from "missing-pkg"; export declare class Base extends Parent',
      'missing-pkg.d.ts',
      'declare module "missing-pkg" { export class Parent { p: string } }',
    ],
    [
      'an indirect class base',
      'import { Parent } from "./base"; declare class Middle extends Parent {} export declare class Base extends Middle',
      'base.d.ts',
      'export declare class Parent { p: string }',
    ],
    [
      'an indirect merged interface base',
      'import { Parent } from "./base"; interface Middle extends Parent {} export interface Base extends Middle {} export declare class Base',
      'base.d.ts',
      'export interface Parent { p: string }',
    ],
    [
      'a relative import beside a resolved merged interface',
      'import { Parent } from "./base"; interface Local { r?: string } export interface Base extends Local {} export declare class Base extends Parent',
      'base.d.ts',
      'export declare class Parent { p: string }',
    ],
  ].map(
    ([name, declaration, dependency, support]): PolicyFixture => [
      `unresolved base from ${name} redeclares a field`,
      pair((m) => `${declaration} { ${m} }`, '', 'p: string'),
      'import { Base } from "./api"; const value: Base = { p: "" }',
      'minor',
      [],
      'index.d.ts',
      { [dependency]: support },
    ],
  ),
  [
    'unresolved package base gains a new required field',
    pair(
      (m) =>
        `import { Parent } from "missing-pkg"; export declare class Base extends Parent { ${m} }`,
      '',
      'q: string',
    ),
    'import { Base } from "./api"; const value: Base = { p: "" }',
    'minor',
    [2741],
    'index.d.ts',
    {
      'missing-pkg.d.ts':
        'declare module "missing-pkg" { export class Parent { p: string } }',
    },
  ],
  [
    'unresolved Error base gains an abstract field',
    pair(
      (m) => `export declare abstract class XError extends Error { ${m} }`,
      '',
      'abstract name: string',
    ),
    'import { XError } from "./api"; class Existing extends XError {}',
    'minor',
    [2515],
  ],
  [
    'unresolved any base gains a new required field',
    pair(
      (m) =>
        `declare const Parent: new () => any; export declare class Base extends Parent { ${m} }`,
      '',
      'q: string',
    ),
    'import { Base } from "./api"; const value: Base = {}',
    'minor',
    [2741],
  ],
]

const policyFixtures: PolicyFixture[] = [
  ...unresolvedBaseFixtures,
  ...subclassRedeclarationFixtures,
  [
    'named subclass restates an inherited optional abstract field',
    pair(
      (m) =>
        `declare abstract class Parent { abstract p?: string } export declare abstract class Base extends Parent { ${m} }`,
      '',
      'abstract p?: string',
    ),
    'import { Base } from "./api"; class Existing extends Base { p = "" }; const value: Base = {}',
    'minor',
  ],
  ...(['index.d.ts', 'index.ts'] as const).map(
    (filename): PolicyFixture => [
      `class redeclares a merged interface field in ${filename}`,
      pair(
        (m) =>
          `export interface Client { p: string } export ${filename === 'index.d.ts' ? 'declare ' : ''}class Client { ${m} }`,
        '',
        filename === 'index.d.ts' ? 'p: string' : 'declare p: string',
      ),
      'import { Client } from "./api"; const value: Client = { p: "" }; function write(client: Client) { client.p = "new" }',
      'minor',
      [],
      filename,
    ],
  ),
  [
    'enum member addition',
    pair((member) => n(`enum Result { Stable ${member} }`), '', ', Added'),
    take(
      'function assertNever(value: never): never { throw value } function read(value: API.Result) { switch (value) { case API.Result.Stable: return; default: return assertNever(value) } }',
    ),
    'minor',
    [2345],
  ],
  [
    'optional interface property addition',
    pair((member) => n(shape(member)), '', 'label?: string'),
    take('const shape: API.Shape = {}'),
    'none',
  ],
  [
    'namespace member addition',
    pair(
      (member) => n(`interface Shape {} const stable: string; ${member}`),
      '',
      'const key: string',
    ),
    take('const shape: API.Shape = {}'),
    'minor',
  ],
  [
    'runtime export added to a type-only export',
    pair(
      (modifier) =>
        `declare class Shape { id: string } export ${modifier}{ Shape };`,
      'type ',
      '',
    ),
    'import type { Shape } from "./api"; const shape: Shape = { id: "shape" }',
    'minor',
  ],
  [
    'optional class property addition',
    pair((member) => n(`class Shape { ${member} }`), '', 'label?: string'),
    take('const shape: API.Shape = {}'),
    'minor',
  ],
  [
    'concrete class method addition',
    pair((member) => n(`class Shape { ${member} }`), '', 'run(): void'),
    take('const shape: API.Shape = {}'),
    'minor',
    [2741],
  ],
  [
    'unchanged public alias target',
    [
      n('enum A { Value } enum B { Value } export { A, B, A as Key };'),
      n('enum A { Value } enum B { Value } export { B, A, A as Key };'),
    ],
    take('const value: API.A = API.Key.Value'),
    'none',
  ],
  [
    'enum alias retargeting without another public target path',
    [
      'declare enum A { Value } declare enum B { Value } export { A as Key };',
      'declare enum A { Value } declare enum B { Value } export { B as Key };',
    ],
    'import { Key } from "./api"; const value: Key = Key.Value',
    'none',
  ],
  [
    'all public enum aliases retarget together',
    [
      'declare enum A { Value } declare enum B { Value } export { A as Left, A as Right };',
      'declare enum A { Value } declare enum B { Value } export { B as Left, B as Right };',
    ],
    'import { Left, Right } from "./api"; const value: Left = Right.Value',
    'none',
  ],
  [
    'private enum targets swap between public aliases',
    [
      'declare enum A { Value } declare enum B { Value } export { A as Left, B as Right };',
      'declare enum A { Value } declare enum B { Value } export { B as Left, A as Right };',
    ],
    'import { Left, Right } from "./api"; const left: Left = Left.Value; const right: Right = Right.Value',
    'none',
  ],
  [
    'nested private enum targets swap between public aliases',
    [
      'export declare namespace API { enum A { Value } enum B { Value } export { A as Left, B as Right }; }',
      'export declare namespace API { enum A { Value } enum B { Value } export { B as Left, A as Right }; }',
    ],
    'import { API } from "./api"; const left: API.Left = API.Left.Value; const right: API.Right = API.Right.Value',
    'none',
  ],
  [
    'private enum targets cycle across three public aliases',
    [
      'declare enum A { Value } declare enum B { Value } declare enum C { Value } export { A as One, B as Two, C as Three };',
      'declare enum A { Value } declare enum B { Value } declare enum C { Value } export { B as One, C as Two, A as Three };',
    ],
    'import { One, Two, Three } from "./api"; const one: One = One.Value; const two: Two = Two.Value; const three: Three = Three.Value',
    'none',
  ],
  [
    'two public enum alias groups swap private targets',
    [
      'declare enum A { Value } declare enum B { Value } export { A as Left, A as AlsoLeft, B as Right, B as AlsoRight };',
      'declare enum A { Value } declare enum B { Value } export { B as Left, B as AlsoLeft, A as Right, A as AlsoRight };',
    ],
    'import { Left, AlsoLeft, Right, AlsoRight } from "./api"; const left: Left = AlsoLeft.Value; const right: Right = AlsoRight.Value',
    'none',
  ],
  [
    'enum retargeting inside an inaccessible namespace',
    [
      'export declare namespace API { const ok: 0; namespace Hidden { enum A { X } enum B { X } export { A, B, A as Key }; } export { ok }; }',
      'export declare namespace API { const ok: 0; namespace Hidden { enum A { X } enum B { X } export { A, B, B as Key }; } export { ok }; }',
    ],
    'import { API } from "./api"; const value: 0 = API.ok; const key: keyof typeof API = "ok"; // @ts-expect-error Hidden is private\nAPI.Hidden.Key.X',
    'none',
  ],
  [
    'private class and enum bindings rename together',
    [
      'declare class C { private brand } declare const enum E { X } export { C as Widget, E as Key };',
      'declare class D { private brand } declare const enum F { X } export { D as Widget, F as Key };',
    ],
    'import { Widget, Key } from "./api"; const widget: Widget = new Widget(); const key: Key = Key.X',
    'none',
  ],
  [
    'self-referencing private class and enum bindings rename together',
    [
      'declare class C { private brand; clone(): C } declare const enum E { X } export { C as Widget, E as Key };',
      'declare class D { private brand; clone(): D } declare const enum F { X } export { D as Widget, F as Key };',
    ],
    'import { Widget, Key } from "./api"; const widget = new Widget(); const clone: Widget = widget.clone(); const key: Key = Key.X',
    'none',
  ],
  [
    'private unique symbol and enum bindings rename together',
    [
      'declare const a: unique symbol; declare const enum E { X } export { a as token, E as Key };',
      'declare const b: unique symbol; declare const enum F { X } export { b as token, F as Key };',
    ],
    'import { token, Key } from "./api"; const value: typeof token = token; const key: Key = Key.X',
    'none',
  ],
  [
    'private enum rename with stable public aliases',
    [
      'declare enum E { X } export { E as One, E as Two, E as Three, E as Four };',
      'declare enum F { X } export { F as One, F as Two, F as Three, F as Four };',
    ],
    'import { One, Two, Three, Four } from "./api"; const one: One = Two.X; const three: Three = Four.X',
    'none',
  ],
  [
    'mixed private renames preserve a stable factory return',
    [
      'declare class C { private brand } declare const enum E { X } export { C as Widget, E as Key }; export declare function make(): C;',
      'declare class D { private brand } declare const enum F { X } export { D as Widget, F as Key }; export declare function make(): D;',
    ],
    'import { Widget, Key, make } from "./api"; const widget: Widget = make(); const key: Key = Key.X',
    'none',
  ],
  [
    'mixed private renames preserve a stable interface property',
    [
      'declare class C { private brand } declare const enum E { X } export { C as Widget, E as Key }; export interface Shape { p: C }',
      'declare class D { private brand } declare const enum F { X } export { D as Widget, F as Key }; export interface Shape { p: D }',
    ],
    'import { Widget, Key, Shape } from "./api"; const shape: Shape = { p: new Widget() }; const key: Key = Key.X',
    'none',
  ],
  [
    'mixed private renames preserve a stable derived class',
    [
      'declare class C { private brand } declare const enum E { X } export { C as Widget, E as Key }; export declare class Child extends C {}',
      'declare class D { private brand } declare const enum F { X } export { D as Widget, F as Key }; export declare class Child extends D {}',
    ],
    'import { Widget, Key, Child } from "./api"; const widget: Widget = new Child(); const key: Key = Key.X',
    'none',
  ],
  [
    'mixed private renames preserve a renamed function alias',
    [
      'declare class C { private brand } declare const enum E { X } declare function f(): C; export { C as Widget, E as Key, f as make };',
      'declare class D { private brand } declare const enum F { X } declare function g(): D; export { D as Widget, F as Key, g as make };',
    ],
    'import { Widget, Key, make } from "./api"; const widget: Widget = make(); const key: Key = Key.X',
    'none',
  ],
  [
    'mixed private renames preserve a renamed namespace alias',
    [
      'declare class C { private brand } declare const enum E { X } declare namespace N { function make(): C } export { C as Widget, E as Key, N as API };',
      'declare class D { private brand } declare const enum F { X } declare namespace M { function make(): D } export { D as Widget, F as Key, M as API };',
    ],
    'import { Widget, Key, API } from "./api"; const widget: Widget = API.make(); const key: Key = Key.X',
    'none',
  ],
  [
    'mixed unique symbol rename preserves a stable exported value',
    [
      'declare const a: unique symbol; declare const enum E { X } export { a as token, E as Key }; export declare const value: typeof a;',
      'declare const b: unique symbol; declare const enum F { X } export { b as token, F as Key }; export declare const value: typeof b;',
    ],
    'import { token, Key, value } from "./api"; const result: typeof token = value; const key: Key = Key.X',
    'none',
  ],
  [
    'mixed unique symbol rename preserves a computed property',
    [
      'declare const a: unique symbol; declare const enum E { X } export { a as token, E as Key }; export interface Box { [a]: string }',
      'declare const b: unique symbol; declare const enum F { X } export { b as token, F as Key }; export interface Box { [b]: string }',
    ],
    'import { token, Key, Box } from "./api"; const result: Box = { [token]: "ok" }; const key: Key = Key.X',
    'none',
  ],
  [
    'mixed private renames preserve a stable enum return',
    [
      'declare class C { private brand } declare enum E { X } export { C as Widget, E as Key }; export declare function get(): E;',
      'declare class D { private brand } declare enum F { X } export { D as Widget, F as Key }; export declare function get(): F;',
    ],
    'import { Widget, Key, get } from "./api"; const widget: Widget = new Widget(); const value: Key = get()',
    'none',
  ],
  [
    'nested private class binding rename',
    [
      'export declare namespace API { export namespace Outer { class C { private brand } export { C as Widget } } }',
      'export declare namespace API { export namespace Outer { class D { private brand } export { D as Widget } } }',
    ],
    'import { API } from "./api"; const widget: API.Outer.Widget = new API.Outer.Widget()',
    'none',
  ],
  [
    'nested private class binding rename below an aliased namespace',
    [
      'export declare namespace API { namespace N { class C { private brand } export { C as Widget } } export { N as Outer } }',
      'export declare namespace API { namespace N { class D { private brand } export { D as Widget } } export { N as Outer } }',
    ],
    'import { API } from "./api"; const widget: API.Outer.Widget = new API.Outer.Widget()',
    'none',
  ],
  [
    'nested private class binding rename below an import-equals namespace',
    [
      'export declare namespace API { namespace N { class C { private brand } export { C as Widget } } export import Outer = N }',
      'export declare namespace API { namespace N { class D { private brand } export { D as Widget } } export import Outer = N }',
    ],
    'import { API } from "./api"; const widget: API.Outer.Widget = new API.Outer.Widget()',
    'none',
  ],
  [
    'nested private unique symbol binding rename',
    [
      'export declare namespace API { export namespace Outer { const a: unique symbol; export { a as token } } }',
      'export declare namespace API { export namespace Outer { const b: unique symbol; export { b as token } } }',
    ],
    'import { API } from "./api"; const value: typeof API.Outer.token = API.Outer.token',
    'none',
  ],
  [
    'deeper nested private class binding rename',
    [
      'export declare namespace API { export namespace Outer { export namespace Inner { class C { private brand } export { C as Widget } } } }',
      'export declare namespace API { export namespace Outer { export namespace Inner { class D { private brand } export { D as Widget } } } }',
    ],
    'import { API } from "./api"; const widget: API.Outer.Inner.Widget = new API.Outer.Inner.Widget()',
    'none',
  ],
  [
    'deeper private class binding rename below an aliased namespace',
    [
      'export declare namespace API { namespace N { export namespace Inner { class C { private brand } export { C as Widget } } } export { N as Outer } }',
      'export declare namespace API { namespace N { export namespace Inner { class D { private brand } export { D as Widget } } } export { N as Outer } }',
    ],
    'import { API } from "./api"; const widget: API.Outer.Inner.Widget = new API.Outer.Inner.Widget()',
    'none',
  ],
  [
    'deeper private class binding rename below an import-equals namespace',
    [
      'export declare namespace API { namespace N { export namespace Inner { class C { private brand } export { C as Widget } } } export import Outer = N }',
      'export declare namespace API { namespace N { export namespace Inner { class D { private brand } export { D as Widget } } } export import Outer = N }',
    ],
    'import { API } from "./api"; const widget: API.Outer.Inner.Widget = new API.Outer.Inner.Widget()',
    'none',
  ],
  [
    'deeper nested private unique symbol binding rename',
    [
      'export declare namespace API { export namespace Outer { export namespace Inner { const a: unique symbol; export { a as token } } } }',
      'export declare namespace API { export namespace Outer { export namespace Inner { const b: unique symbol; export { b as token } } } }',
    ],
    'import { API } from "./api"; const value: typeof API.Outer.Inner.token = API.Outer.Inner.token',
    'none',
  ],
  ...inaccessibleClassFixtures,
  [
    'default class redeclares an inherited property with the same type',
    [
      'declare class Parent { p: string } export default class Child extends Parent {}',
      'declare class Parent { p: string } export default class Child extends Parent { p: string }',
    ],
    'import Child from "./api"; const shape: Child = { p: "x" }; const value: string = new Child().p; class Existing extends Child { p = "x" }',
    'minor',
  ],
  [
    'default abstract class redeclares an inherited abstract method',
    [
      'declare abstract class Parent { abstract run(): void } export default abstract class Child extends Parent {}',
      'declare abstract class Parent { abstract run(): void } export default abstract class Child extends Parent { abstract run(): void }',
    ],
    'import Child from "./api"; class Existing extends Child { run() {} }',
    'minor',
  ],
  [
    'default class redeclares an inherited equivalent union alias',
    [
      "type A = 'x' | 'y'; type B = 'x' | 'y'; declare class Parent { p: A } export default class Child extends Parent {}",
      "type A = 'x' | 'y'; type B = 'x' | 'y'; declare class Parent { p: A } export default class Child extends Parent { p: B }",
    ],
    'import Child from "./api"; const shape: Child = { p: "x" }; new Child().p = "y"; class Existing extends Child { p: "x" | "y" = "x" }',
    'minor',
  ],
  [
    'default class redeclares an inherited equivalent intersection alias',
    [
      'type A = { x: string } & { y: number }; type B = { x: string } & { y: number }; declare class Parent { p: A } export default class Child extends Parent {}',
      'type A = { x: string } & { y: number }; type B = { x: string } & { y: number }; declare class Parent { p: A } export default class Child extends Parent { p: B }',
    ],
    'import Child from "./api"; const shape: Child = { p: { x: "x", y: 1 } }; const x: string = new Child().p.x; const y: number = new Child().p.y',
    'minor',
  ],
  [
    'default abstract class redeclares a method with a renamed parameter',
    [
      'declare abstract class Parent { abstract run(x: string): void } export default abstract class Child extends Parent {}',
      'declare abstract class Parent { abstract run(x: string): void } export default abstract class Child extends Parent { abstract run(y: string): void }',
    ],
    'import Child from "./api"; class Existing extends Child { run(x: string) {} } declare const child: Child; child.run("")',
    'minor',
  ],
  [
    'default class redeclares an inherited hyphenated property',
    [
      "declare class Parent { 'x-y': string } export default class Child extends Parent {}",
      "declare class Parent { 'x-y': string } export default class Child extends Parent { 'x-y': string }",
    ],
    'import Child from "./api"; const value: Child = { "x-y": "" }; class Existing extends Child { "x-y" = "" }',
    'minor',
  ],
  [
    'default class redeclares an inherited quoted property',
    [
      'declare class Parent { "key": string } export default class Child extends Parent {}',
      'declare class Parent { "key": string } export default class Child extends Parent { "key": string }',
    ],
    'import Child from "./api"; const value: Child = { key: "" }; class Existing extends Child { key = "" }',
    'minor',
  ],
  [
    'default class redeclares an inherited computed numeric property',
    [
      'declare class Parent { [1]: string } export default class Child extends Parent {}',
      'declare class Parent { [1]: string } export default class Child extends Parent { [1]: string }',
    ],
    'import Child from "./api"; const value: Child = { 1: "" }; class Existing extends Child { 1 = "" }',
    'minor',
  ],
  [
    'default class redeclares an inherited unique symbol property',
    [
      'export declare const key: unique symbol; declare class Parent { [key]: string } export default class Child extends Parent {}',
      'export declare const key: unique symbol; declare class Parent { [key]: string } export default class Child extends Parent { [key]: string }',
    ],
    'import Child, { key } from "./api"; const value: Child = { [key]: "" }; class Existing extends Child { [key] = "" }',
    'minor',
  ],
]

const compatibleFixtures: Fixture[] = [
  ...[
    ['a trailing semicolon', 'string', 'string;', 'string', '""'],
    ['an inline comment', 'string', '/* UTF-8 */ string', 'string', '""'],
    ['a parenthesized type', 'string', '(string)', 'string', '""'],
    ['generic array syntax', 'string[]', 'Array<string>', 'string[]', '[]'],
  ].map(
    ([edit, before, after, type, initializer]): Fixture => [
      `an abstract property uses ${edit}`,
      pair(
        (m) => `export abstract class Base { abstract p: ${m} }`,
        before,
        after,
      ),
      `import { Base } from './api'; class Existing extends Base { p: ${type} = ${initializer} }; export const value: ${type} = new Existing().p`,
      'index.ts',
    ],
  ),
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

const preservedRatingFixtures: [
  name: string,
  declarations: string[],
  consumer: string,
  releaseType: string,
][] = [
  [
    'an equivalent default retires its old private namespace',
    [
      'declare namespace Hidden { export const options: { run(): void } } export interface Shape<T = typeof Hidden.options> { value: T }',
      'declare namespace Hidden { export const options: { other(): void } } export interface Shape<T = { run(): void }> { value: T }',
    ],
    'import { Shape } from "./api"; declare const x: Shape; x.value.run()',
    'minor',
  ],
  ...['T[]', '[T, T]'].map((argument): [string, string[], string, string] => [
    `a recursive Tree default expands to ${argument}`,
    recursiveDefault(argument),
    'import { Shape } from "./api"; declare const shape: Shape; const child: string = shape.value.children[0].value[0]',
    'minor',
  ]),
  [
    'distinct defaults reach a shared event schema',
    sharedDefaultSchemas(4, 12),
    'import { Operation0, Operation3 } from "./api"; declare const first: Operation0, last: Operation3; const a: string = first.options.schemas.field0.requestId, b: string = last.options.schemas.field0.requestId',
    'minor',
  ],
  [
    'distinct route defaults switch to their shared generic base',
    sharedDefaultSchemas(4, 12, true),
    'import { Operation0, Operation3 } from "./api"; declare const first: Operation0, last: Operation3; const a: string = first.options.schemas.event0.options.requestId, b: string = last.options.schemas.event0.options.requestId',
    'major',
  ],
  ...(
    [
      [
        'indexed namespace member',
        (field: string) =>
          `declare namespace Defaults { const options: { ${field}: string } }`,
        '(typeof Defaults)["options"]',
      ],
      [
        'namespace-merged class instance',
        (field: string) => `declare class Defaults { ${field}: string }`,
        'Defaults',
      ],
      [
        'indexed static member of a namespace-merged class',
        (field: string) =>
          `declare class Defaults { static options: { ${field}: string } }`,
        '(typeof Defaults)["options"]',
      ],
    ] as const
  ).map(([name, setup, oldDefault]): [string, string[], string, string] => {
    const prefix = (field: string) =>
      `export {}; ${setup(field)} declare namespace Defaults { const version: string }`
    return [
      `default migration from a changed ${name} preserves the old shape`,
      [
        `${prefix('path')} export interface Shape<T = ${oldDefault}> { readonly value: T }`,
        `${prefix('url')} interface LegacyOptions { path: string } export interface Shape<T = LegacyOptions> { readonly value: T }`,
      ],
      'import { Shape } from "./api"; declare const shape: Shape; const path: string = shape.value.path',
      'minor',
    ]
  }),
  ...(['interface', 'type alias', 'class'] as const).map(
    (kind): [string, string[], string, string] => {
      const shape = (defaultType: string) =>
        kind === 'interface'
          ? `export interface Shape<T = ${defaultType}> { readonly value: T }`
          : kind === 'type alias'
            ? `export type Shape<T = ${defaultType}> = { readonly value: T }`
            : `export declare class Shape<T = ${defaultType}> { readonly value: T }`
      return [
        `${kind} default ignores a changed transitive private alias`,
        [
          `export {}; type B = { x: string; y: number }; type A = B; ${shape('A')}`,
          `export {}; type B = number; type A = B; ${shape('{ y: number; x: string }')}`,
        ],
        'import { Shape } from "./api"; declare const shape: Shape; const value: string = shape.value.x',
        'minor',
      ]
    },
  ),
  [
    'typeof default ignores a changed transitive private alias',
    [
      'export {}; type B = { x: string; y: number }; declare const value: B; export interface Shape<T = typeof value> { readonly result: T }',
      'export {}; type B = number; declare const value: B; export interface Shape<T = { y: number; x: string }> { readonly result: T }',
    ],
    'import { Shape } from "./api"; declare const shape: Shape; const value: string = shape.result.x',
    'minor',
  ],
  [
    'qualified typeof default ignores a changed container instantiation',
    [
      'export interface Box<T> { value: T } declare const defaults: Box<{ path: string }>; export interface Shape<T = typeof defaults.value> { readonly value: T }',
      'export interface Box<T> { value: T } declare const defaults: Box<{ url: string }>; interface LegacyOptions { path: string } export interface Shape<T = LegacyOptions> { readonly value: T }',
    ],
    'import { Shape } from "./api"; declare const shape: Shape; const path: string = shape.value.path',
    'minor',
  ],
  [
    'nested qualified typeof default ignores a changed container instantiation',
    [
      'export interface Box<T> { value: T } declare const defaults: { request: Box<{ path: string }> }; export interface Shape<T = typeof defaults.request.value> { readonly value: T }',
      'export interface Box<T> { value: T } declare const defaults: { request: Box<{ url: string }> }; interface LegacyOptions { path: string } export interface Shape<T = LegacyOptions> { readonly value: T }',
    ],
    'import { Shape } from "./api"; declare const shape: Shape; const path: string = shape.value.path',
    'minor',
  ],
  [
    'merged namespace typeof default ignores a changed container instantiation',
    [
      'export interface Box<T> { value: T } declare namespace Defaults { const options: Box<{ path: string }> } declare namespace Defaults { const version: string } export interface Shape<T = typeof Defaults.options.value> { readonly value: T }',
      'export interface Box<T> { value: T } declare namespace Defaults { const options: Box<{ url: string }> } declare namespace Defaults { const version: string } interface LegacyOptions { path: string } export interface Shape<T = LegacyOptions> { readonly value: T }',
    ],
    'import { Shape } from "./api"; declare const shape: Shape; const path: string = shape.value.path',
    'minor',
  ],
  [
    'nested merged namespace indexed default preserves the old shape',
    [
      'export {}; declare namespace Defaults { namespace Inner { const options: { path: string } } } declare namespace Defaults { const version: string } export interface Shape<T = (typeof Defaults.Inner)["options"]> { readonly value: T }',
      'export {}; declare namespace Defaults { namespace Inner { const options: { url: string } } } declare namespace Defaults { const version: string } interface LegacyOptions { path: string } export interface Shape<T = LegacyOptions> { readonly value: T }',
    ],
    'import { Shape } from "./api"; declare const shape: Shape; const path: string = shape.value.path',
    'minor',
  ],
  [
    'dotted merged namespace typeof default preserves the old shape',
    [
      'export interface Box<T> { value: T } declare namespace Defaults.Inner { const options: Box<{ path: string }> } declare namespace Defaults { const version: string } export interface Shape<T = typeof Defaults.Inner.options.value> { readonly value: T }',
      'export interface Box<T> { value: T } declare namespace Defaults.Inner { const options: Box<{ url: string }> } declare namespace Defaults { const version: string } interface LegacyOptions { path: string } export interface Shape<T = LegacyOptions> { readonly value: T }',
    ],
    'import { Shape } from "./api"; declare const shape: Shape; const path: string = shape.value.path',
    'minor',
  ],
  [
    'qualified typeof migration can expose the new container instantiation',
    [
      'export interface Box<T> { value: T } declare const defaults: Box<{ path: string }>; export interface Shape<T = typeof defaults.value> { readonly value: T }',
      'export interface Box<T> { value: T } declare const defaults: Box<{ url: string }>; interface LegacyOptions { path: string } export declare function createOptions(): typeof defaults.value; export interface Shape<T = LegacyOptions> { readonly value: T }',
    ],
    'import { Shape } from "./api"; declare const shape: Shape; const path: string = shape.value.path',
    'minor',
  ],
  [
    'equivalent default ignores an escaped probe-name decoy',
    [
      'export {}; export interface Shape<T = { "x": string; "y": number }> { readonly value: T } interface Decoy<\\u005f_ApiExtractorToolsPreviousDefault0 = number> {}',
      'export {}; export interface Shape<T = { "y": number; "x": string }> { readonly value: T } interface Decoy<\\u005f_ApiExtractorToolsPreviousDefault0 = number> {}',
    ],
    'import { Shape } from "./api"; declare const shape: Shape; const value: string = shape.value.x',
    'minor',
  ],
  [
    'equivalent defaults ignore an escaped decoy beside a second parameter',
    [
      'export {}; export interface Shape<T = { "x": string; "y": number }, U = { "a": string; "b": number },> { readonly value: [T, U] } interface Decoy<\\u005f_ApiExtractorToolsPreviousDefault1 = number> {}',
      'export {}; export interface Shape<T = { "y": number; "x": string }, U = { "b": number; "a": string },> { readonly value: [T, U] } interface Decoy<\\u005f_ApiExtractorToolsPreviousDefault1 = number> {}',
    ],
    'import { Shape } from "./api"; declare const shape: Shape; const x: string = shape.value[0].x; const a: string = shape.value[1].a',
    'minor',
  ],
  ...(['interface', 'type alias', 'class'] as const).map(
    (kind): [string, string[], string, string] => {
      const declaration = (aliasType: string, defaultType: string) => {
        const shape =
          kind === 'interface'
            ? `export interface Shape<T = ${defaultType}> { readonly value: T }`
            : kind === 'type alias'
              ? `export type Shape<T = ${defaultType}> = { readonly value: T }`
              : `export declare class Shape<T = ${defaultType}> { readonly value: T }`
        return `export {}; type A = ${aliasType}; ${shape}`
      }
      return [
        `${kind} default keeps its type when a private alias changes`,
        [declaration('string', 'A'), declaration('number', 'string')],
        'import { Shape } from "./api"; declare const shape: Shape; const value: string = shape.value',
        'minor',
      ]
    },
  ),
  [
    'an interface default gains an equivalent object intersection',
    [
      n(
        'interface Internal { x: string } interface Shape<T = Internal> { readonly value: T }',
      ),
      n(
        'interface Internal { x: string } interface Shape<T = Internal & object> { readonly value: T }',
      ),
    ],
    take('declare const shape: API.Shape; const value: string = shape.value.x'),
    'minor',
  ],
  [
    'a merged interface default gains an equivalent object intersection',
    [
      n(
        'interface Internal { x: string } interface Internal { y: number } interface Shape<T = Internal> { readonly value: T }',
      ),
      n(
        'interface Internal { x: string } interface Internal { y: number } interface Shape<T = Internal & object> { readonly value: T }',
      ),
    ],
    take(
      'declare const shape: API.Shape; const x: string = shape.value.x; const y: number = shape.value.y',
    ),
    'minor',
  ],
  [
    'a default is respelled from a direct alias',
    [
      n('type Text = string; interface Shape<T = Text> { value: T }'),
      n('type Text = string; interface Shape<T = string> { value: T }'),
    ],
    take('declare const shape: API.Shape; const value: string = shape.value'),
    'minor',
  ],
  [
    'a default is respelled from an alias of an alias',
    [
      n(
        'type Base = string; type Text = Base; interface Shape<T = Text> { value: T }',
      ),
      n(
        'type Base = string; type Text = Base; interface Shape<T = string> { value: T }',
      ),
    ],
    take('declare const shape: API.Shape; const value: string = shape.value'),
    'minor',
  ],
  [
    'an object default is respelled from an alias',
    [
      n('type Text = { text: string }; interface Shape<T = Text> { value: T }'),
      n(
        'type Text = { text: string }; interface Shape<T = { text: string }> { value: T }',
      ),
    ],
    take(
      'declare const shape: API.Shape; const value: string = shape.value.text',
    ),
    'minor',
  ],
  ...genericDeclarationKinds.map((kind): [string, string[], string, string] => [
    `${kind} gains a defaulted type parameter`,
    [genericDeclaration(kind, 'T'), genericDeclaration(kind, 'T, U = unknown')],
    genericConsumer(kind, '<string>'),
    kind === 'function' ? 'major' : 'minor',
  ]),
  ...genericDeclarationKinds.map((kind): [string, string[], string, string] => [
    `${kind} type parameter is consistently renamed`,
    [genericDeclaration(kind, 'T'), genericDeclaration(kind, 'U', 'U')],
    genericConsumer(kind, '<string>'),
    'major',
  ]),
  ...(
    [
      ['a redundant literal union member', 'string | "value"'],
      ['a redundant never union member', 'string | never'],
      ['an any union member', 'string | any'],
      ['a duplicate union constituent', 'string | string'],
    ] as const
  ).map(([name, after]): [string, string[], string, string] => [
    name,
    pair((type) => n(`const value: ${type};`), 'string', after),
    take('const value: string = API.value'),
    'minor',
  ]),
  [
    'a redundant never union member on a unique symbol',
    pair(
      (suffix) =>
        n(`const token: unique symbol; const value: typeof token ${suffix};`),
      '',
      '| never',
    ),
    take('const value: typeof API.token = API.value'),
    'minor',
  ],
  [
    'a redundant never union member on a private-brand class',
    pair(
      (suffix) =>
        n(
          `class Brand { private brand: string } const value: Brand ${suffix};`,
        ),
      '',
      '| never',
    ),
    take('const value: API.Brand = API.value'),
    'minor',
  ],
  [
    'a redundant never union member on a generic property',
    pair(
      (suffix) => n(`interface Shape<T> { value: T ${suffix} }`),
      '',
      '| never',
    ),
    take(
      'declare const shape: API.Shape<string>; const value: string = shape.value',
    ),
    'minor',
  ],
  [
    'a redundant never union member on an enum value',
    pair(
      (suffix) => n(`enum Status { Ready } const value: Status ${suffix};`),
      '',
      '| never',
    ),
    take('const value: API.Status = API.value'),
    'minor',
  ],
  [
    'a redundant class subtype union member',
    pair(
      (suffix) =>
        n(
          `class Base { base: string } class Derived extends Base { child: string } const value: Base ${suffix};`,
        ),
      '',
      '| Derived',
    ),
    take('const value: API.Base = API.value'),
    'minor',
  ],
  [
    'a redundant interface subtype union member',
    pair(
      (suffix) =>
        n(
          `interface Base { base: string } interface Derived extends Base { child: string } const value: Base ${suffix};`,
        ),
      '',
      '| Derived',
    ),
    take('const value: API.Base = API.value'),
    'minor',
  ],
  [
    'a redundant anonymous structural subtype union member',
    pair(
      (suffix) => n(`const value: { base: string } ${suffix};`),
      '',
      '| { base: string; child: string }',
    ),
    take('const value: { base: string } = API.value'),
    'minor',
  ],
  [
    'a parameter type widens',
    pair(
      (type) => n(`function accept(value: ${type}): void;`),
      'string',
      'string | number',
    ),
    take('API.accept("value")'),
    'major',
  ],
  [
    'readonly is removed from a property',
    pair(
      (modifier) => n(`interface Shape { ${modifier} value: string }`),
      'readonly',
      '',
    ),
    take('declare const shape: API.Shape; const value: string = shape.value'),
    'major',
  ],
  [
    'a protected property becomes public',
    pair(
      (visibility) => n(`class Shape { ${visibility} value: string }`),
      'protected',
      'public',
    ),
    take('class Derived extends API.Shape { read() { return this.value } }'),
    'major',
  ],
  [
    'a namespace constant becomes mutable',
    pair((kind) => n(`export ${kind} value: string;`), 'const', 'let'),
    take('const value: string = API.value'),
    'none',
  ],
  [
    'an optional interface property is added',
    pair(
      (member) => n(`interface Shape { stable: string; ${member} }`),
      '',
      'value?: string;',
    ),
    take('const shape: API.Shape = { stable: "value" }'),
    'none',
  ],
  [
    'a class property is unchanged',
    [n('class Shape { value: string }'), n('class Shape { value: string }')],
    take('const value: string = new API.Shape().value'),
    'none',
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

function consumerErrors(
  source: string,
  consumer: string,
  filename: string,
  extraFiles: Record<string, string> = {},
) {
  let declarations = source
  if (filename === 'index.ts') {
    const program = compile({ ...extraFiles, 'api.ts': source }, true)
    const emit = program.emit(undefined, (_, text) => {
      declarations = text
    })
    expect(emit.emitSkipped).toBe(false)
    expect(declarations).not.toBe(source)
  }
  const declarationFile = filename.endsWith('.d.cts') ? 'api.d.cts' : 'api.d.ts'
  const program = compile({
    ...extraFiles,
    [declarationFile]: declarations,
    'consumer.ts': consumer,
  })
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

function analyzeConsumerBreak(
  before: string,
  after: string,
  consumer: string,
  filename = 'index.d.ts',
) {
  expect(consumerErrors(before, consumer, filename)).toEqual([])
  expect(consumerErrors(after, consumer, filename)).not.toEqual([])
  return analyzeChanges(before, after, ts, {
    parseOptions: { filename },
  })
}

it.each(fixtures)(
  '%s recommends a major release when the consumer stops compiling',
  (_, [before, after], consumer, filename) => {
    expect(['major', 'forbidden']).toContain(
      analyzeConsumerBreak(before!, after!, consumer, filename).releaseType,
    )
  },
  // Compiling large fixtures (such as the 1,500-overload list) is slow under
  // coverage instrumentation, so the table gets more than the 5 s default.
  30_000,
)

it.each(nestedRemovalFixtures)(
  '%s recommends a major release when the consumer stops compiling',
  (_, [before, after], consumer, filename) => {
    expect(
      analyzeConsumerBreak(before!, after!, consumer, filename).releaseType,
    ).toBe('major')
  },
)

it.each(['interface', 'namespace'])(
  'ignores removal from an inaccessible %s in an earlier namespace block',
  (kind) => {
    const [before, after] = pair(
      (m) =>
        `${n(`${kind} Hidden { ${m} } export {};`)} ${n('const stable: 1')}`,
      kind === 'namespace' ? 'function run(): void' : 'run(): void',
    )
    const filename = 'index.d.ts'
    const consumer = take('const stable: 1 = API.stable')
    for (const source of [before!, after!]) {
      expect(consumerErrors(source, consumer, filename)).toEqual([])
      expect(
        consumerErrors(source, take('declare const x: API.Hidden'), filename),
      ).toEqual([2694])
    }
    expect(analyzeChanges(before!, after!, ts).releaseType).toBe('none')
  },
)

it.each([
  {
    name: 'as expression',
    before:
      'export default ((class { run(): string { return "ok" } }) as { new(): object })',
    after: 'export default ((class {}) as { new(): object })',
  },
  {
    name: 'angle-bracket assertion',
    before:
      'export default (<{ new(): object }>(class { run(): string { return "ok" } }))',
    after: 'export default (<{ new(): object }>(class {}))',
  },
])('ignores a class member hidden by an $name', ({ before, after }) => {
  const consumer =
    'import Client from "./api"; const value: object = new Client()'
  const filename = 'index.ts'
  expect(consumerErrors(before, consumer, filename)).toEqual([])
  expect(consumerErrors(after, consumer, filename)).toEqual([])
  expect(
    analyzeChanges(before, after, ts, { parseOptions: { filename } })
      .releaseType,
  ).toBe('none')
})

it('reports the removed method under its public alias on a CommonJS assignment', () => {
  const [before, after] = pair(
    (m) =>
      `declare class API {} declare namespace API { class Local { ${m} } export { Local as Public }; } export = API;`,
  )
  const analysis = analyzeConsumerBreak(
    before!,
    after!,
    'import API = require("./api.cjs"); new API.Public().run()',
    'index.d.cts',
  )
  expect(analysis.releaseType).toBe('major')
  expect(
    createASTComparisonReport(analysis.results).byReleaseType.major.map(
      ({ path }) => path,
    ),
  ).toEqual(['["export="].Public.run'])
})

it.each([
  {
    name: 'using braces in a dotted namespace',
    before: `export declare namespace API.Inner { ${shape('run(): void')} }`,
    after: n(`namespace Inner { ${shape('run(): void')} }`),
    consumer: take('declare const x: API.Inner.Shape; x.run()'),
    release: 'minor',
  },
  {
    name: 'consolidating merged namespace blocks',
    before: `${n(shape('run(): void'))} ${n('const stable: 1')}`,
    after: n(`${shape('run(): void')} const stable: 1`),
    consumer: take('declare const x: API.Shape; x.run()'),
    release: 'minor',
  },
  {
    name: 'naming a previously anonymous default class',
    before: 'export default class { run(): void }',
    after: 'export default class Client { run(): void }',
    consumer: 'import Client from "./api"; new Client().run()',
    release: 'minor',
  },
  {
    name: 'renaming a namespace exposed through export assignment',
    before:
      'declare namespace A { interface Shape { run(): void } } export = A;',
    after:
      'declare namespace B { interface Shape { run(): void } } export = B;',
    consumer:
      'import API = require("./api.cjs"); declare const x: API.Shape; x.run()',
    // With export =, importers never see the namespace's own name, and the
    // consumer compiles before and after, so the rename is not breaking.
    release: 'none',
    filename: 'index.d.cts',
  },
])(
  'retains the release recommendation when $name',
  ({ before, after, consumer, release, filename = 'index.d.ts' }) => {
    expect(consumerErrors(before, consumer, filename)).toEqual([])
    expect(consumerErrors(after, consumer, filename)).toEqual([])
    expect(
      analyzeChanges(before, after, ts, { parseOptions: { filename } })
        .releaseType,
    ).toBe(release)
  },
)

it.each([
  {
    name: 'a named class',
    declarations: pair(
      (m) => `export declare abstract class Base { ${m} }`,
      'abstract p: string',
    ),
    consumer:
      'import { Base } from "./api"; export function write(x: Base) { x.p = "" }',
  },
  {
    name: 'an optional property',
    declarations: pair(
      (m) => `export declare abstract class Base { ${m} }`,
      'abstract p?: string',
    ),
    consumer:
      'import { Base } from "./api"; export function write(x: Base) { x.p = "" }',
  },
  {
    name: 'a default-exported class',
    declarations: pair(
      (m) => `export default abstract class Base { ${m} }`,
      'abstract p: string',
    ),
    consumer:
      'import Base from "./api"; export function write(x: Base) { x.p = "" }',
  },
  {
    name: 'a class in a namespace',
    declarations: pair(
      (m) => n(`abstract class Base { ${m} }`),
      'abstract p: string',
    ),
    consumer: take('export function write(x: API.Base) { x.p = "" }'),
  },
])(
  'the write-only policy rates abstract property removal as major for $name',
  ({ declarations: [before, after], consumer }) => {
    expect(consumerErrors(before!, consumer, 'index.d.ts')).toEqual([])
    expect(consumerErrors(after!, consumer, 'index.d.ts')).toEqual([2339])
    const result = analyzeChanges(before!, after!, ts, {
      policy: semverWriteOnlyPolicy,
    })
    expect(result.releaseType).toBe('major')
  },
)

it.each(policyFixtures)(
  '%s keeps the established release recommendation',
  (
    _,
    [before, after],
    consumer,
    expectedRelease,
    expectedDiagnostics = [],
    filename = 'index.d.ts',
    extraFiles,
  ) => {
    expect(consumerErrors(before!, consumer, filename, extraFiles)).toEqual([])
    expect(consumerErrors(after!, consumer, filename, extraFiles)).toEqual(
      expectedDiagnostics,
    )
    const result = analyzeChanges(before!, after!, ts, {
      parseOptions: { filename },
    })
    expect(result.releaseType).toBe(expectedRelease)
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
  const path = /\*\*\[MAJOR\]\*\* (`{1,80})(.+?)\1 \(variable\)/.exec(
    markdown,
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

it.each(preservedRatingFixtures)(
  '%s keeps its existing release recommendation when the consumer still compiles',
  (_, [before, after], consumer, releaseType) => {
    expect(consumerErrors(before!, consumer, 'index.d.ts')).toEqual([])
    expect(consumerErrors(after!, consumer, 'index.d.ts')).toEqual([])
    expect(analyzeChanges(before!, after!, ts).releaseType).toBe(releaseType)
  },
)

it(
  'compares 500 equivalent generic defaults within bounded time',
  { timeout: 20_000 },
  () => {
    const api = (defaultType: string) =>
      `type Text = string;\n${Array.from(
        { length: 500 },
        (_, index) =>
          `export interface Shape${index}<T = ${defaultType}> { readonly value: T }`,
      ).join('\n')}`
    let programCount = 0
    const instrumentedTs = Object.create(ts, {
      createProgram: {
        value: (...args: Parameters<typeof ts.createProgram>) => {
          programCount++
          return Reflect.apply(ts.createProgram, ts, args)
        },
      },
    }) as typeof ts

    const start = performance.now()
    const result = analyzeChanges(api('Text'), api('string'), instrumentedTs)
    const duration = performance.now() - start

    expect(result.releaseType).toBe('minor')
    expect(programCount).toBeLessThanOrEqual(3)
    expect(duration).toBeLessThan(10_000)
  },
)

it('does not create variance probe files when annotations are unchanged', () => {
  let varianceProbeFiles = 0
  const instrumentedTs = Object.create(ts, {
    createSourceFile: {
      value: (...args: Parameters<typeof ts.createSourceFile>) => {
        if (args[0].includes('__api-extractor-tools-variance-probes')) {
          varianceProbeFiles++
        }
        return Reflect.apply(ts.createSourceFile, ts, args)
      },
    },
  }) as typeof ts
  const declaration = (defaultType: string) =>
    `type Text = string; ${Array.from(
      { length: 25 },
      (_, index) =>
        `export interface Shape${index}<T = ${defaultType}> { readonly value: T }`,
    ).join('\n')}`

  analyzeChanges(declaration('Text'), declaration('string'), instrumentedTs)

  expect(varianceProbeFiles).toBe(0)
})

it('visits qualified default symbols linearly when defaults share a type', () => {
  const countSymbolLookups = (count: number) => {
    let symbolLookups = 0
    const instrumentedTs = Object.create(ts, {
      createProgram: {
        value: (...args: Parameters<typeof ts.createProgram>) => {
          const program = Reflect.apply(ts.createProgram, ts, args)
          return Object.create(program, {
            getTypeChecker: {
              value: () => {
                const checker = program.getTypeChecker()
                return Object.create(checker, {
                  getSymbolAtLocation: {
                    value: (
                      ...symbolArgs: Parameters<
                        typeof checker.getSymbolAtLocation
                      >
                    ) => {
                      symbolLookups++
                      return checker.getSymbolAtLocation(...symbolArgs)
                    },
                  },
                }) as ts.TypeChecker
              },
            },
          }) as ts.Program
        },
      },
    }) as typeof ts
    const declaration = (defaultType: string) => `
      export {};
      declare namespace Models {
        interface Options { requestId: string }
        ${Array.from(
          { length: count },
          (_, index) =>
            `interface Model${index} { id: string; name: string; enabled?: boolean }`,
        ).join('\n')}
      }
      ${Array.from(
        { length: count },
        (_, index) =>
          `export interface Operation${index}<T = ${defaultType}> { readonly options: T }`,
      ).join('\n')}
    `

    const result = analyzeChanges(
      declaration('Models.Options'),
      declaration('Models.Options & object'),
      instrumentedTs,
    )
    expect(result.releaseType).toBe('minor')
    return symbolLookups
  }

  const smallerWork = countSymbolLookups(20)
  const largerWork = countSymbolLookups(40)
  expect(largerWork).toBeLessThanOrEqual(smallerWork * 3)
})

it('renders shared schemas once per checker across distinct defaults', () => {
  const small = countDefaultRenderingWork(sharedDefaultSchemas(20, 60))
  const large = countDefaultRenderingWork(sharedDefaultSchemas(40, 120))

  expect(small.releaseType).toBe('minor')
  expect(large.releaseType).toBe('minor')
  expect(small.memberLookups).toBeGreaterThanOrEqual(60)
  expect(large.memberLookups).toBeLessThanOrEqual(small.memberLookups * 3)
  expect(large.memberLookups).toBeLessThanOrEqual(4 * (120 + 4 * 40))
})

it.each(['T[]', '[T, T]'])(
  'bounds rendering work for recursive Tree<%s> defaults',
  (argument) => {
    const limit = 48
    const work = countDefaultRenderingWork(recursiveDefault(argument), limit)

    expect(work.releaseType).toBe('minor')
    expect(work.typeNodes).toBeGreaterThan(0)
    expect(work.typeNodes).toBeLessThanOrEqual(limit)
    expect(work.memberLookups).toBeLessThanOrEqual(limit)
  },
)

it(
  'checks an unresolved default probe without whole-file diagnostics',
  { timeout: 20_000 },
  () => {
    let semanticDiagnosticRequests = 0
    const instrumentedTs = Object.create(ts, {
      createProgram: {
        value: (...args: Parameters<typeof ts.createProgram>) => {
          const program = Reflect.apply(ts.createProgram, ts, args)
          return Object.create(program, {
            getSemanticDiagnostics: {
              value: (
                ...diagnosticArgs: Parameters<
                  typeof program.getSemanticDiagnostics
                >
              ) => {
                semanticDiagnosticRequests++
                return program.getSemanticDiagnostics(...diagnosticArgs)
              },
            },
          }) as ts.Program
        },
      },
    }) as typeof ts
    const prefix = `
      export {};
      type Without<A, B> = A extends B ? never : A;
      type Permutations<A, B = A> = [A] extends [never]
        ? []
        : B extends B
          ? [B, ...Permutations<Without<A, B>>]
          : never;
      type Check<T extends [number, number, number, number, number, number, number, number]> = T;
      type Checked = Check<Permutations<0 | 1 | 2 | 3 | 4 | 5 | 6 | 7>>;
    `
    const result = analyzeChanges(
      `${prefix} type Old = { "x": string; "y": number }; export declare function read<T = Old>(): T;`,
      `${prefix} export declare function read<T = { "y": number; "x": string }>(): T;`,
      instrumentedTs,
    )

    expect(result.releaseType).toBe('major')
    expect(semanticDiagnosticRequests).toBe(0)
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
