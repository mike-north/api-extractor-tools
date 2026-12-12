/**
 * ESLint rule for detecting forgotten exports (symbols referenced but not exported).
 *
 * @remarks
 * This rule detects when an exported API references a type or symbol that is not
 * exported from the entry point, mirroring API Extractor's ae-forgotten-export message.
 *
 * @internal
 */

import { AST_NODE_TYPES, ESLintUtils, TSESTree } from '@typescript-eslint/utils'
import type { ApiExtractorLogLevel } from '../types'
import { getSignatureChildren, isPrivateMember } from '../utils/signature'

const createRule = ESLintUtils.RuleCreator(
  (name) =>
    `https://github.com/mike-north/api-extractor-tools/blob/main/tools/eslint-plugin/docs/rules/${name}.md`,
)

type MessageIds = 'forgottenExport'

/**
 * Options for the forgotten-export rule.
 * @alpha
 */
export interface ForgottenExportRuleOptions {
  /**
   * Severity level for forgotten exports.
   * @defaultValue 'warning'
   */
  severity?: ApiExtractorLogLevel
}

export const forgottenExport = createRule<
  [ForgottenExportRuleOptions],
  MessageIds
>({
  name: 'forgotten-export',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require that types and symbols referenced by exported APIs are also exported',
    },
    messages: {
      forgottenExport:
        'The symbol "{{name}}" needs to be exported because it is referenced by the exported API "{{exportedName}}".',
    },
    schema: [
      {
        type: 'object',
        properties: {
          severity: {
            type: 'string',
            enum: ['error', 'warning', 'none'],
            description: 'Severity level for forgotten exports',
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

    // The program's checker incorporates explicit options and the compiler's
    // version-specific defaults. With strict null checks, undefined cannot be
    // assigned to string. Without a program, conservatively check both sides.
    const checker = context.sourceCode.parserServices?.program?.getTypeChecker()
    const pruneLiteralShortCircuits =
      checker !== undefined &&
      !checker.isTypeAssignableTo(
        checker.getUndefinedType(),
        checker.getStringType(),
      )

    const exportedSymbols = new Set<string>()
    const definedSymbols = new Set<string>()
    // Visit indirect signatures at their own traversal position, preserving
    // the order in which split inline exports encounter nested exports.
    const indirectSignatures = new Set<TSESTree.Node>()
    const referencedSymbols = new Map<
      string,
      { node: TSESTree.Node; exportedName: string }
    >()

    /** Preserve nested export behavior while resolving module exports by binding. */
    function collectExportedSymbols(
      node: TSESTree.ExportNamedDeclaration | TSESTree.ExportDefaultDeclaration,
    ): void {
      if (node.type === AST_NODE_TYPES.ExportNamedDeclaration) {
        // export { foo, bar }
        if (node.specifiers) {
          for (const specifier of node.specifiers) {
            if (specifier.type === AST_NODE_TYPES.ExportSpecifier) {
              if (
                (node.parent.type !== AST_NODE_TYPES.Program || node.source) &&
                specifier.exported.type === AST_NODE_TYPES.Identifier
              ) {
                exportedSymbols.add(specifier.exported.name)
              }
            }
          }
        }

        // export function foo() {} or export class Bar {}
        if (node.declaration) {
          const decl = node.declaration
          if (
            'id' in decl &&
            decl.id &&
            decl.id.type === AST_NODE_TYPES.Identifier
          ) {
            exportedSymbols.add(decl.id.name)
          } else if (decl.type === AST_NODE_TYPES.VariableDeclaration) {
            for (const declarator of decl.declarations) {
              if (declarator.id.type === AST_NODE_TYPES.Identifier) {
                exportedSymbols.add(declarator.id.name)
              }
            }
          }
        }
      }
    }

    /**
     * Collects all defined symbols (types, interfaces, classes, etc.).
     */
    function isTopLevel(node: TSESTree.Node): boolean {
      const parent = node.parent
      return (
        parent?.type === AST_NODE_TYPES.Program ||
        ((parent?.type === AST_NODE_TYPES.ExportNamedDeclaration ||
          parent?.type === AST_NODE_TYPES.ExportDefaultDeclaration) &&
          parent.parent?.type === AST_NODE_TYPES.Program)
      )
    }

    function collectDefinedSymbol(
      node:
        | TSESTree.FunctionDeclaration
        | TSESTree.ClassDeclaration
        | TSESTree.TSInterfaceDeclaration
        | TSESTree.TSTypeAliasDeclaration
        | TSESTree.TSEnumDeclaration
        | TSESTree.VariableDeclaration,
    ): void {
      if (!isTopLevel(node)) {
        return
      }
      if (node.type === AST_NODE_TYPES.VariableDeclaration) {
        for (const declarator of node.declarations) {
          if (declarator.id.type === AST_NODE_TYPES.Identifier) {
            definedSymbols.add(declarator.id.name)
          }
        }
      } else if ('id' in node && node.id) {
        definedSymbols.add(node.id.name)
      }
    }

    /** Use the same name and declaration boundary as an inline export. */
    function signatureName(decl: TSESTree.Node): string {
      if ('id' in decl && decl.id?.type === AST_NODE_TYPES.Identifier)
        return decl.id.name
      if (decl.type === AST_NODE_TYPES.VariableDeclaration) {
        const first = decl.declarations[0]
        if (first?.id.type === AST_NODE_TYPES.Identifier) return first.id.name
      }
      return '<unknown>'
    }

    /**
     * Collects type references in the parts of an exported declaration that
     * reach its declaration file. Function bodies, typed initializers, and
     * private members are skipped, and so are names that a type parameter
     * shadows.
     */
    function collectTypeReferences(
      node: TSESTree.Node,
      exportedName: string,
    ): void {
      function visit(
        n: TSESTree.Node,
        typeParameters: ReadonlySet<string>,
      ): void {
        if (isPrivateMember(n)) {
          return
        }
        if ('typeParameters' in n && n.typeParameters) {
          const names = n.typeParameters.params.map((p) => p.name.name)
          typeParameters = new Set([...typeParameters, ...names])
        }
        if (
          n.type === AST_NODE_TYPES.TSTypeReference &&
          n.typeName.type === AST_NODE_TYPES.Identifier
        ) {
          const name = n.typeName.name
          if (!typeParameters.has(name) && !referencedSymbols.has(name)) {
            referencedSymbols.set(name, { node: n, exportedName })
          }
        }
        for (const child of getSignatureChildren(n, {
          isConstAssertion: (assertion) => {
            const type = assertion.typeAnnotation
            // Parentheses around the type make it an ordinary assertion, even
            // though ESTree omits the parenthesized type node itself.
            return (
              type.type === AST_NODE_TYPES.TSTypeReference &&
              type.typeName.type === AST_NODE_TYPES.Identifier &&
              type.typeName.name === 'const' &&
              type.typeArguments === undefined &&
              context.sourceCode.getTokenBefore(type)?.value ===
                (assertion.type === AST_NODE_TYPES.TSAsExpression ? 'as' : '<')
            )
          },
          inferReturnTypes: true,
          pruneLiteralShortCircuits,
        })) {
          visit(child, typeParameters)
        }
      }

      visit(node, new Set())
    }

    return {
      TSModuleBlock(block): void {
        // Resolve named defaults in their own module scope before traversal, so
        // merged signatures are visited at their ordinary declaration positions.
        const scope = context.sourceCode.scopeManager?.acquire(block.parent)
        for (const statement of block.body) {
          if (statement.type !== AST_NODE_TYPES.ExportDefaultDeclaration)
            continue
          const decl = statement.declaration
          if (
            (decl.type !== AST_NODE_TYPES.TSInterfaceDeclaration &&
              decl.type !== AST_NODE_TYPES.TSDeclareFunction &&
              decl.type !== AST_NODE_TYPES.FunctionDeclaration &&
              decl.type !== AST_NODE_TYPES.ClassDeclaration) ||
            !decl.id
          )
            continue
          indirectSignatures.add(decl)
          for (const definition of scope?.set.get(decl.id.name)?.defs ?? []) {
            const candidate = definition.node
            const parent = candidate.parent
            if (
              parent === block ||
              ((parent.type === AST_NODE_TYPES.ExportNamedDeclaration ||
                parent.type === AST_NODE_TYPES.ExportDefaultDeclaration) &&
                parent.parent === block)
            )
              indirectSignatures.add(candidate)
          }
        }
      },

      Program(program): void {
        const localExports = new Set<string>()
        const dottedNamespaces = new Map<
          string,
          TSESTree.TSModuleDeclaration[]
        >()
        // The scope manager omits the leftmost binding of a dotted namespace.
        for (const statement of program.body) {
          if (
            statement.type === AST_NODE_TYPES.ExportNamedDeclaration &&
            !statement.source
          ) {
            for (const specifier of statement.specifiers) {
              if (
                specifier.type === AST_NODE_TYPES.ExportSpecifier &&
                specifier.local.type === AST_NODE_TYPES.Identifier
              )
                localExports.add(specifier.local.name)
            }
          } else if (
            statement.type === AST_NODE_TYPES.ExportDefaultDeclaration
          ) {
            const decl = statement.declaration
            if (decl.type === AST_NODE_TYPES.Identifier)
              localExports.add(decl.name)
            else if (
              (decl.type === AST_NODE_TYPES.FunctionDeclaration ||
                decl.type === AST_NODE_TYPES.TSDeclareFunction ||
                decl.type === AST_NODE_TYPES.ClassDeclaration ||
                decl.type === AST_NODE_TYPES.TSInterfaceDeclaration) &&
              decl.id
            )
              localExports.add(decl.id.name)
          }
          const decl =
            statement.type === AST_NODE_TYPES.ExportNamedDeclaration ||
            statement.type === AST_NODE_TYPES.ExportDefaultDeclaration
              ? statement.declaration
              : statement
          if (
            decl?.type === AST_NODE_TYPES.TSModuleDeclaration &&
            decl.id.type === AST_NODE_TYPES.TSQualifiedName
          ) {
            let left = decl.id.left
            while (left.type === AST_NODE_TYPES.TSQualifiedName)
              left = left.left
            if (left.type === AST_NODE_TYPES.Identifier) {
              const declarations = dottedNamespaces.get(left.name) ?? []
              declarations.push(decl)
              dottedNamespaces.set(left.name, declarations)
            }
          }
        }
        // The innermost program scope resolves merged module bindings.
        const moduleScope = context.sourceCode.scopeManager?.acquire(
          program,
          true,
        )
        const addSignature = (declaration: TSESTree.Node): void => {
          const boundary =
            declaration.type === AST_NODE_TYPES.VariableDeclarator
              ? declaration.parent
              : declaration
          if (!isTopLevel(boundary)) return
          indirectSignatures.add(declaration)
        }
        for (const name of localExports) {
          for (const declaration of dottedNamespaces.get(name) ?? [])
            addSignature(declaration)
          const variable = moduleScope?.set.get(name)
          if (!variable) continue
          for (const definition of variable.defs) {
            const boundary =
              definition.node.type === AST_NODE_TYPES.VariableDeclarator
                ? definition.node.parent
                : definition.node
            if (!isTopLevel(boundary)) continue
            addSignature(definition.node)
            exportedSymbols.add(name)
          }
        }
      },

      '*': (node: TSESTree.Node): void => {
        // Inline named exports are already walked at their export wrapper.
        if (
          node.parent?.type === AST_NODE_TYPES.ExportNamedDeclaration ||
          (node.type === AST_NODE_TYPES.VariableDeclarator &&
            node.parent.parent?.type === AST_NODE_TYPES.ExportNamedDeclaration)
        )
          return
        if (indirectSignatures.has(node))
          collectTypeReferences(node, signatureName(node))
      },

      ExportNamedDeclaration(node): void {
        collectExportedSymbols(node)

        // If this is an export with a declaration, check for type references
        if (node.declaration) {
          const decl = node.declaration
          collectTypeReferences(decl, signatureName(decl))
        }
      },

      ExportDefaultDeclaration(node): void {
        const decl = node.declaration
        if (
          decl.type === AST_NODE_TYPES.FunctionDeclaration ||
          decl.type === AST_NODE_TYPES.TSDeclareFunction ||
          decl.type === AST_NODE_TYPES.ClassDeclaration
        ) {
          // Named defaults expose all declarations merged with the binding;
          // anonymous defaults have only their own signature to inspect.
          if (!decl.id) collectTypeReferences(decl, signatureName(decl))
        }
      },

      FunctionDeclaration(node): void {
        collectDefinedSymbol(node)
      },

      ClassDeclaration(node): void {
        collectDefinedSymbol(node)
      },

      TSInterfaceDeclaration(node): void {
        collectDefinedSymbol(node)
      },

      TSTypeAliasDeclaration(node): void {
        collectDefinedSymbol(node)
      },

      TSEnumDeclaration(node): void {
        collectDefinedSymbol(node)
      },

      VariableDeclaration(node): void {
        collectDefinedSymbol(node)
      },

      'Program:exit'(): void {
        // Check for forgotten exports
        for (const [name, { node, exportedName }] of referencedSymbols) {
          if (definedSymbols.has(name) && !exportedSymbols.has(name)) {
            context.report({
              node,
              messageId: 'forgottenExport',
              data: { name, exportedName },
            })
          }
        }
      },
    }
  },
})
