import { expect, it } from 'vitest'
import { diffModules } from '../../../src/ast/differ'
import { enumPartitionChanges } from '../../../src/ast/differ/core'
import { parseModule } from './helpers'

it('compares large enum alias groups with linearly bounded work', () => {
  const aliases = Array.from(
    { length: 100_000 },
    (_, index) => `E as alias${index.toString().padStart(5, '0')}`,
  ).join(', ')
  const declaration = `declare enum E { X } export { ${aliases} };`
  const oldAnalysis = parseModule(declaration)
  const newAnalysis = parseModule(
    `${declaration} export declare const added: 0`,
  )

  const changes = diffModules(oldAnalysis, newAnalysis)
  const work = { aliasEntries: 0, groupMembers: 0 }
  enumPartitionChanges(oldAnalysis, newAnalysis, work)

  expect(changes).toHaveLength(1)
  expect(changes[0]?.path).toBe('added')
  expect(work.aliasEntries).toBe(100_000)
  expect(work.groupMembers).toBeLessThanOrEqual(work.aliasEntries * 2)
}, 120_000)
