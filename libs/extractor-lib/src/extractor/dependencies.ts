import { createRequire } from 'node:module'
import type * as ts from 'typescript'

/**
 * A `require` function that resolves modules from this library's location.
 * @internal
 */
export const requireFromLibrary = createRequire(__filename)

/**
 * Loads the TypeScript compiler that the installed API Extractor uses.
 * @internal
 */
export function getExtractorCompiler(): typeof ts {
  const requireFromExtractor = createRequire(
    requireFromLibrary.resolve('@microsoft/api-extractor'),
  )
  return requireFromExtractor('typescript') as typeof ts
}
