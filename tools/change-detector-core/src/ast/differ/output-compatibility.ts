import type { ChangeDescriptor } from '../types.js'

const outputAssignmentBreaks = new WeakSet<ChangeDescriptor>()

export function markOutputAssignmentBreak(
  descriptor: ChangeDescriptor,
): ChangeDescriptor {
  outputAssignmentBreaks.add(descriptor)
  return descriptor
}

export function breaksOutputAssignment(descriptor: ChangeDescriptor): boolean {
  return outputAssignmentBreaks.has(descriptor)
}
