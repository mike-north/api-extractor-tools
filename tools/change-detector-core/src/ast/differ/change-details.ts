import type { ApiChange, ChangeDescriptor } from '../types.js'

export interface ChangeDetail {
  descriptor: ChangeDescriptor
  explanation: string
}

const additionalDetails = Symbol('additional aspects of a declaration change')
type DeclarationChange = ApiChange & { [additionalDetails]?: ChangeDetail[] }

export function withChangeDetails(
  change: DeclarationChange,
  details: ChangeDetail[],
): ApiChange {
  if (details.length > 0) change[additionalDetails] = details
  else delete change[additionalDetails]
  return change
}

export function otherChangeDetails(change: DeclarationChange): ChangeDetail[] {
  return change[additionalDetails] ?? []
}
