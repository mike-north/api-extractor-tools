import type { ApiChange } from '../types.js'

const omittedChanges = Symbol('changes below the nesting limit')
type DepthLimitedChange = ApiChange & { [omittedChanges]?: ApiChange[] }

export function changesBelowLimit(change: DepthLimitedChange): ApiChange[] {
  return change[omittedChanges] ?? []
}

export function limitNestingDepth(
  changes: DepthLimitedChange[],
  maxDepth: number,
): void {
  for (const change of changes) {
    if (!change.nestedChanges.length) continue
    if (change.context.depth >= maxDepth) {
      change[omittedChanges] = change.nestedChanges
      change.nestedChanges = []
      change.explanation += '. Includes changes below the nesting limit'
    } else {
      limitNestingDepth(change.nestedChanges, maxDepth)
    }
  }
}
