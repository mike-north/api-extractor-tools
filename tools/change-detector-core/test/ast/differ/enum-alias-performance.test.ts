import { expect, it } from 'vitest'
import { diffModules } from '../../../src/ast/differ'
import { parseModule } from './helpers'

it('compares large enum alias groups within a bounded time', () => {
  const aliases = Array.from(
    { length: 100_000 },
    (_, index) => `E as alias${index.toString().padStart(5, '0')}`,
  ).join(', ')
  const declaration = `declare enum E { X } export { ${aliases} };`
  const oldAnalysis = parseModule(declaration)
  const newAnalysis = parseModule(
    `${declaration} export declare const added: 0`,
  )

  const start = performance.now()
  const changes = diffModules(oldAnalysis, newAnalysis)
  const duration = performance.now() - start

  expect(changes).toHaveLength(1)
  expect(duration).toBeLessThan(4_000)
}, 120_000)
