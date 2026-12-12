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

    const exportedSymbols = new Set<string>()
    const definedSymbols = new Set<string>()
    // Local exports can precede their declarations and declarations may merge
    // or have overloads, so retain every declaration until the file is read.
    const localDeclarations = new Map<string, TSESTree.Node[]>()
    const localExports = new Map<string, string>()
    const referencedSymbols = new Map<
      string,
      { node: TSESTree.Node; exportedName: string }
    >()

    /**
     * Collects all exported symbol names.
     */
    function collectExportedSymbols(
      node: TSESTree.ExportNamedDeclaration | TSESTree.ExportDefaultDeclaration,
    ): void {
      if (node.type === AST_NODE_TYPES.ExportNamedDeclaration) {
        // export { foo, bar }
        if (!node.source && node.specifiers) {
          for (const specifier of node.specifiers) {
            if (specifier.type === AST_NODE_TYPES.ExportSpecifier) {
              const local = specifier.local.name
              const exported =
                specifier.exported.type === AST_NODE_TYPES.Identifier
                  ? specifier.exported.name
                  : specifier.exported.value
              exportedSymbols.add(local)
              if (!localExports.has(local)) localExports.set(local, exported)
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
        | TSESTree.TSDeclareFunction
        | TSESTree.ClassDeclaration
        | TSESTree.TSInterfaceDeclaration
        | TSESTree.TSTypeAliasDeclaration
        | TSESTree.TSEnumDeclaration
        | TSESTree.VariableDeclaration,
    ): void {
      if (!isTopLevel(node)) {
        return
      }
      function remember(name: string, declaration: TSESTree.Node): void {
        definedSymbols.add(name)
        const declarations = localDeclarations.get(name) ?? []
        declarations.push(declaration)
        localDeclarations.set(name, declarations)
      }
      if (node.type === AST_NODE_TYPES.VariableDeclaration) {
        for (const declarator of node.declarations) {
          if (declarator.id.type === AST_NODE_TYPES.Identifier) {
            remember(declarator.id.name, declarator)
          }
        }
      } else if ('id' in node && node.id) {
        remember(node.id.name, node)
      }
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
          inferReturnTypes: true,
        })) {
          visit(child, typeParameters)
        }
      }

      visit(node, new Set())
    }

    return {
      ExportNamedDeclaration(node): void {
        collectExportedSymbols(node)

        // If this is an export with a declaration, check for type references
        if (node.declaration) {
          const decl = node.declaration
          let exportedName = '<unknown>'

          if (
            'id' in decl &&
            decl.id &&
            decl.id.type === AST_NODE_TYPES.Identifier
          ) {
            exportedName = decl.id.name
          } else if (decl.type === AST_NODE_TYPES.VariableDeclaration) {
            const firstDeclarator = decl.declarations[0]
            if (firstDeclarator?.id.type === AST_NODE_TYPES.Identifier) {
              exportedName = firstDeclarator.id.name
            }
          }

          collectTypeReferences(decl, exportedName)
        }
      },

      ExportDefaultDeclaration(node): void {
        const decl = node.declaration
        if (decl.type === AST_NODE_TYPES.Identifier) {
          exportedSymbols.add(decl.name)
          if (!localExports.has(decl.name))
            localExports.set(decl.name, 'default')
        } else if (
          decl.type === AST_NODE_TYPES.FunctionDeclaration ||
          decl.type === AST_NODE_TYPES.TSDeclareFunction ||
          decl.type === AST_NODE_TYPES.ClassDeclaration
        ) {
          if (decl.id) {
            exportedSymbols.add(decl.id.name)
            if (!localExports.has(decl.id.name))
              localExports.set(decl.id.name, decl.id.name)
          } else {
            collectTypeReferences(decl, 'default')
          }
        }
      },

      FunctionDeclaration(node): void {
        collectDefinedSymbol(node)
      },

      TSDeclareFunction(node): void {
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
        for (const [name, exportedName] of localExports) {
          const declarations = localDeclarations.get(name) ?? []
          const hasOverloads = declarations.some(
            (declaration) =>
              declaration.type === AST_NODE_TYPES.TSDeclareFunction,
          )
          for (const declaration of declarations) {
            // The implementation signature of an overload is not emitted.
            if (
              hasOverloads &&
              declaration.type === AST_NODE_TYPES.FunctionDeclaration
            )
              continue
            collectTypeReferences(declaration, exportedName)
          }
        }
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
