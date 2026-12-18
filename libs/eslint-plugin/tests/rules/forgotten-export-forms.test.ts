/** Parity tests compare export forms using the rule's inline behavior as the oracle. */
import * as parser from '@typescript-eslint/parser'
import { Linter } from 'eslint'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { forgottenExport } from '../../src/rules/forgotten-export'
import { normalizeFixturePath } from '../utils/normalize-fixture-path'

/** Compare semantic diagnostics, since export syntax moves source locations. */
function diagnostics(code: string, strict = false): string[] {
  const linter = new Linter()
  const filename = `${process.cwd()}/fixture.ts`
  const options: ts.CompilerOptions = { strict: true, noLib: true }
  const host = ts.createCompilerHost(options)
  const original = host.getSourceFile.bind(host)
  host.getSourceFile = (name, version, onError, create) =>
    normalizeFixturePath(name) === normalizeFixturePath(filename)
      ? ts.createSourceFile(name, code, version)
      : original(name, version, onError, create)
  const program = strict
    ? ts.createProgram([filename], options, host)
    : undefined
  return linter
    .verify(
      code,
      {
        files: ['**/*.ts'],
        languageOptions: {
          parser,
          parserOptions: program ? { programs: [program] } : {},
        },
        plugins: { test: { rules: { 'forgotten-export': forgottenExport } } },
        rules: { 'test/forgotten-export': 'error' },
      } as unknown as Linter.Config,
      { filename },
    )
    .map((message) => message.message)
}

/** Compile a fixture to verify the declarations exposed to consumers. */
function declarationOutput(source: string): string {
  const options: ts.CompilerOptions = {
    declaration: true,
    emitDeclarationOnly: true,
    noEmitOnError: true,
    strict: true,
    types: [],
    skipLibCheck: true,
  }
  const host = ts.createCompilerHost(options)
  const original = host.getSourceFile.bind(host)
  host.getSourceFile = (name, version, onError, create) =>
    name === 'fixture.ts'
      ? ts.createSourceFile(name, source, version)
      : original(name, version, onError, create)
  let emitted = ''
  host.writeFile = (_name, content) => {
    emitted = content
  }
  const program = ts.createProgram(['fixture.ts'], options, host)
  expect(ts.getPreEmitDiagnostics(program)).toEqual([])
  expect(program.emit().emitSkipped).toBe(false)
  return emitted
}

/** These declarations exercise both references found by the baseline and its limits. */
const declarations = [
  'function D(x: Hidden): void {}',
  'class D { value!: Hidden }',
  'const D: Hidden = { x: 1 }',
  'type D = Hidden[]',
  'interface D { value: Hidden }',
  'interface D extends Hidden {}',
  'class D extends HiddenClass {}',
  'type D<T> = T extends Promise<infer Hidden> ? Hidden : never',
  'type D<T> = { [Hidden in keyof T]: Hidden }',
  'type D = Namespace.Member',
  'type D = typeof hiddenValue',
  'const D = { ...({} as Hidden) }',
  'const { D, other }: { D: number; other: Hidden } = { D: 1, other: { x: 1 } }',
  'class D { m(x: string): string; m(x: string | Hidden): string { return "" } }',
]
const prelude =
  'interface Hidden { x: number } class HiddenClass {} namespace Namespace { export interface Member {} } const hiddenValue = 1;\n'

describe('forgotten-export export forms', () => {
  // Ambient modules retain the existing rule behavior, including its scope limits.
  it.each([false, true])(
    'preserves ambient behavior with strict program %s',
    (strict) => {
      for (const source of [
        'interface Hidden {} declare module "m" { export default interface D { value: Hidden } }',
        'interface Hidden {} declare module "m" { interface D { value: Hidden } export { D as Alias } }',
        'interface Hidden {} declare module "a" { export interface Hidden {} } declare module "b" { interface D { value: Hidden } export { D as Alias } }',
      ]) {
        expect(diagnostics(source, strict)).toEqual([])
      }
    },
  )

  // A default in one ambient module must not change another module's output.
  it.each([false, true])(
    'preserves cross-module diagnostics with strict program %s',
    (strict) => {
      const source =
        'interface D {} declare module "a" { export default interface D {} } declare module "b" { export interface B { value: D } }'
      expect(diagnostics(source, strict)).toEqual([
        'The symbol "D" needs to be exported because it is referenced by the exported API "B".',
      ])
    },
  )

  // A sole default interface preserves the inline form's attribution and order.
  it.each([false, true])(
    'preserves default interface diagnostic order with strict program %s',
    (strict) => {
      const prefix = 'interface First {} interface Second {} '
      const inline = `${prefix}export interface D { first: First; second: Second }`
      const defaulted = `${prefix}export default interface D { first: First; second: Second }`
      const expected = [
        'The symbol "First" needs to be exported because it is referenced by the exported API "D".',
        'The symbol "Second" needs to be exported because it is referenced by the exported API "D".',
      ]
      expect(diagnostics(inline, strict)).toEqual(expected)
      expect(diagnostics(defaulted, strict)).toEqual(expected)
      const sharedPrefix =
        'interface Hidden {} interface Other {} export interface Earlier { value: Hidden } '
      const sharedExpected = [
        'The symbol "Hidden" needs to be exported because it is referenced by the exported API "Earlier".',
        'The symbol "Other" needs to be exported because it is referenced by the exported API "D".',
      ]
      expect(
        diagnostics(
          `${sharedPrefix}export interface D { value: Hidden; other: Other }`,
          strict,
        ),
      ).toEqual(sharedExpected)
      expect(
        diagnostics(
          `${sharedPrefix}export default interface D { value: Hidden; other: Other }`,
          strict,
        ),
      ).toEqual(sharedExpected)
    },
  )

  // Import bindings retain the baseline behavior even when they share a name.
  it.each([false, true])(
    'preserves behavior with imported bindings and strict program %s',
    (strict) => {
      for (const imported of [
        'import { value as D } from "./peer";',
        'import D from "./peer";',
        'import * as D from "./peer";',
        'import D = require("./peer");',
      ]) {
        expect(
          diagnostics(
            `${imported} interface Hidden {} export default interface D { value: Hidden }`,
            strict,
          ),
        ).toEqual([])
      }
    },
  )

  // Only a sole default interface gets the inline export's diagnostics.
  it.each([false, true])(
    'checks a sole default interface with strict program %s',
    (strict) => {
      const prefix = 'interface Hidden {}\n'
      const expected = [
        'The symbol "Hidden" needs to be exported because it is referenced by the exported API "D".',
      ]
      expect(
        diagnostics(`${prefix}export interface D { value: Hidden }`, strict),
      ).toEqual(expected)
      expect(
        diagnostics(
          `${prefix}export default interface D { value: Hidden }`,
          strict,
        ),
      ).toEqual(expected)
    },
  )

  // Merged default interfaces retain the baseline behavior, including when
  // another export independently exposes the same binding.
  it.each([false, true])(
    'preserves merged behavior with strict program %s',
    (strict) => {
      for (const [other, baseline] of [
        ['namespace D { export type T = Hidden }', 'T'],
        ['namespace D.Inner { export type T = Hidden }', 'T'],
        ['const D: Hidden = {};', null],
        ['interface D { other: Hidden }', null],
      ]) {
        const source = `interface Hidden {} export default interface D { value: Hidden } ${other}`
        expect(diagnostics(source, strict)).toEqual(
          baseline
            ? [
                `The symbol "Hidden" needs to be exported because it is referenced by the exported API "${baseline}".`,
              ]
            : [],
        )
        expect(diagnostics(`${source} export { D }`, strict)).toEqual([
          'The symbol "Hidden" needs to be exported because it is referenced by the exported API "D".',
        ])
      }
    },
  )

  it.each([false, true])(
    'accepts exported references in default interfaces with strict program %s',
    (strict) => {
      expect(
        diagnostics(
          'export interface Hidden {}\nexport default interface D { value: Hidden }',
          strict,
        ),
      ).toEqual([])
    },
  )

  it('emits the signature of a default interface', () => {
    expect(
      declarationOutput(
        'interface Hidden {}\nexport default interface D { value: Hidden }',
      ),
    ).toBe(
      'interface Hidden {\n}\nexport default interface D {\n    value: Hidden;\n}\nexport {};\n',
    )
  })

  it('resolves aliases by local binding rather than public spelling', () => {
    const expected = [
      'The symbol "Hidden" needs to be exported because it is referenced by the exported API "D".',
    ]
    const source =
      'interface Hidden {}\nfunction D(x: Hidden): void {}\nexport { D as Hidden };'
    expect(diagnostics(source)).toEqual(expected)
    expect(
      diagnostics('interface Hidden {}\nexport function D(x: Hidden): void {}'),
    ).toEqual(expected)
    expect(declarationOutput(source)).toBe(
      'interface Hidden {\n}\ndeclare function D(x: Hidden): void;\nexport { D as Hidden };\n',
    )
    const exportedType =
      'interface Foo {}\nexport { Foo as Bar };\nexport function D(x: Foo): void {}'
    expect(diagnostics(exportedType)).toEqual(
      diagnostics(
        'export interface Foo {}\nexport function D(x: Foo): void {}',
      ),
    )
    expect(declarationOutput(exportedType)).toBe(
      'interface Foo {\n}\nexport { Foo as Bar };\nexport declare function D(x: Foo): void;\n',
    )
  })

  it('retains the baseline behavior for nested export aliases', () => {
    const source =
      'interface Hidden {} namespace N { interface D {} export { D as Hidden } } export function F(x: Hidden): void {}'
    expect(diagnostics(source)).toEqual([])
  })

  it.each([
    [
      'const global = 0\nexport { global }',
      'declare const global = 0;\nexport { global };\n',
    ],
    [
      'const global = 0\nexport default global',
      'declare const global = 0;\nexport default global;\n',
    ],
    [
      'export default class global {}',
      'export default class global {\n}\nexport {};\n',
    ],
  ])(
    'does not treat global augmentation as a binding: %s',
    (declaration, emitted) => {
      const prefix =
        'interface Hidden {}\ndeclare global { interface Window { extra: Hidden } }\n'
      const source = `${prefix}${declaration}`
      expect(diagnostics(source)).toEqual(
        diagnostics(`${prefix}export const global = 0`),
      )
      expect(diagnostics(source)).toEqual([])
      expect(declarationOutput(source)).toBe(
        `interface Hidden {\n}\ndeclare global {\n    interface Window {\n        extra: Hidden;\n    }\n}\n${emitted}`,
      )
    },
  )

  it('does not treat string-named ambient modules as local bindings', () => {
    const source =
      'interface Hidden {} declare module "D" { interface X { x: Hidden } } const D = 0; export { D }'
    expect(diagnostics(source)).toEqual(
      diagnostics(
        'interface Hidden {} declare module "D" { interface X { x: Hidden } } export const D = 0',
      ),
    )
    expect(diagnostics(source)).toEqual([])
  })

  it('preserves baseline treatment of import and export assignments', () => {
    const source =
      'interface Hidden {} namespace N { export interface T { x: Hidden } } import D = N; export = D'
    const expected = [
      'The symbol "Hidden" needs to be exported because it is referenced by the exported API "T".',
    ]
    expect(diagnostics(source)).toEqual(expected)
    expect(declarationOutput(source)).toBe(
      'interface Hidden {\n}\ndeclare namespace N {\n    interface T {\n        x: Hidden;\n    }\n}\nimport D = N;\nexport = D;\n',
    )
    expect(
      diagnostics(
        'interface Hidden {} namespace N { export interface T { x: Hidden } } import D = N; export { D }',
      ),
    ).toEqual(expected)
  })

  it('does not treat a require import alias as a local declaration to inspect', () => {
    const source = "import D = require('typescript'); export { D };"
    expect(diagnostics(source)).toEqual([])
    expect(declarationOutput(source)).toBe(
      "import D = require('typescript');\nexport { D };\n",
    )
  })

  for (const declaration of declarations) {
    for (const suffix of [
      'export { D }',
      'export { D as alias }',
      'export default D',
    ]) {
      it(`matches inline for ${declaration} with ${suffix}`, () => {
        expect(diagnostics(`${prelude}${declaration}; ${suffix}`)).toEqual(
          diagnostics(`${prelude}export ${declaration}`),
        )
      })
    }
  }

  for (const declaration of [
    'function D(x: Hidden): void {}',
    'class D { value!: Hidden }',
  ]) {
    it(`matches inline for a named default ${declaration}`, () => {
      expect(diagnostics(`${prelude}export default ${declaration}`)).toEqual(
        diagnostics(`${prelude}export ${declaration}`),
      )
    })
  }

  it('checks anonymous default function and class signatures', () => {
    for (const [anonymous, named] of [
      ['function (x: Hidden): void {}', 'function D(x: Hidden): void {}'],
      ['class { value!: Hidden }', 'class D { value!: Hidden }'],
    ]) {
      const inline = diagnostics(`${prelude}export ${named}`).map((message) =>
        message.replace('"D"', '"<unknown>"'),
      )
      expect(diagnostics(`${prelude}export default ${anonymous}`)).toEqual(
        inline,
      )
    }
  })

  it('preserves inline exported-name collection and does not resolve re-exports', () => {
    const code = `${prelude} namespace N { export interface Hidden {} } export function D(x: Hidden): void {}`
    expect(diagnostics(code)).toEqual([])
    expect(
      diagnostics(
        `${prelude} function D(x: Hidden): void {} export { D } from './other'`,
      ),
    ).toEqual([])
  })

  it.each(['', 'export type Public = Hidden'])(
    'preserves nested exported names for inline and indirect namespaces: %s',
    (publicType) => {
      const prefix = 'interface Hidden {}'
      const declaration =
        'namespace N { export const value = 1; export interface Hidden {}; export type D = Hidden }'
      const inline = diagnostics(
        `${prefix} export ${declaration} ${publicType}`,
      )
      expect(inline).toEqual([])
      for (const suffix of [
        'export { N }',
        'export { N as Alias }',
        'export default N',
      ]) {
        expect(
          diagnostics(`${prefix} ${declaration} ${suffix}; ${publicType}`),
        ).toEqual(inline)
      }
    },
  )

  it('reports once when a declaration has several exports', () => {
    expect(
      diagnostics(
        `${prelude} function D(x: Hidden): void {} export { D as alias }; export default D`,
      ),
    ).toEqual([
      'The symbol "Hidden" needs to be exported because it is referenced by the exported API "D".',
    ])
  })

  it('preserves inline namespace reference ordering', () => {
    expect(
      diagnostics(
        'interface Hidden {} namespace N { export type T = Hidden } export type D = Hidden',
      ),
    ).toEqual([
      'The symbol "Hidden" needs to be exported because it is referenced by the exported API "T".',
    ])
  })

  it.each(['export { D }', 'export default D'])(
    'ignores block var redeclarations for %s',
    (suffix) => {
      const prefix = 'interface Hidden {}'
      expect(
        diagnostics(
          `${prefix} var D: number = 0; { var D: Hidden = 1; } ${suffix}`,
        ),
      ).toEqual(
        diagnostics(
          `${prefix} export var D: number = 0; { var D: Hidden = 1; }`,
        ),
      )
      expect(
        diagnostics(
          `${prefix} var D: number = 0; { var D: Hidden = 1; } ${suffix}`,
        ),
      ).toEqual([])
    },
  )

  it('preserves inline encounter order through decorator callbacks', () => {
    const source =
      'interface Hidden {} @dec(() => { namespace N { export type T = Hidden } }) export class D { value!: Hidden }'
    expect(diagnostics(source)).toEqual([
      'The symbol "Hidden" needs to be exported because it is referenced by the exported API "D".',
    ])
  })

  it('matches inline attribution for indirect dotted namespaces', () => {
    const declaration = 'namespace D.Inner { export const value: Hidden = {} }'
    const inline = diagnostics(`interface Hidden {} export ${declaration}`)
    expect(inline).toEqual([
      'The symbol "Hidden" needs to be exported because it is referenced by the exported API "<unknown>".',
    ])
    for (const suffix of [
      'export { D }',
      'export { D as alias }',
      'export default D',
    ]) {
      expect(
        diagnostics(`interface Hidden {} ${declaration} ${suffix}`),
      ).toEqual(inline)
    }
  })

  it('includes dotted namespaces alongside merged scope definitions', () => {
    const prefix = 'interface Hidden {} interface Other {}'
    const declaration =
      'namespace D.Inner.Deep { export const value: Hidden = {} }'
    const ordinary = 'class D { value!: Other }'
    const inline = diagnostics(
      `${prefix} export ${ordinary} export ${declaration}`,
    )
    expect(inline).toEqual([
      'The symbol "Other" needs to be exported because it is referenced by the exported API "D".',
      'The symbol "Hidden" needs to be exported because it is referenced by the exported API "<unknown>".',
    ])
    for (const suffix of [
      'export { D }',
      'export { D as Alias }',
      'export default D',
    ]) {
      expect(
        diagnostics(`${prefix} ${ordinary} ${declaration} ${suffix}`),
      ).toEqual(inline)
    }
    expect(
      diagnostics(`${prefix} export default ${ordinary} ${declaration}`),
    ).toEqual(inline)
  })

  it('attributes nested namespace references to the enclosing exported declaration', () => {
    const prefix = 'interface Hidden {} '
    const namespace = 'namespace D { export const value: Hidden = {} }'
    const expected = [
      'The symbol "Hidden" needs to be exported because it is referenced by the exported API "D".',
    ]
    expect(diagnostics(`${prefix}export ${namespace}`)).toEqual(expected)
    for (const suffix of [
      'export { D }',
      'export { D as Alias }',
      'export default D',
    ]) {
      expect(diagnostics(`${prefix}${namespace} ${suffix}`)).toEqual(expected)
    }
    const classDeclaration = 'class D {}'
    expect(
      diagnostics(`${prefix}export ${classDeclaration} export ${namespace}`),
    ).toEqual(expected)
    expect(
      diagnostics(`${prefix}export default ${classDeclaration} ${namespace}`),
    ).toEqual(expected)
  })

  it('matches inline destructuring when a type shares its binding name', () => {
    const declaration = 'const { D }: { D: D } = { D: {} }'
    const inline = diagnostics(`export interface D {} export ${declaration}`)
    expect(inline).toEqual([])
    for (const suffix of [
      'export { D }',
      'export { D as Alias }',
      'export default D',
    ]) {
      expect(diagnostics(`interface D {} ${declaration}; ${suffix}`)).toEqual(
        inline,
      )
    }
  })

  // Each fixture puts the hidden reference in a meaning that must survive merging.
  it.each([
    [
      'interface D { value: Hidden }',
      'function D(): void {}',
      'interface D {\n    value: Hidden;\n}',
      'declare function D(): void;',
    ],
    [
      'interface D { value: Hidden }',
      'class D {}',
      'interface D {\n    value: Hidden;\n}',
      'declare class D {\n}',
    ],
    [
      'function D(): void {}',
      'namespace D { export type T = Hidden }',
      'declare function D(): void;',
      'declare namespace D {\n    type T = Hidden;\n}',
    ],
    [
      'class D {}',
      'namespace D { export type T = Hidden }',
      'declare class D {\n}',
      'declare namespace D {\n    type T = Hidden;\n}',
    ],
    [
      'enum D { A }',
      'namespace D { export type T = Hidden }',
      'declare enum D {\n    A = 0\n}',
      'declare namespace D {\n    type T = Hidden;\n}',
    ],
    [
      'type D = Hidden',
      'const D = 1',
      'type D = Hidden;',
      'declare const D = 1;',
    ],
    [
      'interface D { a: number }',
      'interface D { value: Hidden }',
      'interface D {\n    a: number;\n}',
      'interface D {\n    value: Hidden;\n}',
    ],
  ])(
    'checks every merged declaration: %s and %s',
    (first, second, emittedFirst, emittedSecond) => {
      const prefix = 'interface Hidden { x: number }\n'
      const expected = [
        'The symbol "Hidden" needs to be exported because it is referenced by the exported API "D".',
      ]
      expect(diagnostics(`${prefix}export ${first}\nexport ${second}`)).toEqual(
        expected,
      )
      for (const suffix of [
        'export { D }',
        'export { D as Alias }',
        'export default D',
      ]) {
        const source = `${prefix}${first}\n${second}\n${suffix}`
        expect(diagnostics(source)).toEqual(expected)
        expect(declarationOutput(source)).toBe(
          `interface Hidden {\n    x: number;\n}\n${emittedFirst}\n${emittedSecond}\n${suffix};\n`,
        )
      }
    },
  )

  it('reports a shared hidden reference only once across merged declarations and exports', () => {
    const source =
      'interface Hidden {} interface D { value: Hidden } function D(x: Hidden): void {} export { D, D as Alias }; export default D'
    expect(diagnostics(source)).toEqual([
      'The symbol "Hidden" needs to be exported because it is referenced by the exported API "D".',
    ])
  })

  // A named default exposes each declaration merged into its local binding.
  it.each([
    [
      'class D { value!: D.T }',
      'namespace D { type U = Hidden; export interface T { value: U } }',
      'interface Hidden {\n}\nexport default class D {\n    value: D.T;\n}\ndeclare namespace D {\n    type U = Hidden;\n    export interface T {\n        value: U;\n    }\n    export {};\n}\nexport {};\n',
      'D',
    ],
    [
      'function D(): void {}',
      'namespace D { export type T = Hidden }',
      'export default function D(): void;\n',
      'D',
    ],
    ['class D {}', 'interface D { value: Hidden }', null, 'D'],
    [
      'function D(): void {}',
      'interface D { value: Hidden }',
      'export default function D(): void;\n',
      'D',
    ],
  ])(
    'checks named default merges: %s and %s',
    (first, second, emitted, name) => {
      const prefix = 'interface Hidden {}\n'
      const expected = [
        `The symbol "Hidden" needs to be exported because it is referenced by the exported API "${name}".`,
      ]
      const source = `${prefix}export default ${first}\n${second}`
      expect(diagnostics(`${prefix}export ${first}\nexport ${second}`)).toEqual(
        expected,
      )
      expect(diagnostics(source)).toEqual(expected)
      // TypeScript rejects a default class merged with an interface, but the
      // syntax-only rule still matches the inline form for that input.
      if (emitted !== null) expect(declarationOutput(source)).toBe(emitted)
    },
  )

  it('emits the referenced types in dotted namespace and destructuring exports', () => {
    const dotted = declarationOutput(
      'interface Hidden {} namespace D.Inner { export const value: Hidden = {} } export { D as alias }',
    )
    expect(dotted).toContain('namespace D.Inner')
    expect(dotted).toContain('const value: Hidden;')
    const binding = declarationOutput(
      'interface D {} const { D }: { D: D } = { D: {} }; export default D',
    )
    expect(binding).toContain('declare const D: D;')
    expect(binding).toContain('export default D;')
  })

  it('resolves exports before declarations and preserves inline diagnostic order', () => {
    expect(
      diagnostics(
        `${prelude} export { D as alias }; function D(x: Hidden): void {}`,
      ),
    ).toEqual(diagnostics(`${prelude} export function D(x: Hidden): void {}`))
    expect(
      diagnostics(
        `${prelude} function D(x: Hidden): void {} export { D }; export function E(x: Hidden): void {}`,
      ),
    ).toEqual([
      'The symbol "Hidden" needs to be exported because it is referenced by the exported API "D".',
    ])
    expect(
      diagnostics(
        'interface Hidden {} export { Hidden as Alias }; export function D(x: Hidden): void {}',
      ),
    ).toEqual([])
  })

  it('walks overload implementations as inline exports do', () => {
    const overload = 'function D(x: string): string;'
    const implementation =
      'function D(x: string | Hidden): string { return "" }'
    for (const suffix of [
      'export { D }',
      'export { D as alias }',
      'export default D',
    ]) {
      expect(
        diagnostics(`${prelude}${overload} ${implementation} ${suffix}`),
      ).toEqual(
        diagnostics(`${prelude}export ${overload} export ${implementation}`),
      )
    }
  })

  it.each(['export { D }', 'export { D as Alias }', 'export default D'])(
    'does not export a sibling declarator through %s',
    (suffix) => {
      const source = `interface Hidden {}\nconst D: Hidden = {}, Hidden = 1;\n${suffix};`
      const inline =
        'interface Hidden {}\nexport const D: Hidden = {};\nconst Hidden = 1;'
      const expected = [
        'The symbol "Hidden" needs to be exported because it is referenced by the exported API "D".',
      ]
      expect(diagnostics(inline)).toEqual(expected)
      expect(diagnostics(source)).toEqual(expected)
      expect(declarationOutput(source)).toBe(
        `interface Hidden {\n}\ndeclare const D: Hidden, Hidden = 1;\n${suffix};\n`,
      )
    },
  )

  it('checks only the selected variable declarator signature', () => {
    const source =
      'interface Hidden {}\nconst D = 0, sibling: Hidden = {};\nexport { D };'
    expect(diagnostics(source)).toEqual([])
    expect(declarationOutput(source)).toBe(
      'declare const D = 0;\nexport { D };\n',
    )
  })

  it('keeps declaration order and each inline name when exporting multiple declarators', () => {
    const prefix = 'interface First {} interface Second {} '
    const declaration = 'const A: First = {}, B: Second = {}'
    expect(diagnostics(`${prefix}${declaration}; export { B, A }`)).toEqual(
      diagnostics(
        `${prefix}export const A: First = {}; export const B: Second = {}`,
      ),
    )
  })

  it.each([false, true])(
    'matches split inline declarators with strict program %s',
    (strict) => {
      const prefix = 'interface Hidden {} '
      const expected = [
        'The symbol "Hidden" needs to be exported because it is referenced by the exported API "api".',
      ]
      const inline = `${prefix}export const first = 0; export const api: Hidden = {}`
      expect(diagnostics(inline, strict)).toEqual(expected)
      for (const suffix of [
        'export { first, api }',
        'export { api as Alias, first }',
        'export { first }; export default api',
      ]) {
        expect(
          diagnostics(
            `${prefix}const first = 0, api: Hidden = {}; ${suffix}`,
            strict,
          ),
        ).toEqual(expected)
      }
    },
  )

  it.each([false, true])(
    'preserves nested export traversal order with strict program %s',
    (strict) => {
      const prefix = 'interface Hidden {} '
      const first = 'const a = () => { namespace N { export type T = Hidden } }'
      const expected = [
        'The symbol "Hidden" needs to be exported because it is referenced by the exported API "T".',
      ]
      expect(
        diagnostics(`${prefix}${first}; export const api: Hidden = {}`, strict),
      ).toEqual(expected)
      for (const suffix of [
        'export { api }',
        'export { api as Alias }',
        'export default api',
      ]) {
        expect(
          diagnostics(
            `${prefix}const a = () => { namespace N { export type T = Hidden } }, api: Hidden = {}; ${suffix}`,
            strict,
          ),
        ).toEqual(expected)
      }
    },
  )

  it.each(['export { D }', 'export { D as Alias }', 'export default D'])(
    'does not export a sibling destructured binding through %s',
    (suffix) => {
      const source = `interface Hidden {}\nconst obj = { D: {}, Hidden: 1 };\nconst { D, Hidden }: { D: Hidden; Hidden: number } = obj;\n${suffix};`
      const inline =
        'interface Hidden {}\nconst obj = { D: {}, Hidden: 1 };\nexport const { D }: { D: Hidden } = obj;\nconst Hidden = obj.Hidden;'
      const expected = [
        'The symbol "Hidden" needs to be exported because it is referenced by the exported API "<unknown>".',
      ]
      expect(diagnostics(inline)).toEqual(expected)
      expect(diagnostics(source)).toEqual(expected)
      expect(declarationOutput(source)).toBe(
        `interface Hidden {\n}\ndeclare const D: Hidden, Hidden: number;\n${suffix};\n`,
      )
    },
  )

  it('emits the expected full declarations for exposed signatures', () => {
    const source =
      'interface Hidden { x: number }\nfunction f(x: Hidden): void {}\nclass C { value!: Hidden }\nconst v: Hidden = { x: 1 };\ntype T = Hidden[];\nexport { f, C, v, T };'
    const options: ts.CompilerOptions = {
      declaration: true,
      emitDeclarationOnly: true,
      noEmitOnError: true,
      strict: true,
      types: [],
      skipLibCheck: true,
    }
    const host = ts.createCompilerHost(options)
    const originalGetSourceFile = host.getSourceFile.bind(host)
    host.getSourceFile = (name, version, onError, create) =>
      name === 'fixture.ts'
        ? ts.createSourceFile(name, source, version)
        : originalGetSourceFile(name, version, onError, create)
    let emitted = ''
    host.writeFile = (_name, content) => {
      emitted = content
    }
    const program = ts.createProgram(['fixture.ts'], options, host)
    expect(ts.getPreEmitDiagnostics(program)).toEqual([])
    expect(program.emit().emitSkipped).toBe(false)
    expect(emitted).toBe(
      'interface Hidden {\n    x: number;\n}\ndeclare function f(x: Hidden): void;\ndeclare class C {\n    value: Hidden;\n}\ndeclare const v: Hidden;\ntype T = Hidden[];\nexport { f, C, v, T };\n',
    )
    expect(diagnostics(source)).toHaveLength(1)
  })

  it.each([
    ['function D(x: Hidden): void {}', 'declare function D(x: Hidden): void;'],
    ['class D { value!: Hidden }', 'declare class D {\n    value: Hidden;\n}'],
    ['const D: Hidden = { x: 1 }', 'declare const D: Hidden;'],
    ['type D = Hidden[]', 'type D = Hidden[];'],
  ])('reports and emits the full signature of %s', (declaration, expected) => {
    const source = `interface Hidden { x: number }\n${declaration}; export { D };`
    const options: ts.CompilerOptions = {
      declaration: true,
      emitDeclarationOnly: true,
      noEmitOnError: true,
      strict: true,
      types: [],
      skipLibCheck: true,
    }
    const host = ts.createCompilerHost(options)
    const original = host.getSourceFile.bind(host)
    host.getSourceFile = (name, version, onError, create) =>
      name === 'fixture.ts'
        ? ts.createSourceFile(name, source, version)
        : original(name, version, onError, create)
    let emitted = ''
    host.writeFile = (_name, content) => {
      emitted = content
    }
    const program = ts.createProgram(['fixture.ts'], options, host)
    expect(ts.getPreEmitDiagnostics(program)).toEqual([])
    expect(program.emit().emitSkipped).toBe(false)
    expect(emitted).toBe(
      `interface Hidden {\n    x: number;\n}\n${expected}\nexport { D };\n`,
    )
    expect(diagnostics(source)).toEqual([
      'The symbol "Hidden" needs to be exported because it is referenced by the exported API "D".',
    ])
    expect(
      diagnostics(`interface Hidden { x: number }\nexport ${declaration}`),
    ).toEqual(diagnostics(source))
  })

  it('checks the entire emitted declaration for an inferred property access', () => {
    const source =
      'interface Hidden { x: number }\nconst D = ({} as Hidden).x; export { D };'
    const options: ts.CompilerOptions = {
      declaration: true,
      emitDeclarationOnly: true,
      noEmitOnError: true,
      strict: true,
      types: [],
      skipLibCheck: true,
    }
    const host = ts.createCompilerHost(options)
    const original = host.getSourceFile.bind(host)
    host.getSourceFile = (name, version, onError, create) =>
      name === 'fixture.ts'
        ? ts.createSourceFile(name, source, version)
        : original(name, version, onError, create)
    let emitted = ''
    host.writeFile = (_name, content) => {
      emitted = content
    }
    const program = ts.createProgram(['fixture.ts'], options, host)
    expect(ts.getPreEmitDiagnostics(program)).toEqual([])
    expect(program.emit().emitSkipped).toBe(false)
    expect(emitted).toBe('declare const D: number;\nexport { D };\n')
    expect(diagnostics(source)).toEqual(
      diagnostics(
        'interface Hidden { x: number }\nexport const D = ({} as Hidden).x;',
      ),
    )
  })
})
