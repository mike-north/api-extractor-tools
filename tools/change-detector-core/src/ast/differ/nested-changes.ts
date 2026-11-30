/**
 * Nested change detection.
 */

import { SymbolFlags, TypeFormatFlags } from 'typescript'
import type {
  AnalyzableNode,
  ApiChange,
  ChangeTag,
  DiffOptions,
  DiffContext,
} from '../types.js'
import { declarationSymbol } from '../parser/bindings.js'
import { matchNodes } from './matching.js'
import {
  nodeKindToTarget,
  createSimpleDescriptor,
  describeChanges,
  describeUnchanged,
} from './change-classification.js'
import { withChangeDetails } from './change-details.js'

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

  // Match children
  const { matched, removed, added } = matchNodes(
    oldNode.children,
    newNode.children,
  )

  // Process removed members
  for (const child of removed) {
    const target = nodeKindToTarget(child.kind)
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
      explanation: `Member '${child.name}' removed from ${oldNode.kind} '${oldNode.name}'`,
    })
  }

  // Process added members
  for (const child of added) {
    const target = nodeKindToTarget(child.kind)
    const tags: ChangeTag[] = []
    const publiclyReachable =
      context?.newPublicPaths === undefined ||
      context.newPublicPaths.has(newNode.path)
    const alreadyRequired = inheritedRequirementIsUnchanged(
      oldNode,
      newNode,
      child,
      context,
    )
    if (
      newNode.kind === 'class' &&
      publiclyReachable &&
      child.modifiers.has('abstract') &&
      !alreadyRequired
    ) {
      tags.push('now-required')
    } else if (child.modifiers.has('optional')) {
      tags.push('now-optional')
    } else if (
      newNode.kind === 'interface' ||
      (newNode.kind === 'class' &&
        publiclyReachable &&
        !alreadyRequired &&
        child.kind === 'property' &&
        !child.modifiers.has('static') &&
        !child.modifiers.has('private') &&
        !child.modifiers.has('protected'))
    ) {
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

function inheritedRequirementIsUnchanged(
  oldNode: AnalyzableNode,
  newNode: AnalyzableNode,
  newChild: AnalyzableNode,
  context?: DiffContext,
): boolean {
  if (
    oldNode.kind !== 'class' ||
    !newNode.modifiers.has('default-export') ||
    !oldNode.astNode ||
    !newChild.astNode ||
    !context
  ) {
    return false
  }
  const oldClass = declarationSymbol(oldNode.astNode)
  const newMember = declarationSymbol(newChild.astNode)
  if (!oldClass || !newMember) return false

  const inherited = context.oldChecker
    .getDeclaredTypeOfSymbol(oldClass)
    .getProperty(newChild.name)
  if (!inherited || (inherited.flags & SymbolFlags.Optional) !== 0) return false
  const oldDeclaration =
    inherited.valueDeclaration ?? inherited.getDeclarations()?.[0]
  const newDeclaration =
    newMember.valueDeclaration ?? newMember.getDeclarations()?.[0]
  if (!oldDeclaration || !newDeclaration) return false
  const flags = TypeFormatFlags.NoTruncation
  const oldType = context.oldChecker.typeToString(
    context.oldChecker.getTypeOfSymbolAtLocation(inherited, oldDeclaration),
    oldDeclaration,
    flags,
  )
  const newType = context.newChecker.typeToString(
    context.newChecker.getTypeOfSymbolAtLocation(newMember, newDeclaration),
    newDeclaration,
    flags,
  )
  return oldType === newType
}
