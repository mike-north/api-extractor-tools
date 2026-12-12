/** Export forms are checked against the signatures TypeScript emits. */
import { RuleTester } from '@typescript-eslint/rule-tester'
import * as parser from '@typescript-eslint/parser'
import ts from 'typescript'
import { Linter } from 'eslint'
import { afterAll, describe, expect, it } from 'vitest'
import { forgottenExport } from '../../src/rules/forgotten-export'

RuleTester.afterAll = afterAll
RuleTester.describe = describe
RuleTester.it = it

/** Each expected fragment describes the public declaration emitted for the fixture. */
const cases = [
  {
    name: 'default function',
    code: 'export default function make(x: Hidden): void {}',
    fragment: 'function make(x: Hidden): void',
    exportedName: 'make',
  },
  {
    name: 'default function overload',
    code: 'export default function make(x: Hidden): void; export default function make(x: unknown): void {}',
    fragment: 'function make(x: Hidden): void',
    exportedName: 'make',
  },
  {
    name: 'anonymous default function',
    code: 'export default function (x: Hidden): void {}',
    fragment: 'function (x: Hidden): void',
    exportedName: 'default',
  },
  {
    name: 'default class',
    code: 'export default class Holder { value!: Hidden }',
    fragment: 'value: Hidden',
    exportedName: 'Holder',
  },
  {
    name: 'anonymous default class',
    code: 'export default class { value!: Hidden }',
    fragment: 'value: Hidden',
    exportedName: 'default',
  },
  {
    name: 'local function',
    code: 'function make(x: Hidden): void {} export { make }',
    fragment: 'function make(x: Hidden): void',
    exportedName: 'make',
  },
  {
    name: 'local function overload',
    code: 'function make(x: Hidden): void; function make(x: unknown): void {} export { make }',
    fragment: 'function make(x: Hidden): void',
    exportedName: 'make',
  },
  {
    name: 'export before declaration',
    code: 'export { make }; function make(x: Hidden): void {}',
    fragment: 'function make(x: Hidden): void',
    exportedName: 'make',
  },
  {
    name: 'aliased function',
    code: 'function make(x: Hidden): void {} export { make as other }',
    fragment: 'function make(x: Hidden): void',
    exportedName: 'other',
  },
  {
    name: 'local class',
    code: 'class Holder { value!: Hidden } export { Holder }',
    fragment: 'value: Hidden',
    exportedName: 'Holder',
  },
  {
    name: 'local variable',
    code: 'const value: Hidden = { x: 1 }; export { value }',
    fragment: 'value: Hidden',
    exportedName: 'value',
  },
  {
    name: 'local type',
    code: 'type Value = Hidden[]; export { Value }',
    fragment: 'type Value = Hidden[]',
    exportedName: 'Value',
  },
  {
    name: 'local interface',
    code: 'interface Value { value: Hidden } export { Value }',
    fragment: 'value: Hidden',
    exportedName: 'Value',
  },
  {
    name: 'default identifier',
    code: 'function make(x: Hidden): void {} export default make',
    fragment: 'function make(x: Hidden): void',
    exportedName: 'default',
  },
  {
    name: 'destructured object',
    code: 'const { item }: { item: Hidden } = { item: { x: 1 } }; export { item }',
    fragment: 'const item: Hidden',
    exportedName: 'item',
  },
  {
    name: 'destructured array default',
    code: 'const [item]: [Hidden] = [{ x: 1 }]; export default item',
    fragment: 'const item: Hidden',
    exportedName: 'default',
  },
  {
    name: 'nested literal binding',
    code: 'const { outer: [item] }: { outer: [Hidden] } = { outer: [{ x: 1 }] }; export { item }',
    fragment: 'const item: Hidden',
    exportedName: 'item',
  },
  {
    name: 'literal key binding',
    code: 'const { "item": item }: { "item": Hidden } = { item: { x: 1 } }; export { item }',
    fragment: 'const item: Hidden',
    exportedName: 'item',
  },
  {
    name: 'interface heritage',
    code: 'interface Public extends Hidden {} export { Public }',
    fragment: 'interface Public extends Hidden',
    exportedName: 'Public',
  },
  {
    name: 'inline interface heritage',
    code: 'export interface Public extends Hidden {}',
    fragment: 'interface Public extends Hidden',
    exportedName: 'Public',
  },
  {
    name: 'default class heritage',
    code: 'const Hidden = class {}; export default class extends Hidden {}',
    fragment: 'class extends Hidden',
    exportedName: 'default',
  },
  {
    name: 'inline implements',
    code: 'export class Public implements Hidden { x = 1 }',
    fragment: 'class Public implements Hidden',
    exportedName: 'Public',
  },
  {
    name: 'qualified heritage',
    code: 'namespace HiddenNamespace { export interface Base { x: number } } interface Public extends HiddenNamespace.Base {} export { Public }',
    fragment: 'interface Public extends HiddenNamespace.Base',
    exportedName: 'Public',
    hiddenName: 'HiddenNamespace',
  },
]

/** These signatures deliberately omit the hidden name from their public types. */
const validEmits = [
  {
    name: 'property access',
    code: 'const value = ({} as Hidden).x; export { value }',
    fragment: 'const value: number',
  },
  {
    name: 'property access default',
    code: 'const value = ({} as Hidden).x; export default value',
    fragment: 'const value: number',
  },
  {
    name: 'function implementation',
    code: 'export function f(x: string): string; export function f(x: string | Hidden): string { return "" }',
    fragment: 'function f(x: string): string',
  },
  {
    name: 'method implementation',
    code: 'class C { m(x: string): string; m(x: string | Hidden): string { return "" } } export { C }',
    fragment: 'm(x: string): string',
  },
  {
    name: 'mapped shadow',
    code: 'declare function Key(): void; export type Public<T> = { [Key in keyof T]: Key }',
    fragment: '[Key in keyof T]: Key',
  },
  {
    name: 'infer shadow',
    code: 'declare function Key(): void; export type Public<T> = T extends Promise<infer Key> ? Key : never',
    fragment: 'infer Key',
  },
  {
    name: 'inline method implementation',
    code: 'export class C { m(x: string): string; m(x: string | Hidden): string { return "" } }',
    fragment: 'm(x: string): string',
  },
  {
    name: 'local function implementation',
    code: 'function f(x: string): string; function f(x: string | Hidden): string { return "" } export { f }',
    fragment: 'function f(x: string): string',
  },
  {
    name: 'default function implementation',
    code: 'export default function f(x: string): string; export default function f(x: string | Hidden): string { return "" }',
    fragment: 'function f(x: string): string',
  },
  {
    name: 'binding sibling',
    code: 'const { item, other }: { item: number; other: Hidden } = { item: 1, other: { x: 1 } }; export { item }',
    fragment: 'const item: number',
  },
  {
    name: 'inferred binding sibling',
    code: 'const { item, other } = { item: 1, other: {} as Hidden }; export { item }',
    fragment: 'const item: number',
  },
  {
    name: 'binding from named type',
    code: 'interface Container { item: number; other: Hidden } declare const container: Container; const { item }: Container = container; export { item }',
    fragment: 'const item: number',
  },
]

describe('forgotten-export export forms', () => {
  it('reports a declaration exported twice only once', () => {
    const linter = new Linter()
    // The installed ESLint type declarations describe legacy configuration;
    // the runtime uses flat configuration by default.
    const messages = linter.verify(
      'interface Hidden { x: number } export function make(x: Hidden): void {} export { make as other }',
      {
        languageOptions: { parser },
        plugins: { test: { rules: { 'forgotten-export': forgottenExport } } },
        rules: { 'test/forgotten-export': 'error' },
      } as unknown as Linter.Config,
    )
    expect(messages.map((message) => message.messageId)).toEqual([
      'forgottenExport',
    ])
  })
  it('emits each expected public signature', () => {
    const sources = new Map(
      [...cases, ...validEmits].map(({ name, code }) => [
        `${name}.ts`,
        `interface Hidden { x: number }\n${code}`,
      ]),
    )
    const declarations = new Map<string, string>()
    const options: ts.CompilerOptions = {
      declaration: true,
      emitDeclarationOnly: true,
      noEmitOnError: true,
      strict: true,
      lib: ['lib.es5.d.ts'],
      types: [],
      skipLibCheck: true,
    }
    const host = ts.createCompilerHost(options)
    const program = ts.createProgram([...sources.keys()], options, {
      ...host,
      getSourceFile(
        fileName,
        languageVersion,
        onError,
        shouldCreateNewSourceFile,
      ) {
        const code = sources.get(fileName)
        return code === undefined
          ? host.getSourceFile(
              fileName,
              languageVersion,
              onError,
              shouldCreateNewSourceFile,
            )
          : ts.createSourceFile(fileName, code, languageVersion)
      },
      writeFile(fileName, content) {
        declarations.set(fileName, content)
      },
    })
    expect(ts.getPreEmitDiagnostics(program)).toEqual([])
    expect(program.emit().emitSkipped).toBe(false)
    for (const { name, fragment } of [...cases, ...validEmits])
      expect(declarations.get(`${name}.d.ts`), name).toContain(fragment)
    for (const { name } of validEmits)
      expect(declarations.get(`${name}.d.ts`), name).not.toMatch(
        /(?:value|x):.*Hidden/,
      )
  })

  const tester = new RuleTester({
    languageOptions: {
      parser,
      parserOptions: { ecmaVersion: 2022, sourceType: 'module' },
    },
  })
  tester.run('export forms', forgottenExport, {
    valid: [
      'interface Hidden { x: number } const { item = {} as Hidden }: { item?: number } = {}; export { item }',
      'interface Hidden { x: number } const { ...item }: { other: Hidden } = { other: { x: 1 } }; export { item }',
      'interface Hidden { x: number } const key = "item"; const { [key]: item }: { item: Hidden } = { item: { x: 1 } }; export { item }',
      'interface Hidden { x: number } const [item = {} as Hidden]: [number?] = []; export default item',
      'interface Hidden { x: number } class C { "m"(x: string): string; "m"(x: string | Hidden): string { return "" } } export { C }',
      'interface Hidden { x: number } const [first, ...item]: [number, Hidden] = [1, { x: 1 }]; export { item }',
      'interface Hidden { x: number } const { item }: { item: number; other: Hidden } = { item: 1, other: { x: 1 } }; export default item',
      ...validEmits.map(
        ({ code }) => `interface Hidden { x: number }\n${code}`,
      ),
      'interface Hidden { x: number } function local(x: Hidden): void {}',
      'interface Hidden { x: number } function local(x: Hidden): void {} export { local } from "./other"',
      'interface Hidden { x: number } export * from "./other"',
      'export interface Hidden { x: number } function local(x: Hidden): void {} export { local }',
      'interface Hidden { x: number } function local(): number { const x: Hidden = { x: 1 }; return x.x } export { local }',
      'interface Hidden { x: number } class Local { private x!: Hidden } export { Local }',
      'interface Hidden { x: number } function local<Hidden>(x: Hidden): Hidden { return x } export { local }',
      'interface Hidden { x: number } const a: number = ({ x: 1 } as Hidden).x; const b = 1; export { b }',
      'interface Hidden { x: number } const h: Hidden = { x: 1 }; function local() { return h } export { local }',
      'interface Hidden { x: number } export default function (): void { const x: Hidden = { x: 1 } }',
      'interface Hidden { x: number } export default class { private value!: Hidden }',
      'interface Hidden { x: number } const first: Hidden = { x: 1 }, second = 1; export { second }',
      'interface Hidden { x: number } export { Hidden as Renamed }; export function f(x: Hidden): void {}',
      'class Hidden { x = 1 } export default Hidden; export function f(x: Hidden): void {}',
      'interface Hidden { x: number } const h: Hidden = { x: 1 }; const local = { h }; export { local }',
      'interface Hidden { x: number } const h: Hidden = { x: 1 }; const local = { ...h }; export { local }',
      'type Hidden = string & { x: number }; function local(x: string): string; function local(x: unknown) { return x as Hidden } export { local }',
    ],
    invalid: cases.map(({ code, exportedName, hiddenName }) => ({
      code: `interface Hidden { x: number }\n${code}`,
      errors: [
        {
          messageId: 'forgottenExport',
          data: { name: hiddenName ?? 'Hidden', exportedName },
        },
      ],
    })),
  })
})
