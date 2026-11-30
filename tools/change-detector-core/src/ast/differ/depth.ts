import type { ApiChange } from '../types.js'

const omittedChanges = Symbol('changes below the nesting limit')
type DepthLimitedChange = ApiChange & { [omittedChanges]?: ApiChange[] }

export function changesBelowLimit(change: object): ApiChange[] {
  return (change as DepthLimitedChange)[omittedChanges] ?? []
}

export function setChangesBelowLimit(
  change: DepthLimitedChange,
  children: ApiChange[],
): void {
  if (children.length > 0) change[omittedChanges] = children
  else delete change[omittedChanges]
}

export function limitNestingDepth(
  changes: DepthLimitedChange[],
  maxDepth: number,
): void {
  for (const change of changes) {
    if (!change.nestedChanges.length) continue
    if (change.context.depth >= maxDepth) {
      setChangesBelowLimit(change, change.nestedChanges)
      change.nestedChanges = []
    } else {
      limitNestingDepth(change.nestedChanges, maxDepth)
    }
  }
}
