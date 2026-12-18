/** Normalize fixture paths for comparisons with TypeScript compiler host paths. */

/** Match the forward-slash paths TypeScript supplies to compiler hosts. */
export function normalizeFixturePath(fileName: string): string {
  return fileName.replace(/\\/g, '/')
}
