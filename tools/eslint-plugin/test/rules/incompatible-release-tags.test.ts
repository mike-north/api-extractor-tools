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
    ],
    invalid: [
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
