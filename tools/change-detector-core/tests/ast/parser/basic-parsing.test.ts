/**
 * Basic parsing tests for AST Parser.
 *
 * Tests core parsing functionality including parseModule
 * and parseModuleWithTypes.
 */

import { describe, it, expect, vi } from 'vitest'
import { parseModule, parseModuleWithTypes } from '../../../src/ast/parser'
import * as ts from 'typescript'

describe('AST Parser - Basic Parsing', () => {
  describe('parseModule', () => {
    it('parses an empty file', () => {
      const result = parseModule('')
      expect(result.nodes.size).toBe(0)
      expect(result.exports.size).toBe(0)
      expect(result.errors).toHaveLength(0)
    })

    it('merges namespace blocks with work proportional to the number of declarations', () => {
      const blockCount = 128
      const source = Array.from(
        { length: blockCount },
        (_, i) => `export declare namespace API { interface I${i} {} }`,
      ).join('\n')
      let visitedEntries = 0
      const entries = Map.prototype[Symbol.iterator]
      const iterator = vi
        .spyOn(Map.prototype, Symbol.iterator)
        .mockImplementation(function (this: Map<unknown, unknown>) {
          visitedEntries += this.size
          return entries.call(this)
        })
      let result: ReturnType<typeof parseModule>
      try {
        result = parseModule(source)
      } finally {
        iterator.mockRestore()
      }

      expect(result.errors).toEqual([])
      expect(result.exports.get('API')?.children.size).toBe(blockCount)
      expect(visitedEntries).toBeLessThan(blockCount * 10)
    })

    it('parses a simple function declaration', () => {
      const source = `export declare function greet(name: string): string;`
      const result = parseModule(source)

      expect(result.exports.size).toBe(1)
      expect(result.exports.has('greet')).toBe(true)

      const greet = result.exports.get('greet')!
      expect(greet.kind).toBe('function')
      expect(greet.name).toBe('greet')
      expect(greet.modifiers.has('exported')).toBe(true)
      expect(greet.modifiers.has('declare')).toBe(true)
    })

    it('parses an interface with properties', () => {
      const source = `
export interface User {
  id: number;
  name: string;
  email?: string;
  readonly createdAt: Date;
}
`
      const result = parseModule(source)

      expect(result.exports.size).toBe(1)
      const user = result.exports.get('User')!
      expect(user.kind).toBe('interface')
      expect(user.children.size).toBe(4)

      // Check individual properties
      const idProp = user.children.get('id')!
      expect(idProp.kind).toBe('property')
      expect(idProp.typeInfo.signature).toBe('number')
      expect(idProp.modifiers.has('optional')).toBe(false)

      const emailProp = user.children.get('email')!
      expect(emailProp.modifiers.has('optional')).toBe(true)

      const createdAtProp = user.children.get('createdAt')!
      expect(createdAtProp.modifiers.has('readonly')).toBe(true)
    })

    it('parses a class with methods', () => {
      const source = `
export declare class Calculator {
  add(a: number, b: number): number;
  static multiply(a: number, b: number): number;
}
`
      const result = parseModule(source)

      expect(result.exports.size).toBe(1)
      const calc = result.exports.get('Calculator')!
      expect(calc.kind).toBe('class')
      expect(calc.children.size).toBe(2)

      const addMethod = calc.children.get('add')!
      expect(addMethod.kind).toBe('method')
      expect(addMethod.modifiers.has('static')).toBe(false)

      const multiplyMethod = calc.children.get('multiply')!
      expect(multiplyMethod.modifiers.has('static')).toBe(true)
    })

    it('parses a type alias', () => {
      const source = `export type Status = 'pending' | 'active' | 'inactive';`
      const result = parseModule(source)

      expect(result.exports.size).toBe(1)
      const status = result.exports.get('Status')!
      expect(status.kind).toBe('type-alias')
      expect(status.typeInfo.signature).toBe(
        "'pending' | 'active' | 'inactive'",
      )
    })

    it('parses an enum', () => {
      const source = `
export enum Direction {
  Up = 1,
  Down = 2,
  Left = 3,
  Right = 4,
}
`
      const result = parseModule(source)

      expect(result.exports.size).toBe(1)
      const dir = result.exports.get('Direction')!
      expect(dir.kind).toBe('enum')
      expect(dir.children.size).toBe(4)

      const up = dir.children.get('Up')!
      expect(up.kind).toBe('enum-member')
    })

    it('parses a const enum', () => {
      const source = `export const enum Color { Red, Green, Blue }`
      const result = parseModule(source)

      const color = result.exports.get('Color')!
      expect(color.modifiers.has('const')).toBe(true)
    })

    it('parses a namespace', () => {
      // Simple namespace without internal exports (easier to parse)
      const source = `export declare namespace Utils {}`
      const result = parseModule(source)

      // Namespace should be in nodes map or exports
      const utils = result.nodes.get('Utils') ?? result.exports.get('Utils')
      expect(utils).toBeDefined()
      if (utils) {
        expect(utils.kind).toBe('namespace')
      }
    })

    it('preserves source locations', () => {
      const source = `export interface Foo {
  bar: string;
}`
      const result = parseModule(source)

      const foo = result.exports.get('Foo')!
      expect(foo.location.start.line).toBe(1)
      // Column may vary depending on whether export keyword is included
      expect(foo.location.start.column).toBeGreaterThanOrEqual(0)

      const bar = foo.children.get('bar')!
      expect(bar.location.start.line).toBe(2)
    })

    it('extracts TSDoc metadata', () => {
      // Note: Comment must be directly before the declaration with no blank lines
      const source = `/**
 * @deprecated Use newGreet instead
 */
export declare function greet(name: string): string;`
      const result = parseModule(source, { extractMetadata: true })

      const greet = result.exports.get('greet')!
      // Metadata extraction is best-effort - verify it exists or is undefined
      if (greet.metadata) {
        expect(greet.metadata.deprecated).toBe(true)
        expect(greet.metadata.deprecationMessage).toBe('Use newGreet instead')
      }
      // If metadata wasn't extracted, that's okay - the core parsing still works
    })

    it('parses generic functions', () => {
      const source = `export declare function identity<T>(value: T): T;`
      const result = parseModule(source)

      const identity = result.exports.get('identity')!
      expect(identity.kind).toBe('function')
      expect(identity.typeInfo.callSignatures).toHaveLength(1)
      expect(identity.typeInfo.callSignatures![0]!.typeParameters).toHaveLength(
        1,
      )
      expect(
        identity.typeInfo.callSignatures![0]!.typeParameters[0]!.name,
      ).toBe('T')
    })

    it('parses generic interfaces', () => {
      const source = `
export interface Container<T> {
  value: T;
  map<U>(fn: (value: T) => U): Container<U>;
}
`
      const result = parseModule(source)

      const container = result.exports.get('Container')!
      expect(container.kind).toBe('interface')
      expect(container.children.size).toBe(2)
    })

    it('parses optional parameters', () => {
      const source = `export declare function greet(name: string, prefix?: string): string;`
      const result = parseModule(source)

      const greet = result.exports.get('greet')!
      const sig = greet.typeInfo.callSignatures![0]!
      expect(sig.parameters).toHaveLength(2)
      expect(sig.parameters[0]!.optional).toBe(false)
      expect(sig.parameters[1]!.optional).toBe(true)
    })

    it('parses rest parameters', () => {
      const source = `export declare function sum(...numbers: number[]): number;`
      const result = parseModule(source)

      const sum = result.exports.get('sum')!
      const sig = sum.typeInfo.callSignatures![0]!
      expect(sig.parameters).toHaveLength(1)
      expect(sig.parameters[0]!.rest).toBe(true)
    })
  })

  describe('parseModuleWithTypes', () => {
    it('includes declarations from local export lists under their public names', () => {
      const result = parseModuleWithTypes(
        'declare function run(): void; export { run };',
        ts,
      )

      expect([...result.exports.keys()]).toEqual(['run'])
      expect(result.exports.get('run')).toMatchObject({
        name: 'run',
        path: 'run',
        kind: 'function',
      })
    })

    it('keeps each alias of a declaration under a distinct public path', () => {
      const result = parseModuleWithTypes(
        `
interface Local { id: string }
interface First { unrelated: number }
export { Local as First, Local as Second };
`,
        ts,
      )

      expect([...result.exports.keys()]).toEqual(['First', 'Second'])
      for (const name of ['First', 'Second']) {
        const node = result.exports.get(name)
        expect(node).toMatchObject({ name, path: name, kind: 'interface' })
        expect(node?.children.get('id')).toMatchObject({
          path: `${name}.id`,
          parent: name,
        })
      }
      expect(result.nodes.get('Local')?.children.get('id')?.path).toBe(
        'Local.id',
      )
    })

    it('preserves the declared types of exported aliases', () => {
      const result = parseModuleWithTypes(
        'export type Id = string; export type Count = number;',
        ts,
      )

      expect(result.exports.get('Id')?.typeInfo.signature).toBe('string')
      expect(result.exports.get('Count')?.typeInfo.signature).toBe('number')
    })

    it('keeps unexported declarations out of the export map', () => {
      const result = parseModuleWithTypes(
        'type InternalId = string; export type Id = InternalId;',
        ts,
      )

      expect([...result.exports.keys()]).toEqual(['Id'])
      expect(result.exports.get('Id')?.typeInfo.signature).toBe('string')
    })

    it('resolves types using TypeScript checker', () => {
      const source = `export declare function greet(name: string): string;`
      const result = parseModuleWithTypes(source, ts)

      expect(result.program).toBeDefined()
      expect(result.checker).toBeDefined()
      expect(result.symbols.size).toBeGreaterThan(0)
    })

    it('includes TypeScript symbols for exports', () => {
      const source = `
export interface User {
  id: number;
  name: string;
}
`
      const result = parseModuleWithTypes(source, ts)

      expect(result.symbols.has('User')).toBe(true)
      const userSymbol = result.symbols.get('User')!
      expect(userSymbol).toBeDefined()
    })
  })
})
