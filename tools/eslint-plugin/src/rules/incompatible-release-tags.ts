/**
 * ESLint rule for detecting incompatible release tags.
 *
 * @remarks
 * This rule detects when an exported API with a specific release tag references
 * another symbol with a less visible release tag. For example, a @public API
 * should not reference an @internal type.
 *
 * Like API Extractor, the rule checks what reaches the declaration file: a
 * function's body, a typed variable's initializer, and private members are
 * implementation, and a member with its own release tag is checked at that
 * tag. When the file is linted with type information, references are
 * resolved through the type checker, which also reads the tags of
 * declarations imported from the same package's other source files.
 * Without it, tags are matched by name among the file's top-level
 * declarations.
 *
 * @internal
 */

import { AST_NODE_TYPES, ESLintUtils, TSESTree } from '@typescript-eslint/utils'
import * as path from 'path'
import * as ts from 'typescript'
import {
  getLeadingTSDocComment,
  parseTSDocComment,
  extractReleaseTag,
} from '../utils/tsdoc-parser'
import { findPackageJson } from '../utils/entry-point'
import type { ApiExtractorLogLevel, ReleaseTag } from '../types'

const createRule = ESLintUtils.RuleCreator(
  (name) =>
    `https://github.com/mike-north/api-extractor-tools/blob/main/tools/eslint-plugin/docs/rules/${name}.md`,
)

type MessageIds = 'incompatibleReleaseTags'

/**
 * Options for the incompatible-release-tags rule.
 * @alpha
 */
export interface IncompatibleReleaseTagsRuleOptions {
  /**
   * Severity level for incompatible release tags.
   * @defaultValue 'warning'
   */
  severity?: ApiExtractorLogLevel
}

// Release tag visibility levels (higher = more visible)
const RELEASE_TAG_LEVELS: Record<ReleaseTag, number> = {
  internal: 0,
  alpha: 1,
  beta: 2,
  public: 3,
}

type Declaration =
  | TSESTree.FunctionDeclaration
  | TSESTree.TSDeclareFunction
  | TSESTree.ClassDeclaration
  | TSESTree.TSInterfaceDeclaration
  | TSESTree.TSTypeAliasDeclaration
  | TSESTree.TSEnumDeclaration
  | TSESTree.VariableDeclaration

/**
 * Reads the release tag from the TSDoc comment closest to a node, the way
 * API Extractor does: line comments between it and the node are skipped.
 */
function getCommentReleaseTag(
  text: string,
  pos: number,
): ReleaseTag | undefined {
  const ranges = ts.getLeadingCommentRanges(text, pos) ?? []
  for (let i = ranges.length - 1; i >= 0; i--) {
    const range = ranges[i]
    if (range?.kind !== ts.SyntaxKind.MultiLineCommentTrivia) {
      continue
    }
    const comment = text.slice(range.pos, range.end)
    if (!comment.startsWith('/**') || comment.startsWith('/**/')) {
      return undefined
    }
    return extractReleaseTag(parseTSDocComment(comment).docComment)
  }
  return undefined
}

/**
 * Reads the release tag of a TypeScript declaration.
 */
function getDeclarationReleaseTag(
  declaration: ts.Declaration,
): ReleaseTag | undefined {
  // A variable's comment leads its statement, not the declarator.
  let commented: ts.Node = declaration
  if (
    ts.isVariableDeclaration(declaration) &&
    ts.isVariableDeclarationList(declaration.parent)
  ) {
    commented = declaration.parent.parent
  }
  return getCommentReleaseTag(declaration.getSourceFile().text, commented.pos)
}

/**
 * The more visible of two release tags; merged declarations take the most
 * visible tag among them.
 */
function mostVisible(
  a: ReleaseTag | undefined,
  b: ReleaseTag | undefined,
): ReleaseTag | undefined {
  if (!a || !b) {
    return a ?? b
  }
  return RELEASE_TAG_LEVELS[a] >= RELEASE_TAG_LEVELS[b] ? a : b
}

function isCompatible(exportedTag: ReleaseTag, referencedTag: ReleaseTag) {
  return RELEASE_TAG_LEVELS[referencedTag] >= RELEASE_TAG_LEVELS[exportedTag]
}

function isFunction(n: TSESTree.Node): boolean {
  return (
    n.type === AST_NODE_TYPES.FunctionDeclaration ||
    n.type === AST_NODE_TYPES.FunctionExpression ||
    n.type === AST_NODE_TYPES.ArrowFunctionExpression
  )
}

/**
 * Whether a class member is left out of the declaration file's types.
 */
function isPrivateMember(n: TSESTree.Node): boolean {
  switch (n.type) {
    case AST_NODE_TYPES.PropertyDefinition:
    case AST_NODE_TYPES.MethodDefinition:
    case AST_NODE_TYPES.AccessorProperty:
    case AST_NODE_TYPES.TSAbstractPropertyDefinition:
    case AST_NODE_TYPES.TSAbstractMethodDefinition:
    case AST_NODE_TYPES.TSAbstractAccessorProperty:
      return (
        n.accessibility === 'private' ||
        n.key.type === AST_NODE_TYPES.PrivateIdentifier
      )
    case AST_NODE_TYPES.TSParameterProperty:
      return n.accessibility === 'private'
    default:
      return false
  }
}

/**
 * Whether a node is a member that can carry its own release tag.
 */
function isMember(n: TSESTree.Node): boolean {
  switch (n.type) {
    case AST_NODE_TYPES.PropertyDefinition:
    case AST_NODE_TYPES.MethodDefinition:
    case AST_NODE_TYPES.AccessorProperty:
    case AST_NODE_TYPES.TSAbstractPropertyDefinition:
    case AST_NODE_TYPES.TSAbstractMethodDefinition:
    case AST_NODE_TYPES.TSAbstractAccessorProperty:
    case AST_NODE_TYPES.TSPropertySignature:
    case AST_NODE_TYPES.TSMethodSignature:
    case AST_NODE_TYPES.TSEnumMember:
      return true
    default:
      return false
  }
}

/**
 * Returns the identifier a node refers to by name, for the references an
 * API's signature can make: type references, `typeof` queries, and the
 * `extends` and `implements` clauses of classes and interfaces.
 */
function getReferencedIdentifier(
  n: TSESTree.Node,
): TSESTree.Identifier | undefined {
  let target: TSESTree.Node | null | undefined
  switch (n.type) {
    case AST_NODE_TYPES.TSTypeReference:
      target = n.typeName
      break
    case AST_NODE_TYPES.TSTypeQuery:
      target = n.exprName
      break
    case AST_NODE_TYPES.TSInterfaceHeritage:
    case AST_NODE_TYPES.TSClassImplements:
      target = n.expression
      break
    case AST_NODE_TYPES.ClassDeclaration:
    case AST_NODE_TYPES.ClassExpression:
      target = n.superClass
      break
  }
  return target?.type === AST_NODE_TYPES.Identifier ? target : undefined
}

function getDeclarationName(node: Declaration): string | undefined {
  if (node.type === AST_NODE_TYPES.VariableDeclaration) {
    const firstDeclarator = node.declarations[0]
    if (firstDeclarator?.id.type === AST_NODE_TYPES.Identifier) {
      return firstDeclarator.id.name
    }
    return undefined
  }
  return node.id?.name
}

function isExported(node: TSESTree.Node): boolean {
  const parent = node.parent
  return (
    parent?.type === AST_NODE_TYPES.ExportNamedDeclaration ||
    parent?.type === AST_NODE_TYPES.ExportDefaultDeclaration
  )
}

function isTopLevel(node: TSESTree.Node): boolean {
  const parent = node.parent
  return (
    parent?.type === AST_NODE_TYPES.Program ||
    (isExported(node) && parent?.parent?.type === AST_NODE_TYPES.Program)
  )
}

export const incompatibleReleaseTags = createRule<
  [IncompatibleReleaseTagsRuleOptions],
  MessageIds
>({
  name: 'incompatible-release-tags',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require that exported APIs do not reference symbols with less visible release tags',
    },
    messages: {
      incompatibleReleaseTags:
        'The {{exportedTag}} API "{{exportedName}}" references the {{referencedTag}} symbol "{{referencedName}}". Referenced symbols must be at least as visible as the API that uses them.',
    },
    schema: [
      {
        type: 'object',
        properties: {
          severity: {
            type: 'string',
            enum: ['error', 'warning', 'none'],
            description: 'Severity level for incompatible release tags',
          },
        },
        additionalProperties: false,
      },
    ],
  },
  defaultOptions: [{}],
  create(context) {
    const options = context.options[0] ?? {}
    const severity = options.severity ?? 'warning'

    // If severity is 'none', disable the rule
    if (severity === 'none') {
      return {}
    }

    const sourceCode = context.sourceCode
    const symbolReleaseTags = new Map<string, ReleaseTag>()

    // Type information is optional: other parsers, and the TypeScript parser
    // without a project, provide no program.
    const services = sourceCode.parserServices
    const program = services?.program ?? undefined
    const nodeMap = services?.esTreeNodeToTSNodeMap
    const checker = program?.getTypeChecker()
    const packageJson = findPackageJson(
      path.dirname(path.resolve(context.filename)),
    )
    const resolvedReleaseTags = new Map<ts.Symbol, ReleaseTag | null>()

    function getReleaseTag(node: TSESTree.Node): ReleaseTag | undefined {
      const commentText = getLeadingTSDocComment(sourceCode, node)
      if (!commentText) {
        return undefined
      }
      return extractReleaseTag(parseTSDocComment(commentText).docComment)
    }

    /**
     * Reads the release tag of an exported or top-level declaration, whose
     * comment may lead its export statement.
     */
    function getOwnReleaseTag(node: Declaration): ReleaseTag | undefined {
      return (
        (isExported(node) ? getReleaseTag(node.parent) : undefined) ??
        getReleaseTag(node)
      )
    }

    /**
     * Whether a declaration belongs to the linted file's own package source.
     * Libraries, other packages (through node_modules or path mappings), and
     * whole modules are not declarations this package tags.
     */
    function isOwnDeclaration(declaration: ts.Declaration): boolean {
      if (
        ts.isSourceFile(declaration) ||
        (ts.isModuleDeclaration(declaration) &&
          ts.isStringLiteral(declaration.name))
      ) {
        return false
      }
      const sourceFile = declaration.getSourceFile()
      if (
        !program ||
        program.isSourceFileFromExternalLibrary(sourceFile) ||
        program.isSourceFileDefaultLibrary(sourceFile) ||
        /[\\/]node_modules[\\/]/.test(sourceFile.fileName)
      ) {
        return false
      }
      return (
        findPackageJson(path.dirname(path.resolve(sourceFile.fileName))) ===
        packageJson
      )
    }

    /**
     * Resolves a reference's release tag through the type checker.
     */
    function getResolvedReleaseTag(
      identifier: TSESTree.Identifier,
    ): ReleaseTag | undefined {
      if (!checker || !nodeMap) {
        return undefined
      }
      const tsNode = nodeMap.get(identifier)
      let symbol = checker.getSymbolAtLocation(tsNode)
      if (symbol && symbol.flags & ts.SymbolFlags.Alias) {
        symbol = checker.getAliasedSymbol(symbol)
      }
      if (!symbol) {
        return undefined
      }
      const cached = resolvedReleaseTags.get(symbol)
      if (cached !== undefined) {
        return cached ?? undefined
      }
      let tag: ReleaseTag | undefined
      for (const declaration of symbol.declarations ?? []) {
        if (isOwnDeclaration(declaration)) {
          tag = mostVisible(tag, getDeclarationReleaseTag(declaration))
        }
      }
      resolvedReleaseTags.set(symbol, tag ?? null)
      return tag
    }

    /**
     * Resolves the release tag of a referenced name: through the type checker
     * when there is one, otherwise among the file's top-level declarations,
     * unless a type parameter in scope shadows the name.
     */
    function getReferencedReleaseTag(
      identifier: TSESTree.Identifier,
      typeParameters: ReadonlySet<string>,
    ): ReleaseTag | undefined {
      if (checker && nodeMap) {
        return getResolvedReleaseTag(identifier)
      }
      if (typeParameters.has(identifier.name)) {
        return undefined
      }
      return symbolReleaseTags.get(identifier.name)
    }

    /**
     * Checks the references an exported declaration's signature makes.
     */
    function checkTypeReferences(
      node: TSESTree.Node,
      exportedName: string,
      exportedTag: ReleaseTag,
    ): void {
      function visit(
        n: TSESTree.Node,
        tag: ReleaseTag,
        typeParameters: ReadonlySet<string>,
      ): void {
        if (isPrivateMember(n)) {
          return
        }
        if (n !== node && isMember(n)) {
          tag = getReleaseTag(n) ?? tag
        }
        if ('typeParameters' in n && n.typeParameters) {
          const names = n.typeParameters.params.map((p) => p.name.name)
          typeParameters = new Set([...typeParameters, ...names])
        }

        const reference = getReferencedIdentifier(n)
        if (reference) {
          const referencedTag = getReferencedReleaseTag(
            reference,
            typeParameters,
          )
          if (referencedTag && !isCompatible(tag, referencedTag)) {
            context.report({
              node: n,
              messageId: 'incompatibleReleaseTags',
              data: {
                exportedName,
                exportedTag: `@${tag}`,
                referencedName: reference.name,
                referencedTag: `@${referencedTag}`,
              },
            })
          }
        }

        for (const child of getSignatureChildren(n)) {
          visit(child, tag, typeParameters)
        }
      }

      visit(node, exportedTag, new Set())
    }

    /**
     * The child nodes that can reach the declaration file.
     */
    function getSignatureChildren(n: TSESTree.Node): TSESTree.Node[] {
      // A typed variable's initializer is not emitted.
      if (n.type === AST_NODE_TYPES.VariableDeclarator && n.id.typeAnnotation) {
        return [n.id]
      }
      // A `satisfies` check leaves the expression's own type.
      if (n.type === AST_NODE_TYPES.TSSatisfiesExpression) {
        return [n.expression]
      }
      const children: TSESTree.Node[] = []
      for (const [key, value] of Object.entries(n)) {
        // A function's body is implementation, not part of its signature.
        if (key === 'parent' || (key === 'body' && isFunction(n))) {
          continue
        }
        for (const item of Array.isArray(value) ? value : [value]) {
          if (item && typeof item === 'object' && 'type' in item) {
            children.push(item as TSESTree.Node)
          }
        }
      }
      return children
    }

    const exportedTags = new Map<string, ReleaseTag>()
    const declarationsToCheck: Declaration[] = []

    function collect(node: Declaration): void {
      const name = getDeclarationName(node)
      if (!name) return
      const tag = getOwnReleaseTag(node)
      if (tag && isTopLevel(node)) {
        symbolReleaseTags.set(
          name,
          mostVisible(symbolReleaseTags.get(name), tag) ?? tag,
        )
      }
      if (isExported(node)) {
        declarationsToCheck.push(node)
      }
    }

    /**
     * Checks an exported declaration. An overload without its own comment
     * takes the tag of the previous overload.
     */
    function checkDeclaration(node: Declaration): void {
      const name = getDeclarationName(node)
      if (!name) return
      const overload =
        node.type === AST_NODE_TYPES.TSDeclareFunction ||
        node.type === AST_NODE_TYPES.FunctionDeclaration
      const tag =
        getOwnReleaseTag(node) ??
        (overload ? exportedTags.get(name) : undefined)
      if (tag) {
        exportedTags.set(name, tag)
        checkTypeReferences(node, name, tag)
      }
    }

    return {
      FunctionDeclaration: collect,
      TSDeclareFunction: collect,
      ClassDeclaration: collect,
      TSInterfaceDeclaration: collect,
      TSTypeAliasDeclaration: collect,
      TSEnumDeclaration: collect,
      VariableDeclaration: collect,
      'Program:exit'(): void {
        // Check all exported declarations after collecting all tags
        for (const node of declarationsToCheck) {
          checkDeclaration(node)
        }
      },
    }
  },
})
