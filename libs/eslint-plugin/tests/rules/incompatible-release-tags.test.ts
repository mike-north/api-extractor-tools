import * as path from 'node:path'
import { RuleTester } from '@typescript-eslint/rule-tester'
import { describe, it, afterAll } from 'vitest'
import * as tseslintParser from '@typescript-eslint/parser'
import { incompatibleReleaseTags } from '../../src/rules/incompatible-release-tags'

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

describe('incompatible-release-tags', () => {
  ruleTester.run('incompatible-release-tags', incompatibleReleaseTags, {
    valid: [
      // Decorators and typed parameter defaults are not emitted
      {
        code: `
/**
 * An internal type.
 * @internal
 */
export interface Internal {
  x: number;
}

/** @public */
export declare function Inject(token: unknown): ParameterDecorator;
declare const v: unknown;

/** @public */
export class Service {
  constructor(
    @Inject(v as Internal) private readonly config: string,
    private readonly n: number = (v as Internal).x,
  ) {}
}

/** @public */
export class Q {
  private constructor(public m: number = (v as Internal).x) {}
}
`,
      },
      // Callbacks and call arguments in a returned expression don't decide
      // the return type
      {
        code: `
/**
 * An internal type.
 * @internal
 */
export interface Internal {
  x: number;
}

/** @public */
export function f(items: number[]) {
  return items.map((i: Internal) => i.x);
}

/** @public */
export const g = () => String({ x: 1 } as Internal);

/** @public */
export function parse(x: string): number;
export function parse(x: unknown) {
  return { x } as Internal;
}
`,
      },
      // Public API using public type
      {
        code: `
/**
 * A public interface.
 * @public
 */
export interface MyInterface {
  name: string;
}

/**
 * A public function.
 * @public
 */
export function myFunction(param: MyInterface): void {}
`,
      },
      // Public API using beta type (beta is less visible, but this is OK since beta >= beta in some interpretations)
      // Actually, let's make this more strict - public should only use public
      {
        code: `
/**
 * A beta interface.
 * @beta
 */
export interface MyInterface {
  name: string;
}

/**
 * A beta function.
 * @beta
 */
export function myFunction(param: MyInterface): void {}
`,
      },
      // Alpha API using alpha type
      {
        code: `
/**
 * An alpha interface.
 * @alpha
 */
export interface MyInterface {
  name: string;
}

/**
 * An alpha function.
 * @alpha
 */
export function myFunction(param: MyInterface): void {}
`,
      },
      // Internal API using internal type
      {
        code: `
/**
 * An internal interface.
 * @internal
 */
export interface MyInterface {
  name: string;
}

/**
 * An internal function.
 * @internal
 */
export function myFunction(param: MyInterface): void {}
`,
      },
      // Beta API using public type (more visible)
      {
        code: `
/**
 * A public interface.
 * @public
 */
export interface MyInterface {
  name: string;
}

/**
 * A beta function.
 * @beta
 */
export function myFunction(param: MyInterface): void {}
`,
      },
      // Alpha API using public type (more visible)
      {
        code: `
/**
 * A public interface.
 * @public
 */
export interface MyInterface {
  name: string;
}

/**
 * An alpha function.
 * @alpha
 */
export function myFunction(param: MyInterface): void {}
`,
      },
      // Members with their own tag, and private members, are checked at
      // their own visibility or not at all
      {
        code: `
/**
 * An internal type.
 * @internal
 */
export interface Secret {
  value: string;
}

/**
 * A public class.
 * @public
 */
export class Pub {
  /** @internal */
  _s?: Secret;
  /** @internal */
  _get(): Secret | undefined {
    return this._s;
  }
  private t?: Secret;
  #u?: Secret;
  private constructor() {}
}
`,
      },
      // A typed variable's initializer and a satisfies check are not emitted
      {
        code: `
/**
 * An internal type.
 * @internal
 */
export interface Shape {
  a: number;
}

/**
 * A config.
 * @public
 */
export const cfg = { a: 1 } satisfies Shape;

/**
 * A number.
 * @public
 */
export const n: number = ({ a: 1 } as Shape).a;
`,
      },
      // A type parameter shadows a tagged top-level name; nested and merged
      // declarations do not make a top-level name less visible
      {
        code: `
/**
 * An internal alias.
 * @internal
 */
type T = string;

/**
 * Identity.
 * @public
 */
export function id<T>(x: T): T {
  return x;
}

/**
 * A public item.
 * @public
 */
export interface Item {
  name: string;
}

function local(): void {
  /** @internal */
  interface Item {
    hidden: boolean;
  }
}

/**
 * A merged interface.
 * @public
 */
export interface Merged {
  a: string;
}

/** @internal */
export interface Merged {
  b: string;
}

/**
 * Uses them.
 * @public
 */
export function use(item: Item, merged: Merged): void {}
`,
      },
    ],
    invalid: [
      // A private parameter property's type stays in the constructor
      // signature
      {
        code: `
/**
 * An internal type.
 * @internal
 */
export interface Secret {
  value: string;
}

/**
 * A public class.
 * @public
 */
export class Pub {
  constructor(private v?: Secret) {}
}
`,
        errors: [
          {
            messageId: 'incompatibleReleaseTags',
            data: {
              exportedName: 'Pub',
              exportedTag: '@public',
              referencedName: 'Secret',
              referencedTag: '@internal',
            },
          },
        ],
      },
      // Overload signatures and ambient functions are checked
      {
        code: `
/**
 * An internal type.
 * @internal
 */
export interface Secret {
  value: string;
}

/**
 * Overloaded.
 * @public
 */
export function f(x: Secret): void;
export function f(x: string): void;
export function f(x: unknown): void {}

/**
 * Ambient.
 * @public
 */
export declare function g(): Secret;
`,
        errors: [
          {
            messageId: 'incompatibleReleaseTags',
            data: {
              exportedName: 'f',
              exportedTag: '@public',
              referencedName: 'Secret',
              referencedTag: '@internal',
            },
          },
          {
            messageId: 'incompatibleReleaseTags',
            data: {
              exportedName: 'g',
              exportedTag: '@public',
              referencedName: 'Secret',
              referencedTag: '@internal',
            },
          },
        ],
      },
      // Public API using internal type
      {
        code: `
/**
 * An internal interface.
 * @internal
 */
interface MyInterface {
  name: string;
}

/**
 * A public function.
 * @public
 */
export function myFunction(param: MyInterface): void {}
`,
        errors: [
          {
            messageId: 'incompatibleReleaseTags',
            data: {
              exportedName: 'myFunction',
              exportedTag: '@public',
              referencedName: 'MyInterface',
              referencedTag: '@internal',
            },
          },
        ],
      },
      // Public API using alpha type
      {
        code: `
/**
 * An alpha interface.
 * @alpha
 */
interface MyInterface {
  name: string;
}

/**
 * A public function.
 * @public
 */
export function myFunction(param: MyInterface): void {}
`,
        errors: [
          {
            messageId: 'incompatibleReleaseTags',
            data: {
              exportedName: 'myFunction',
              exportedTag: '@public',
              referencedName: 'MyInterface',
              referencedTag: '@alpha',
            },
          },
        ],
      },
      // Beta API using internal type
      {
        code: `
/**
 * An internal interface.
 * @internal
 */
interface MyInterface {
  name: string;
}

/**
 * A beta function.
 * @beta
 */
export function myFunction(param: MyInterface): void {}
`,
        errors: [
          {
            messageId: 'incompatibleReleaseTags',
            data: {
              exportedName: 'myFunction',
              exportedTag: '@beta',
              referencedName: 'MyInterface',
              referencedTag: '@internal',
            },
          },
        ],
      },
      // Beta API using alpha type
      {
        code: `
/**
 * An alpha interface.
 * @alpha
 */
interface MyInterface {
  name: string;
}

/**
 * A beta function.
 * @beta
 */
export function myFunction(param: MyInterface): void {}
`,
        errors: [
          {
            messageId: 'incompatibleReleaseTags',
            data: {
              exportedName: 'myFunction',
              exportedTag: '@beta',
              referencedName: 'MyInterface',
              referencedTag: '@alpha',
            },
          },
        ],
      },
      // Alpha API using internal type
      {
        code: `
/**
 * An internal interface.
 * @internal
 */
interface MyInterface {
  name: string;
}

/**
 * An alpha function.
 * @alpha
 */
export function myFunction(param: MyInterface): void {}
`,
        errors: [
          {
            messageId: 'incompatibleReleaseTags',
            data: {
              exportedName: 'myFunction',
              exportedTag: '@alpha',
              referencedName: 'MyInterface',
              referencedTag: '@internal',
            },
          },
        ],
      },
      // Public interface with internal type property
      {
        code: `
/**
 * An internal type.
 * @internal
 */
type InternalType = string;

/**
 * A public interface.
 * @public
 */
export interface MyInterface {
  value: InternalType;
}
`,
        errors: [
          {
            messageId: 'incompatibleReleaseTags',
            data: {
              exportedName: 'MyInterface',
              exportedTag: '@public',
              referencedName: 'InternalType',
              referencedTag: '@internal',
            },
          },
        ],
      },
      // Public API using an exported beta type
      {
        code: `
/**
 * An unfinished shape.
 * @beta
 */
export interface Draft {
  name: string;
}

/**
 * Produce one.
 * @public
 */
export function make(): Draft {
  return { name: '' };
}
`,
        errors: [
          {
            messageId: 'incompatibleReleaseTags',
            data: {
              exportedName: 'make',
              exportedTag: '@public',
              referencedName: 'Draft',
              referencedTag: '@beta',
            },
          },
        ],
      },
      // Public API using an exported internal type declared after it
      {
        code: `
/**
 * A public interface.
 * @public
 */
export interface Holder {
  value: Hidden;
}

/**
 * An internal type.
 * @internal
 */
export type Hidden = string;
`,
        errors: [
          {
            messageId: 'incompatibleReleaseTags',
            data: {
              exportedName: 'Holder',
              exportedTag: '@public',
              referencedName: 'Hidden',
              referencedTag: '@internal',
            },
          },
        ],
      },
      // Public API typed from an exported alpha variable
      {
        code: `
/**
 * Defaults.
 * @alpha
 */
export const defaults = { name: '' };

/**
 * The options shape.
 * @public
 */
export type Options = typeof defaults;
`,
        errors: [
          {
            messageId: 'incompatibleReleaseTags',
            data: {
              exportedName: 'Options',
              exportedTag: '@public',
              referencedName: 'defaults',
              referencedTag: '@alpha',
            },
          },
        ],
      },
      // Public interface extending a beta interface, and a public class
      // extending and implementing beta declarations
      {
        code: `
/**
 * A beta base.
 * @beta
 */
export interface Base {
  name: string;
}

/**
 * A beta class.
 * @beta
 */
export class BaseClass {}

/**
 * A public interface.
 * @public
 */
export interface Derived extends Base {}

/**
 * A public class.
 * @public
 */
export class Widget extends BaseClass implements Base {
  name = '';
}
`,
        errors: [
          {
            messageId: 'incompatibleReleaseTags',
            data: {
              exportedName: 'Derived',
              exportedTag: '@public',
              referencedName: 'Base',
              referencedTag: '@beta',
            },
          },
          {
            messageId: 'incompatibleReleaseTags',
            data: {
              exportedName: 'Widget',
              exportedTag: '@public',
              referencedName: 'BaseClass',
              referencedTag: '@beta',
            },
          },
          {
            messageId: 'incompatibleReleaseTags',
            data: {
              exportedName: 'Widget',
              exportedTag: '@public',
              referencedName: 'Base',
              referencedTag: '@beta',
            },
          },
        ],
      },
    ],
  })

  // Test with severity option
  ruleTester.run(
    'incompatible-release-tags with severity=none',
    incompatibleReleaseTags,
    {
      valid: [
        // Should not report when severity is 'none'
        {
          code: `
/**
 * An internal interface.
 * @internal
 */
interface MyInterface {
  name: string;
}

/**
 * A public function.
 * @public
 */
export function myFunction(param: MyInterface): void {}
`,
          options: [{ severity: 'none' }],
        },
      ],
      invalid: [],
    },
  )
})

const fixtureDir = path.join(__dirname, '../fixtures/incompatible-release-tags')

const typedRuleTester = new RuleTester({
  languageOptions: {
    parser: tseslintParser,
    parserOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      project: './tsconfig.json',
      tsconfigRootDir: fixtureDir,
    },
  },
})

describe('incompatible-release-tags with type information', () => {
  typedRuleTester.run('incompatible-release-tags', incompatibleReleaseTags, {
    valid: [
      // Public API using an imported public type
      {
        filename: 'index.ts',
        code: `
import type { Final } from './shapes'

/**
 * Produce one.
 * @public
 */
export function make(): Final {
  return { name: '' };
}
`,
      },
      // Imported types used only inside function and method bodies are
      // implementation details
      {
        filename: 'index.ts',
        code: `
import { helper, type Draft } from './shapes'

/**
 * Produce one.
 * @public
 */
export function make(): string {
  const draft: Draft = { name: '' };
  const copy: typeof helper = helper;
  return draft.name + copy.name;
}

/**
 * A public class.
 * @public
 */
export class Maker {
  make = (): string => {
    const draft: Draft = { name: '' };
    return draft.name;
  };
  build(): string {
    const draft: Draft = { name: '' };
    return draft.name;
  }
}
`,
      },
      // A namespace import is a module, not a tagged declaration, and
      // another package's declarations carry that package's tags
      {
        filename: 'index.ts',
        code: `
import * as S from './shapes'
import type { VendorShape } from './vendor/index'

/**
 * All shapes.
 * @public
 */
export type All = typeof S;

/**
 * A vendor shape.
 * @public
 */
export type Wrapped = { shape: VendorShape };
`,
      },
      // The checker resolves a type parameter that shadows a tagged name
      {
        filename: 'index.ts',
        code: `
/**
 * An internal alias.
 * @internal
 */
type T = string;

/**
 * Identity.
 * @public
 */
export function id<T>(x: T): T {
  return x;
}
`,
      },
      // Untagged library types are not part of this package's API
      {
        filename: 'index.ts',
        code: `
/**
 * Wait.
 * @public
 */
export function wait(): Promise<void> {
  return Promise.resolve();
}
`,
      },
    ],
    invalid: [
      // Public API using an imported beta type
      {
        filename: 'index.ts',
        code: `
import type { Draft } from './shapes'

/**
 * Produce one.
 * @public
 */
export function make(): Draft {
  return { name: '' };
}
`,
        errors: [
          {
            messageId: 'incompatibleReleaseTags',
            data: {
              exportedName: 'make',
              exportedTag: '@public',
              referencedName: 'Draft',
              referencedTag: '@beta',
            },
          },
        ],
      },
      // Public API typed from an imported internal variable, through a
      // renamed import
      {
        filename: 'index.ts',
        code: `
import { helper as base } from './shapes'

/**
 * The options shape.
 * @public
 */
export type Options = typeof base;
`,
        errors: [
          {
            messageId: 'incompatibleReleaseTags',
            data: {
              exportedName: 'Options',
              exportedTag: '@public',
              referencedName: 'base',
              referencedTag: '@internal',
            },
          },
        ],
      },
    ],
  })
})

describe('incompatible-release-tags without the TypeScript parser', () => {
  new RuleTester().run('incompatible-release-tags', incompatibleReleaseTags, {
    valid: [
      {
        code: `
/**
 * A value.
 * @public
 */
export const a = 1
`,
      },
    ],
    invalid: [],
  })
})
