/**
 * Nested change detection.
 */

import { AST_NODE_TYPES } from '@typescript-eslint/typescript-estree'
import * as ts from 'typescript'
import type {
  AnalyzableNode,
  ApiChange,
  ChangeTag,
  DiffOptions,
  DiffContext,
} from '../types.js'
import { classMemberKey, indexClassMembers, matchNodes } from './matching.js'
import { declarationSymbol } from '../parser/bindings.js'
import {
  nodeKindToTarget,
  createSimpleDescriptor,
  describeChanges,
  describeUnchanged,
} from './change-classification.js'
import { withChangeDetails } from './change-details.js'
import { memberLookupName } from '../parser/declaration-extraction.js'
import { memberDisplayPath } from '../parser/source-location.js'

const instancePropertiesByName = new WeakMap<
  ts.Type,
  ReadonlyMap<string, ts.Symbol>
>()
const declaredPropertiesByOffset = new WeakMap<
  ts.Type,
  ReadonlyMap<number, ts.Symbol>
>()
const resolvedHeritage = new WeakMap<ts.Symbol, boolean>()

/**
 * Detects changes in nested members (properties, methods, etc.).
 *
 * @param oldNode - The old parent node
 * @param newNode - The new parent node
 * @param options - Diff options
 * @param depth - Current nesting depth
 * @param ancestors - Path of ancestor nodes
 * @param context - Optional diff context with TypeChecker
 * @internal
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
    if (
      classRequirement &&
      instanceRequirementIsNew(oldNode, newNode, child, context, work)
    ) {
      tags.push('now-required')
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

function instanceRequirementIsNew(
  oldNode: AnalyzableNode,
  newNode: AnalyzableNode,
  newChild: AnalyzableNode,
  context?: DiffContext,
  work?: { inheritedNameLookups: number },
): boolean {
  if (
    oldNode.kind !== 'class' ||
    !oldNode.astNode ||
    !newNode.astNode ||
    !context
  ) {
    return false
  }
  const oldClass = declarationSymbol(oldNode.astNode)
  const { oldChecker, newChecker } = context
  if (!oldClass || !hasResolvedHeritage(oldClass, oldChecker)) return false

  const newClass = declarationSymbol(newNode.astNode)
  if (!newClass) return true

  const newType = newChecker.getDeclaredTypeOfSymbol(newClass)
  let propertiesByOffset = declaredPropertiesByOffset.get(newType)
  if (!propertiesByOffset) {
    const declared = new Map<number, ts.Symbol>()
    for (const property of newType.getProperties()) {
      for (const declaration of property.getDeclarations() ?? []) {
        if (declaration.parent === newClass.valueDeclaration) {
          declared.set(declaration.getStart(), property)
        }
      }
    }
    declaredPropertiesByOffset.set(newType, declared)
    propertiesByOffset = declared
  }
  const newMember = propertiesByOffset.get(newChild.location.start.offset)
  if (!newMember) return true
  const oldType = oldChecker.getDeclaredTypeOfSymbol(oldClass)
  let oldProperties = instancePropertiesByName.get(oldType)
  if (!oldProperties) {
    oldProperties = new Map(
      oldType
        .getProperties()
        .map((property) => [
          canonicalPropertyName(property, oldChecker),
          property,
        ]),
    )
    instancePropertiesByName.set(oldType, oldProperties)
  }
  if (work) work.inheritedNameLookups += 1
  const previous = oldProperties.get(
    canonicalPropertyName(newMember, newChecker),
  )
  if (!previous) return true
  if ((previous.flags & ts.SymbolFlags.Optional) === 0) return false
  if ((newMember.flags & ts.SymbolFlags.Optional) === 0) return true

  // An optional abstract member still requires implementation by a subclass.
  return !previous
    .getDeclarations()
    ?.some(
      (declaration) =>
        (ts.getCombinedModifierFlags(declaration) &
          ts.ModifierFlags.Abstract) !==
        0,
    )
}

function hasResolvedHeritage(
  symbol: ts.Symbol,
  checker: ts.TypeChecker,
): boolean {
  const cached = resolvedHeritage.get(symbol)
  if (cached !== undefined) return cached

  // Mark the symbol before visiting its bases to stop circular heritage.
  resolvedHeritage.set(symbol, false)
  const declarations = symbol.getDeclarations()
  if (!declarations?.length) return false
  let baseCount = 0
  for (const declaration of declarations) {
    if (!ts.isClassLike(declaration) && !ts.isInterfaceDeclaration(declaration))
      continue
    // The checker can omit unresolved bases from getBaseTypes(). Read each
    // extends clause, including those from interfaces merged with a class.
    for (const clause of declaration.heritageClauses ?? []) {
      if (clause.token !== ts.SyntaxKind.ExtendsKeyword) continue
      baseCount += clause.types.length
      if (
        !clause.types.every((base) =>
          isResolvedBase(checker.getTypeAtLocation(base), checker),
        )
      )
        return false
    }
  }
  // With a merged interface, a missing class base can make the checker
  // report the first interface base as the type of the class's extends node.
  if (
    baseCount > 0 &&
    checker.getDeclaredTypeOfSymbol(symbol).getBaseTypes()?.length !== baseCount
  )
    return false

  resolvedHeritage.set(symbol, true)
  return true
}

function isResolvedBase(type: ts.Type, checker: ts.TypeChecker): boolean {
  if (type.isIntersection()) {
    return type.types.every((part) => isResolvedBase(part, checker))
  }
  const symbol = type.getSymbol()
  return (
    (type.flags & ts.TypeFlags.Object) !== 0 &&
    symbol !== undefined &&
    hasResolvedHeritage(symbol, checker)
  )
}

function canonicalPropertyName(
  property: ts.Symbol,
  checker: ts.TypeChecker,
): string {
  const escaped = String(property.escapedName)
  if (escaped.startsWith('__@')) {
    // The suffix on a unique symbol's escaped name is local to its program.
    for (const declaration of property.getDeclarations() ?? []) {
      const name = ts.getNameOfDeclaration(declaration)
      if (name && ts.isComputedPropertyName(name)) {
        const key = checker.getTypeAtLocation(name.expression)
        if (key.flags & ts.TypeFlags.UniqueESSymbol) {
          return `__@${checker.getFullyQualifiedName(key.symbol)}`
        }
      }
    }
  }
  return escaped
}
