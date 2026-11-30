/**
 * Nested change detection.
 */

import type {
  AnalyzableNode,
  ApiChange,
  ChangeTag,
  DiffOptions,
  DiffContext,
} from '../types.js'
import { classMemberKey, indexClassMembers, matchNodes } from './matching.js'
import {
  nodeKindToTarget,
  createSimpleDescriptor,
  describeChanges,
  describeUnchanged,
} from './change-classification.js'
import { withChangeDetails } from './change-details.js'
import { memberLookupName } from '../parser/declaration-extraction.js'
import { memberDisplayPath } from '../parser/source-location.js'

/**
 * Detects changes in nested members (properties, methods, etc.).
 *
 * @param oldNode - The old parent node
 * @param newNode - The new parent node
 * @param options - Diff options
 * @param depth - Current nesting depth
 * @param ancestors - Path of ancestor nodes
 * @param context - Optional diff context with TypeChecker
 */
export function detectNestedChanges(
  oldNode: AnalyzableNode,
  newNode: AnalyzableNode,
  options: Required<DiffOptions>,
  depth: number,
  ancestors: string[],
  context?: DiffContext,
): ApiChange[] {
  const changes: ApiChange[] = []
  const newAncestors = [...ancestors, oldNode.path]
  const classMembers = oldNode.kind === 'class' && newNode.kind === 'class'

  // Match children
  const { matched, removed, added } = matchNodes(
    oldNode.children,
    newNode.children,
    classMembers,
  )

  // Process removed members
  for (const child of removed) {
    const target = nodeKindToTarget(child.kind)
    const hasInstanceCounterpart =
      classMembers &&
      child.modifiers.has('static') &&
      oldNode.children.get(memberLookupName(child))?.modifiers.has('static') ===
        false
    const label = hasInstanceCounterpart
      ? 'Static member'
      : memberDisplayPath(child) !== child.path
        ? 'Instance member'
        : 'Member'
    changes.push({
      descriptor: createSimpleDescriptor(target, 'removed'),
      path: child.path,
      nodeKind: child.kind,
      oldLocation: child.location,
      oldNode: child,
      nestedChanges: [],
      context: {
        isNested: true,
        depth: depth + 1,
        ancestors: newAncestors,
      },
      explanation: `${label} '${child.name}' removed from ${oldNode.kind} '${oldNode.name}'`,
    })
  }

  // Process added members
  for (const child of added) {
    const target = nodeKindToTarget(child.kind)
    const tags: ChangeTag[] = []
    if (child.modifiers.has('optional')) {
      tags.push('now-optional')
    } else if (newNode.kind === 'interface') {
      tags.push('now-required')
    }
    changes.push({
      descriptor: createSimpleDescriptor(target, 'added', tags),
      path: child.path,
      nodeKind: child.kind,
      newLocation: child.location,
      newNode: child,
      nestedChanges: [],
      context: {
        isNested: true,
        depth: depth + 1,
        ancestors: newAncestors,
      },
      explanation: `Member '${child.name}' added to ${newNode.kind} '${newNode.name}'`,
    })
  }

  if (classMembers && (added.length || removed.length)) {
    const oldSides = indexClassMembers(oldNode.children)
    const newSides = indexClassMembers(newNode.children)
    const additions = new Set(added)
    const oppositeSide = (member: AnalyzableNode) =>
      classMemberKey(memberLookupName(member), !member.modifiers.has('static'))
    const describeSideChange = (
      before: AnalyzableNode,
      after: AnalyzableNode,
      explanation: string,
    ) => {
      // Top-level class members previously shared a single lookup by name.
      const sameNameDetails = oldNode.parent
        ? []
        : [...describeChanges(before, after, context)]
      changes.push(
        withChangeDetails(
          {
            descriptor: {
              target: nodeKindToTarget(before.kind),
              action: 'modified',
              aspect: 'staticness',
              impact: 'unrelated',
              tags: new Set(),
            },
            path: before.path,
            nodeKind: before.kind,
            oldNode: before,
            newNode: after,
            oldLocation: before.location,
            newLocation: after.location,
            nestedChanges: [],
            context: {
              isNested: true,
              depth: depth + 1,
              ancestors: newAncestors,
            },
            explanation,
          },
          sameNameDetails,
        ),
      )
    }

    // A same-name member on the other class side affects compatibility with subclasses.
    for (const after of added) {
      const before = oldSides.get(oppositeSide(after))
      if (before) {
        const side = after.modifiers.has('static') ? 'static' : 'instance'
        describeSideChange(
          before,
          after,
          `Added ${side} member '${after.path}' with the same name as '${before.path}'`,
        )
      }
    }
    for (const before of removed) {
      const after = newSides.get(oppositeSide(before))
      if (after && !additions.has(after)) {
        const side = before.modifiers.has('static') ? 'static' : 'instance'
        describeSideChange(
          before,
          after,
          `Removed ${side} member '${before.path}' with the same name as '${after.path}'`,
        )
      }
    }
  }

  // Process modified members
  for (const { old: oldChild, new: newChild } of matched) {
    const [primary, ...otherDetails] = describeChanges(
      oldChild,
      newChild,
      context,
    )
    const { descriptor, explanation } =
      primary ?? describeUnchanged(oldChild.kind)
    const nestedChanges =
      options.includeNestedChanges &&
      (oldChild.children.size > 0 || newChild.children.size > 0)
        ? detectNestedChanges(
            oldChild,
            newChild,
            options,
            depth + 1,
            newAncestors,
            context,
          )
        : []

    if (!primary && nestedChanges.length === 0) continue
    if (nestedChanges.length > 0) {
      descriptor.tags.add('has-nested-changes')
    }

    changes.push(
      withChangeDetails(
        {
          descriptor,
          path: oldChild.path,
          nodeKind: oldChild.kind,
          oldLocation: oldChild.location,
          newLocation: newChild.location,
          oldNode: oldChild,
          newNode: newChild,
          nestedChanges,
          context: {
            isNested: true,
            depth: depth + 1,
            ancestors: newAncestors,
            oldType: oldChild.typeInfo.signature,
            newType: newChild.typeInfo.signature,
          },
          explanation,
        },
        otherDetails,
      ),
    )
  }

  return changes
}
