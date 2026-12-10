import { RuleTester } from '@typescript-eslint/rule-tester'
import { describe, it, afterAll } from 'vitest'
import * as tseslintParser from '@typescript-eslint/parser'
import { forgottenExport } from '../../src/rules/forgotten-export'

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

describe('forgotten-export', () => {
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
      // A const assertion on literal values emits only readonly literal types.
      {
        code: `
export function make() {
  return { label: 'visible', values: [1, 2] } as const;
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
      // A const assertion preserves named types in the emitted return type.
      {
        code: `
interface Hidden { label: string }

export function make() {
  return { value: { label: 'visible' } as Hidden } as const;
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
interface Hidden { label: string }
interface Other { count: number }

export function make() {
  return {
    nested: { value: { label: 'visible' } as Hidden } as const,
    other: { count: 1 } as Other,
  } as const;
}
`,
        errors: [
          {
            messageId: 'forgottenExport',
            data: { name: 'Hidden', exportedName: 'make' },
          },
          {
            messageId: 'forgottenExport',
            data: { name: 'Other', exportedName: 'make' },
          },
        ],
      },
      {
        code: `
interface Hidden { label: string }

export function make() {
  return [{ label: 'visible' } as Hidden] as const;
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
interface Hidden { label: string }

export function make() {
  return <const>{ value: { label: 'visible' } as Hidden };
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
