import type { ChangeDescriptor } from '../types.js'

const outputAssignmentBreaks = new WeakSet<ChangeDescriptor>()

/**
 * Records that a change descriptor breaks output assignment compatibility, and
 * returns the descriptor.
 * @internal
 */
export function markOutputAssignmentBreak(
  descriptor: ChangeDescriptor,
): ChangeDescriptor {
  outputAssignmentBreaks.add(descriptor)
  return descriptor
}

/**
 * Returns whether a change descriptor was recorded as breaking output
 * assignment compatibility.
 * @internal
 */
export function breaksOutputAssignment(descriptor: ChangeDescriptor): boolean {
  return outputAssignmentBreaks.has(descriptor)
}
