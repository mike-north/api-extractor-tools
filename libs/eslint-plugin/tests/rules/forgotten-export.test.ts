/** Tests which local type names the forgotten-export rule reports. */
import { RuleTester } from '@typescript-eslint/rule-tester'
import * as tseslintParser from '@typescript-eslint/parser'
import ts from 'typescript'
import { Linter } from 'eslint'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'

import { forgottenExport } from '../../src/rules/forgotten-export'
import { normalizeFixturePath } from '../utils/normalize-fixture-path'

RuleTester.afterAll = afterAll
RuleTester.describe = describe
RuleTester.it = it

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslintParser,
    parserOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
    },
  },
})

/** The emitted return type of `make` determines the expected diagnostic by default. */
const constAssertionCases: {
  name: string
  code: string
  referencesHidden: boolean
  reportsHidden?: boolean
  diagnosticCodes?: number[]
  emittedType?: string
}[] = [
  {
    name: 'parenthesized const in inferred return',
    referencesHidden: false,
    reportsHidden: true,
    emittedType: '(const)',
    code: `
interface Hidden { x: number }
declare const x: Hidden;
export function make() {
  // @ts-expect-error parenthesized const is an unknown type
  return { value: x as Hidden } as (const);
}
`,
  },
  {
    name: 'object literal',
    referencesHidden: true,
    code: `
interface Hidden { label: string }

export function make() {
  return { value: { label: 'visible' } as Hidden } as const;
}
`,
  },
  {
    name: 'nested const assertions',
    referencesHidden: true,
    code: `
interface Hidden { label: string }

export function make() {
  return { nested: { value: { label: 'visible' } as Hidden } as const } as const;
}
`,
  },
  {
    name: 'array literal',
    referencesHidden: true,
    code: `
interface Hidden { label: string }

export function make() {
  return [{ label: 'visible' } as Hidden] as const;
}
`,
  },
  {
    name: 'angle-bracket const assertion',
    referencesHidden: true,
    code: `
interface Hidden { label: string }

export function make() {
  return <const>{ value: { label: 'visible' } as Hidden };
}
`,
  },
  {
    name: 'literal values only',
    referencesHidden: false,
    code: `
export function make() {
  return { label: 'visible', values: [1, 2] } as const;
}
`,
  },
  {
    name: 'type argument absent from the callee return type',
    referencesHidden: false,
    // The expression walk follows explicit call type arguments independently
    // of the callee's return annotation. A const assertion uses that same walk.
    reportsHidden: true,
    code: `
interface Hidden { label: string }

declare function discard<T>(): number;

export function make() {
  return { value: discard<Hidden>() } as const;
}
`,
  },
]

/** Expected references are derived from declaration emit, not the rule's walk. */
const expressionCases: {
  name: string
  code: string
  referencesHidden: boolean
  reportsHidden?: boolean
  diagnosticCodes?: number[]
  emittedType?: string
}[] = [
  ...['(true as (const))', '(<(const)>true)'].map((left) => ({
    name: `preserves origin/main: parenthesized const ${left}`,
    expression: `${left} || (x as Hidden)`,
    setup: '// @ts-expect-error ordinary assertion references an unknown type',
    referencesHidden: false,
    reportsHidden: true,
    emittedType: 'any',
  })),
  {
    name: 'yielded truthy short circuit',
    expression: 'true || (x as Hidden)',
    generator: true,
    referencesHidden: false,
    emittedType: 'Generator<boolean, void, unknown>',
  },
  {
    name: 'preserves origin/main: shadowed undefined',
    expression: 'undefined && (x as Hidden)',
    setup: 'const undefined = true;',
    referencesHidden: true,
  },
  {
    name: 'preserves origin/main: undefined identifier',
    expression: 'undefined && (x as Hidden)',
    referencesHidden: false,
    reportsHidden: true,
    diagnosticCodes: [2873],
  },
  {
    name: 'preserves origin/main: selected right operand',
    expression: 'true && (x as Hidden)',
    referencesHidden: true,
  },
  {
    name: 'preserves origin/main: falsy left selects right',
    expression: 'false || (x as Hidden)',
    referencesHidden: true,
  },
  {
    name: 'preserves origin/main: null selects right',
    expression: 'null ?? (x as Hidden)',
    referencesHidden: true,
    diagnosticCodes: [2871],
  },
  {
    name: 'preserves origin/main: template with substitution',
    expression: '`${x}` || (x as Hidden)',
    referencesHidden: true,
  },
  {
    name: 'preserves origin/main: regex short circuit',
    expression: '/re/ || (x as Hidden)',
    referencesHidden: false,
    reportsHidden: true,
    diagnosticCodes: [2872],
  },
  {
    name: 'preserves origin/main: non-null assertion on true',
    expression: 'true! || (x as Hidden)',
    referencesHidden: false,
    reportsHidden: true,
  },
  {
    name: 'preserves origin/main: non-null assertion on null',
    expression: 'null! || (x as Hidden)',
    referencesHidden: false,
    reportsHidden: true,
    diagnosticCodes: [2873],
  },
  {
    name: 'empty template short circuit',
    expression: '`` && (x as Hidden)',
    referencesHidden: false,
    diagnosticCodes: [2873],
  },
  {
    name: 'nonempty template short circuit',
    expression: '`live` || (x as Hidden)',
    referencesHidden: false,
    diagnosticCodes: [2872],
  },
  ...['false', '0', "''", 'null', '0n'].map((left) => ({
    name: `falsy ${left}`,
    expression: `${left} && (x as Hidden)`,
    referencesHidden: false,
    ...(["''", 'null'].includes(left)
      ? { diagnosticCodes: [2873] }
      : left === '0n'
        ? { diagnosticCodes: [2872] }
        : {}),
  })),
  ...[
    'true',
    '1',
    "'yes'",
    '1n',
    '(true as const)',
    '(<const>true)',
    '(true satisfies boolean)',
  ].map((left) => ({
    name: `truthy ${left}`,
    expression: `${left} || (x as Hidden)`,
    referencesHidden: false,
    ...(["'yes'", '1n'].includes(left) ? { diagnosticCodes: [2872] } : {}),
  })),
  ...['(true as con\\u0073t)', '(<con\\u0073t>true)'].map((left, index) => ({
    name: `escaped const ${index === 0 ? 'as' : 'angle bracket'}`,
    expression: `${left} || (x as Hidden)`,
    referencesHidden: false,
  })),
  ...['false', '0', "''", '1n'].map((left) => ({
    name: `non-nullish ${left}`,
    expression: `${left} ?? (x as Hidden)`,
    referencesHidden: false,
    diagnosticCodes: [2869],
  })),
].map(({ expression, ...fixture }) => ({
  ...fixture,
  code: `interface Hidden { x: number }
declare const x: Hidden;
export function${'generator' in fixture ? '*' : ''} make() { ${'setup' in fixture ? fixture.setup : ''}
${'generator' in fixture ? 'yield' : 'return'} ${expression}; }`,
}))

/** Equivalent public signatures must receive the same short-circuit analysis. */
const exportFormCases = ['false &&', 'true &&'].flatMap((operator) =>
  (
    [
      ['inline', 'export function D() { return EXPRESSION }'],
      ['list', 'function D() { return EXPRESSION } export { D }'],
      ['alias', 'function D() { return EXPRESSION } export { D as Alias }'],
      [
        'default binding',
        'function D() { return EXPRESSION } export default D',
      ],
      [
        'default declaration',
        'export default function D() { return EXPRESSION }',
      ],
    ] as const
  ).map(([form, declaration]) => ({
    name: `${operator} ${form}`,
    code: `interface Hidden { x: number } declare const x: Hidden; ${declaration.replace('EXPRESSION', `${operator} (x as Hidden)`)}`,
    reportsHidden: operator === 'true &&',
  })),
)

/** Programs give the parser the compiler options for each in-memory fixture. */
function expressionProgram(options: ts.CompilerOptions): ts.Program {
  const sources = new Map(
    [...expressionCases, ...constAssertionCases, ...exportFormCases].map(
      ({ name, code }) => [
        normalizeFixturePath(path.resolve(`${name}.ts`)),
        code,
      ],
    ),
  )
  const host = ts.createCompilerHost(options)
  return ts.createProgram([...sources.keys()], options, {
    ...host,
    getSourceFile(
      fileName,
      languageVersion,
      onError,
      shouldCreateNewSourceFile,
    ) {
      const code = sources.get(normalizeFixturePath(fileName))
      return code === undefined
        ? host.getSourceFile(
            fileName,
            languageVersion,
            onError,
            shouldCreateNewSourceFile,
          )
        : ts.createSourceFile(fileName, code, languageVersion)
    },
  })
}

describe('forgotten-export', () => {
  it('normalizes Windows fixture paths to TypeScript separators', () => {
    expect(normalizeFixturePath('C:\\fixtures\\example.ts')).toBe(
      'C:/fixtures/example.ts',
    )
    expect(normalizeFixturePath('C:/fixtures/example.ts')).toBe(
      normalizeFixturePath('C:\\fixtures\\example.ts'),
    )
  })
  const strictProgram = expressionProgram({ strict: true })
  ruleTester.run('strict short-circuit export form parity', forgottenExport, {
    valid: exportFormCases
      .filter((fixture) => !fixture.reportsHidden)
      .map(({ name, code }) => ({
        name,
        code,
        filename: path.resolve(`${name}.ts`),
        languageOptions: { parserOptions: { programs: [strictProgram] } },
      })),
    invalid: exportFormCases
      .filter((fixture) => fixture.reportsHidden)
      .map(({ name, code }) => ({
        name,
        code,
        filename: path.resolve(`${name}.ts`),
        languageOptions: { parserOptions: { programs: [strictProgram] } },
        errors: [
          {
            messageId: 'forgottenExport',
            data: { name: 'Hidden', exportedName: 'D' },
          },
        ],
      })),
  })
  it('checks the emitted return types of const assertion fixtures', () => {
    // Each fixture is its own module in one program so the compiler loads its
    // standard library once. Both the fixture sources and declarations stay in memory.
    const sources = new Map(
      [...constAssertionCases, ...expressionCases].map(({ name, code }) => [
        normalizeFixturePath(`${name}.ts`),
        code,
      ]),
    )
    const declarations = new Map<string, string>()
    const options: ts.CompilerOptions = {
      declaration: true,
      emitDeclarationOnly: true,
      noEmitOnError: false,
      strict: true,
      lib: ['lib.es2020.d.ts'],
      types: [],
      skipLibCheck: true,
      target: ts.ScriptTarget.ES2020,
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
        const code = sources.get(normalizeFixturePath(fileName))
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
    const result = program.emit()
    const diagnostics = ts.getPreEmitDiagnostics(program)
    expect(diagnostics.map((d) => [d.file?.fileName, d.code]).sort()).toEqual(
      [...constAssertionCases, ...expressionCases]
        .flatMap(({ name, diagnosticCodes = [] }) =>
          diagnosticCodes.map((code) => [`${name}.ts`, code]),
        )
        .sort(),
    )
    expect(
      result.diagnostics.map(({ messageText }) =>
        ts.flattenDiagnosticMessageText(messageText, '\n'),
      ),
    ).toEqual([])
    expect(result.emitSkipped).toBe(false)

    for (const { name, referencesHidden, emittedType } of [
      ...constAssertionCases,
      ...expressionCases,
    ]) {
      const fileName = `${name}.d.ts`
      const declaration = declarations.get(fileName)
      expect(declaration, name).toBeDefined()
      const source = ts.createSourceFile(
        fileName,
        declaration ?? '',
        ts.ScriptTarget.Latest,
      )
      // Check the exported return type itself. A file-wide search could also
      // match the compiler's separate declaration of the local `Hidden` type.
      const fn = source.statements
        .filter(ts.isFunctionDeclaration)
        .find((node) => node.name?.text === 'make')
      expect(
        fn?.modifiers?.some(
          (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
        ),
        name,
      ).toBe(true)
      const returnType = fn?.type?.getText(source)
      expect(returnType, name).toBeDefined()
      expect(/\bHidden\b/.test(returnType ?? ''), name).toBe(referencesHidden)
      if (emittedType) expect(returnType, name).toBe(emittedType)
    }
  })

  // The pruning classifier uses ESTree and tokens only, so its result does not
  // depend on the parser's TypeScript version or on node maps being available.
  for (const preserveNodeMaps of [true, false]) {
    ruleTester.run(
      `literal short circuits with node maps ${preserveNodeMaps}`,
      forgottenExport,
      {
        valid: expressionCases
          .filter(
            ({ referencesHidden, reportsHidden }) =>
              !(reportsHidden ?? referencesHidden),
          )
          .map(({ name, code }) => ({
            name,
            code,
            filename: path.resolve(`${name}.ts`),
            languageOptions: {
              parserOptions: { programs: [strictProgram], preserveNodeMaps },
            },
          })),
        invalid: expressionCases
          .filter(
            ({ referencesHidden, reportsHidden }) =>
              reportsHidden ?? referencesHidden,
          )
          .map(({ name, code }) => ({
            name,
            code,
            filename: path.resolve(`${name}.ts`),
            languageOptions: {
              parserOptions: { programs: [strictProgram], preserveNodeMaps },
            },
            errors: [
              {
                messageId: 'forgottenExport',
                data: { name: 'Hidden', exportedName: 'make' },
              },
            ],
          })),
      },
    )
  }

  for (const [label, options] of [
    ['without a program', undefined],
    ['without strict null checks', { strict: true, strictNullChecks: false }],
  ] as const) {
    const program = options && expressionProgram(options)
    ruleTester.run(`literal short circuits ${label}`, forgottenExport, {
      valid: [],
      invalid: expressionCases.map(({ name, code }) => ({
        name,
        code,
        filename: path.resolve(`${name}.ts`),
        ...(program
          ? { languageOptions: { parserOptions: { programs: [program] } } }
          : {}),
        errors: [
          {
            messageId: 'forgottenExport',
            data: { name: 'Hidden', exportedName: 'make' },
          },
        ],
      })),
    })
  }

  it.each([
    ['compiler default', {}],
    ['strict enabled', { strict: true }],
    ['strict disabled', { strict: false }],
    [
      'strict null checks override strict',
      { strict: true, strictNullChecks: false },
    ],
    [
      'strict null checks override non-strict',
      { strict: false, strictNullChecks: true },
    ],
    ['strict null checks explicitly enabled', { strictNullChecks: true }],
    ['strict null checks explicitly disabled', { strictNullChecks: false }],
  ])('matches declaration emit with %s', (_label, flags) => {
    const fixture = expressionCases.find(({ name }) => name === 'truthy true')!
    const filename = path.resolve(`${fixture.name}.ts`)
    const program = expressionProgram({
      ...flags,
      declaration: true,
      emitDeclarationOnly: true,
      skipLibCheck: true,
    })
    const source = program.getSourceFile(filename)
    expect(source).toBeDefined()
    let declaration = ''
    const emit = program.emit(source, (_name, content) => {
      declaration = content
    })
    expect(emit.emitSkipped).toBe(false)
    const declarationFile = ts.createSourceFile(
      'output.d.ts',
      declaration,
      ts.ScriptTarget.Latest,
    )
    const fn = declarationFile.statements
      .filter(ts.isFunctionDeclaration)
      .find((node) => node.name?.text === 'make')
    expect(fn?.type).toBeDefined()
    const referencesHidden = /\bHidden\b/.test(
      fn?.type?.getText(declarationFile) ?? '',
    )
    const linter = new Linter()
    const messages = linter.verify(
      fixture.code,
      // The installed ESLint type declarations predate flat configuration.
      {
        files: ['**/*.ts'],
        languageOptions: {
          parser: tseslintParser,
          parserOptions: { programs: [program] },
        },
        plugins: { test: { rules: { 'forgotten-export': forgottenExport } } },
        rules: { 'test/forgotten-export': 'error' },
      } as unknown as Linter.Config,
      { filename },
    )
    expect(
      messages.map(({ messageId }) => messageId),
      JSON.stringify(messages),
    ).toEqual(referencesHidden ? ['forgottenExport'] : [])
  })

  ruleTester.run('explicit strict null checks', forgottenExport, {
    valid: expressionCases
      .filter(({ name }) => name === 'truthy true')
      .map(({ name, code }) => ({
        name,
        code,
        filename: path.resolve(`${name}.ts`),
        languageOptions: {
          parserOptions: {
            programs: [
              expressionProgram({ strict: false, strictNullChecks: true }),
            ],
          },
        },
      })),
    invalid: [],
  })

  it('emits the hidden type for truthy literals without strict null checks', () => {
    const fixtures = expressionCases.filter(({ name }) =>
      [
        'truthy true',
        'truthy (true satisfies boolean)',
        'preserves origin/main: non-null assertion on true',
      ].includes(name),
    )
    const program = expressionProgram({
      declaration: true,
      emitDeclarationOnly: true,
      strict: true,
      strictNullChecks: false,
      skipLibCheck: true,
    })
    for (const { name } of fixtures) {
      const file = program.getSourceFile(path.resolve(`${name}.ts`))
      expect(file, name).toBeDefined()
      let declaration = ''
      program.emit(file, (_name, content) => {
        declaration = content
      })
      expect(declaration, name).toMatch(/make\(\): true \| Hidden/)
    }
  })

  ruleTester.run('const assertions in inferred returns', forgottenExport, {
    valid: constAssertionCases
      .filter(
        ({ referencesHidden, reportsHidden }) =>
          !(reportsHidden ?? referencesHidden),
      )
      .map(({ name, code }) => ({ name, code })),
    invalid: constAssertionCases
      .filter(
        ({ referencesHidden, reportsHidden }) =>
          reportsHidden ?? referencesHidden,
      )
      .map(({ name, code }) => ({
        name,
        code,
        errors: [
          {
            messageId: 'forgottenExport',
            data: { name: 'Hidden', exportedName: 'make' },
          },
        ],
      })),
  })

  ruleTester.run(
    'const assertions in inferred returns with a program',
    forgottenExport,
    {
      valid: constAssertionCases
        .filter(
          ({ referencesHidden, reportsHidden }) =>
            !(reportsHidden ?? referencesHidden),
        )
        .map(({ name, code }) => ({
          name,
          code,
          filename: path.resolve(`${name}.ts`),
          languageOptions: { parserOptions: { programs: [strictProgram] } },
        })),
      invalid: constAssertionCases
        .filter(
          ({ referencesHidden, reportsHidden }) =>
            reportsHidden ?? referencesHidden,
        )
        .map(({ name, code }) => ({
          name,
          code,
          filename: path.resolve(`${name}.ts`),
          languageOptions: { parserOptions: { programs: [strictProgram] } },
          errors: [
            {
              messageId: 'forgottenExport',
              data: { name: 'Hidden', exportedName: 'make' },
            },
          ],
        })),
    },
  )

  ruleTester.run('forgotten-export', forgottenExport, {
    valid: [
      // Both the interface and function are exported
      {
        code: `
export interface MyInterface {
  name: string;
}

export function myFunction(param: MyInterface): void {}
`,
      },
      // Using only built-in types
      {
        code: `
export function myFunction(param: string): number {
  return 0;
}
`,
      },
      // Type is not defined in the file (imported or built-in)
      {
        code: `
export function myFunction(param: Date): void {}
`,
      },
      // Exported type alias
      {
        code: `
export type MyType = string;

export function myFunction(param: MyType): void {}
`,
      },
      // Exported class
      {
        code: `
export class MyClass {
  value: string = '';
}

export function useClass(c: MyClass): void {}
`,
      },
      // Using generic built-in types
      {
        code: `
export function myFunction(): Promise<void> {
  return Promise.resolve();
}
`,
      },
      // A local variable's type inside a function body is implementation
      {
        code: `
interface Cluster { size: number }

export function analyze(): number {
  const clusters = new Map<string, Cluster>();
  const hits: Cluster[] = [];
  let parsed: Cluster;
  return clusters.size + hits.length;
}
`,
      },
      // Arrow function and method bodies are implementation too
      {
        code: `
interface Hidden { x: number }

export const run = (): void => {
  const h: Hidden = { x: 1 };
};

export class Runner {
  go(): void {
    const h: Hidden = { x: 1 };
  }
}
`,
      },
      // A typed initializer does not reach the declaration file
      {
        code: `
interface Hidden { x: number }

export const value: number = ({ x: 1 } as Hidden).x;

export class Holder {
  count: number = ({ x: 1 } as Hidden).x;
}
`,
      },
      // Private members are left out of the declaration file
      {
        code: `
interface Hidden { x: number }

export class Holder {
  private secret: Hidden = { x: 1 };
  #other: Hidden = { x: 2 };
  private helper(h: Hidden): void {}
  static {
    const h: Hidden = { x: 3 };
  }
  accessor size: number = ({ x: 1 } as Hidden).x;
}

export const checked = { x: 1 } satisfies Hidden;
`,
      },
      // A type parameter shadows a module-level name
      {
        code: `
interface T { x: number }

export function identity<T>(value: T): T {
  return value;
}
`,
      },
      // A type declared inside a function is not a module-level symbol
      {
        code: `
export function make(): void {
  interface Local { x: number }
  const l: Local = { x: 1 };
}
`,
      },
      // Call arguments and callbacks don't decide a return type
      {
        code: `
interface Hidden { x: number }

export function total(items: number[]) {
  return items.map((i: number) => ({ x: i }) as Hidden).length;
}

export const label = () => String({ x: 1 } as Hidden);

export function merged(h: object) {
  return { ...(h as Hidden), y: 1 };
}
`,
      },
      // Known limit: without type information, a returned identifier's
      // type is not followed. API Extractor still reports this one.
      {
        code: `
interface Hidden { x: number }

export function make() {
  const h: Hidden = { x: 1 };
  return h;
}
`,
      },
    ],
    invalid: [
      // The parser accepts type arguments after `const` in both assertion
      // forms. The asserted type is checked as in any ordinary assertion.
      {
        name: '`as const<Hidden>` checks the asserted type',
        code: `
interface Hidden { x: number }

export function make(x: unknown) {
  return x as const<Hidden>;
}
`,
        errors: [
          {
            messageId: 'forgottenExport',
            data: { name: 'Hidden', exportedName: 'make' },
          },
        ],
      },
      {
        name: '`<const<Hidden>>` checks the asserted type',
        code: `
interface Hidden { x: number }

export function make(x: unknown) {
  return <const<Hidden>>x;
}
`,
        errors: [
          {
            messageId: 'forgottenExport',
            data: { name: 'Hidden', exportedName: 'make' },
          },
        ],
      },
      // A private constructor still declares its public parameter properties
      {
        code: `
interface Hidden { x: number }
interface Other { y: number }

export class Holder {
  private constructor(public dep: Hidden, private other: Other) {}
}
`,
        errors: [
          {
            messageId: 'forgottenExport',
            data: { name: 'Hidden', exportedName: 'Holder' },
          },
        ],
      },
      // A generator's yielded values decide its return type
      {
        code: `
interface Hidden { x: number }

export function* gen() {
  yield { x: 1 } as Hidden;
}
`,
        errors: [
          {
            messageId: 'forgottenExport',
            data: { name: 'Hidden', exportedName: 'gen' },
          },
        ],
      },
      // A parameter property's type stays in the constructor signature,
      // even when the property itself is private
      {
        code: `
interface Hidden { x: number }

export class Holder {
  constructor(private readonly dep: Hidden) {}
}
`,
        errors: [
          {
            messageId: 'forgottenExport',
            data: { name: 'Hidden', exportedName: 'Holder' },
          },
        ],
      },
      // An unannotated function's return type comes from what it returns
      {
        code: `
interface Hidden { x: number }

export function make() {
  const local: number = 1;
  return { x: local } as Hidden;
}
`,
        errors: [
          {
            messageId: 'forgottenExport',
            data: { name: 'Hidden', exportedName: 'make' },
          },
        ],
      },
      {
        code: `
interface Hidden { x: number }

export const make = () => ({ x: 1 }) as Hidden;
`,
        errors: [
          {
            messageId: 'forgottenExport',
            data: { name: 'Hidden', exportedName: 'make' },
          },
        ],
      },
      {
        code: `
interface Hidden { x: number }

export class Holder {
  get value() {
    return { x: 1 } as Hidden;
  }
}
`,
        errors: [
          {
            messageId: 'forgottenExport',
            data: { name: 'Hidden', exportedName: 'Holder' },
          },
        ],
      },
      // A public member's type is part of the signature
      {
        code: `
interface Hidden { x: number }

export class Holder {
  value: Hidden = { x: 1 };
}
`,
        errors: [
          {
            messageId: 'forgottenExport',
            data: { name: 'Hidden', exportedName: 'Holder' },
          },
        ],
      },
      // An untyped initializer's assertion sets the emitted type
      {
        code: `
interface Hidden { x: number }

export const value = { x: 1 } as Hidden;
`,
        errors: [
          {
            messageId: 'forgottenExport',
            data: { name: 'Hidden', exportedName: 'value' },
          },
        ],
      },
      // Interface used but not exported
      {
        code: `
interface MyInterface {
  name: string;
}

export function myFunction(param: MyInterface): void {}
`,
        errors: [
          {
            messageId: 'forgottenExport',
            data: {
              name: 'MyInterface',
              exportedName: 'myFunction',
            },
          },
        ],
      },
      // Type alias used but not exported
      {
        code: `
type MyType = string;

export function myFunction(param: MyType): void {}
`,
        errors: [
          {
            messageId: 'forgottenExport',
            data: {
              name: 'MyType',
              exportedName: 'myFunction',
            },
          },
        ],
      },
      // Class used but not exported
      {
        code: `
class MyClass {
  value: string = '';
}

export function useClass(c: MyClass): void {}
`,
        errors: [
          {
            messageId: 'forgottenExport',
            data: {
              name: 'MyClass',
              exportedName: 'useClass',
            },
          },
        ],
      },
      // Return type not exported
      {
        code: `
interface Result {
  success: boolean;
}

export function getResult(): Result {
  return { success: true };
}
`,
        errors: [
          {
            messageId: 'forgottenExport',
            data: {
              name: 'Result',
              exportedName: 'getResult',
            },
          },
        ],
      },
      // Type used in exported interface
      {
        code: `
type InternalType = string;

export interface MyInterface {
  value: InternalType;
}
`,
        errors: [
          {
            messageId: 'forgottenExport',
            data: {
              name: 'InternalType',
              exportedName: 'MyInterface',
            },
          },
        ],
      },
    ],
  })

  // Test with severity option
  ruleTester.run('forgotten-export with severity=none', forgottenExport, {
    valid: [
      // Should not report when severity is 'none'
      {
        code: `
interface MyInterface {
  name: string;
}

export function myFunction(param: MyInterface): void {}
`,
        options: [{ severity: 'none' }],
      },
    ],
    invalid: [],
  })
})
