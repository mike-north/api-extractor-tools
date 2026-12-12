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
      cases.map(({ name, code }) => [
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
    for (const { name, fragment } of cases)
      expect(declarations.get(`${name}.d.ts`), name).toContain(fragment)
  })

  const tester = new RuleTester({
    languageOptions: {
      parser,
      parserOptions: { ecmaVersion: 2022, sourceType: 'module' },
    },
  })
  tester.run('export forms', forgottenExport, {
    valid: [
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
    invalid: cases.map(({ code, exportedName }) => ({
      code: `interface Hidden { x: number }\n${code}`,
      errors: [
        {
          messageId: 'forgottenExport',
          data: { name: 'Hidden', exportedName },
        },
      ],
    })),
  })
})
