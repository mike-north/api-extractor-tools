/**
 * Nested change detection.
 */

import { AST_NODE_TYPES } from '@typescript-eslint/typescript-estree'
import type * as ts from 'typescript'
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

const inheritedPropertyNames = new WeakMap<ts.Type, ReadonlySet<ts.__String>>()
const declaredPropertiesByOffset = new WeakMap<
  ts.Type,
  ReadonlyMap<number, ts.Symbol>
>()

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
  work?: { inheritedNameLookups: number },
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
    const classRequirement =
      newNode.kind === 'class' &&
      publiclyReachable &&
      (child.astNode?.type === AST_NODE_TYPES.TSAbstractPropertyDefinition ||
        child.modifiers.has('abstract') ||
        (child.kind === 'property' &&
          !child.modifiers.has('optional') &&
          !child.modifiers.has('static') &&
          !child.modifiers.has('private') &&
          !child.modifiers.has('protected')))
    const alreadyRequired =
      classRequirement &&
      inheritedRequirementIsUnchanged(newNode, child, context, work)
    if (classRequirement) {
      if (!alreadyRequired) tags.push('now-required')
    } else if (child.modifiers.has('optional')) {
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
            work,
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
  newNode: AnalyzableNode,
  newChild: AnalyzableNode,
  context?: DiffContext,
  work?: { inheritedNameLookups: number },
): boolean {
  if (
    !newNode.modifiers.has('default-export') ||
    !newNode.astNode ||
    !context
  ) {
    return false
  }
  const newClass = declarationSymbol(newNode.astNode)
  if (!newClass) return false

  const checker = context.newChecker
  const classType = checker.getDeclaredTypeOfSymbol(newClass)
  let propertiesByOffset = declaredPropertiesByOffset.get(classType)
  if (!propertiesByOffset) {
    propertiesByOffset = new Map(
      classType
        .getProperties()
        .flatMap((property) =>
          (property.getDeclarations() ?? []).map(
            (declaration): [number, ts.Symbol] => [
              declaration.getStart(),
              property,
            ],
          ),
        ),
    )
    declaredPropertiesByOffset.set(classType, propertiesByOffset)
  }
  const newMember = propertiesByOffset.get(newChild.location.start.offset)
  if (!newMember) return false
  let names = inheritedPropertyNames.get(classType)
  if (!names) {
    names = new Set(
      classType
        .getBaseTypes()
        ?.flatMap((base) =>
          base.getProperties().map((property) => property.escapedName),
        ) ?? [],
    )
    inheritedPropertyNames.set(classType, names)
  }
  if (work) work.inheritedNameLookups += 1
  return names.has(newMember.escapedName)
}
