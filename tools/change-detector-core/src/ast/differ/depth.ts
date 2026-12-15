import type { ApiChange } from '../types.js'

const omittedChanges = Symbol('changes below the nesting limit')
type DepthLimitedChange = ApiChange & { [omittedChanges]?: ApiChange[] }

/**
 * Returns the nested changes that the nesting depth limit removed from a
 * change.
 * @internal
 */
export function changesBelowLimit(change: object): ApiChange[] {
  return (change as DepthLimitedChange)[omittedChanges] ?? []
}

/**
 * Records the nested changes that the nesting depth limit removed from a
 * change, or clears the record when there are none.
 * @internal
 */
export function setChangesBelowLimit(
  change: DepthLimitedChange,
  children: ApiChange[],
): void {
  if (children.length > 0) change[omittedChanges] = children
  else delete change[omittedChanges]
}

/**
 * Moves nested changes deeper than `maxDepth` out of `nestedChanges`, keeping
 * them available through `changesBelowLimit`.
 * @internal
 */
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
