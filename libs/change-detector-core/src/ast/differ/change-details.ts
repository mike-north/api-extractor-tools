import type { ApiChange, ChangeDescriptor } from '../types.js'

/**
 * A secondary aspect of a declaration change: the descriptor that classifies it
 * and a readable explanation.
 * @internal
 */
export interface ChangeDetail {
  descriptor: ChangeDescriptor
  explanation: string
}

const additionalDetails = Symbol('additional aspects of a declaration change')
type DeclarationChange = ApiChange & { [additionalDetails]?: ChangeDetail[] }

/**
 * Attaches secondary change details to a declaration change, or clears them
 * when there are none.
 * @internal
 */
export function withChangeDetails(
  change: DeclarationChange,
  details: ChangeDetail[],
): ApiChange {
  if (details.length > 0) change[additionalDetails] = details
  else delete change[additionalDetails]
  return change
}

/**
 * Returns the secondary change details recorded on a declaration change.
 * @internal
 */
export function otherChangeDetails(change: DeclarationChange): ChangeDetail[] {
  return change[additionalDetails] ?? []
}
