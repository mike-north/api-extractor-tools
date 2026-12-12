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
    // Defer signature walks until local exports and declarations are both known.
    const localExports = new Set<string>()
    const declarations = new Map<string, TSESTree.Node[]>()
    const signatures = new Set<TSESTree.Node>()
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
              if (
                !node.source &&
                node.parent.type === AST_NODE_TYPES.Program &&
                specifier.local.type === AST_NODE_TYPES.Identifier
              ) {
                localExports.add(specifier.local.name)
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
      rememberDeclaration(node)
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

    /** Index declarations by local binding, retaining the whole variable declaration. */
    function rememberDeclaration(node: TSESTree.Node): void {
      // Augmentations and string-named ambient modules introduce no local
      // binding, even when their AST id happens to be an identifier.
      if (
        node.type === AST_NODE_TYPES.TSModuleDeclaration &&
        (node.kind === 'global' || node.id.type === AST_NODE_TYPES.Literal)
      )
        return
      function remember(name: string): void {
        const entries = declarations.get(name) ?? []
        entries.push(node)
        declarations.set(name, entries)
      }
      function binding(pattern: TSESTree.Node): void {
        if (pattern.type === AST_NODE_TYPES.Identifier) remember(pattern.name)
        else if (pattern.type === AST_NODE_TYPES.RestElement)
          binding(pattern.argument)
        else if (pattern.type === AST_NODE_TYPES.AssignmentPattern)
          binding(pattern.left)
        else if (pattern.type === AST_NODE_TYPES.ArrayPattern) {
          for (const element of pattern.elements) if (element) binding(element)
        } else if (pattern.type === AST_NODE_TYPES.ObjectPattern) {
          for (const property of pattern.properties)
            binding(
              property.type === AST_NODE_TYPES.RestElement
                ? property.argument
                : property.value,
            )
        }
      }
      if (node.type === AST_NODE_TYPES.VariableDeclaration) {
        for (const declarator of node.declarations) binding(declarator.id)
      } else if (
        node.type === AST_NODE_TYPES.TSModuleDeclaration &&
        node.id.type === AST_NODE_TYPES.TSQualifiedName
      ) {
        let name = node.id.left
        while (name.type === AST_NODE_TYPES.TSQualifiedName) name = name.left
        if (name.type === AST_NODE_TYPES.Identifier) remember(name.name)
      } else if ('id' in node && node.id?.type === AST_NODE_TYPES.Identifier) {
        remember(node.id.name)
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
          signatures.add(decl)
        }
      },

      ExportDefaultDeclaration(node): void {
        if (node.parent.type !== AST_NODE_TYPES.Program) return
        const decl = node.declaration
        if (decl.type === AST_NODE_TYPES.Identifier) {
          localExports.add(decl.name)
        } else if (
          decl.type === AST_NODE_TYPES.FunctionDeclaration ||
          decl.type === AST_NODE_TYPES.TSDeclareFunction ||
          decl.type === AST_NODE_TYPES.ClassDeclaration
        ) {
          // Named defaults expose all declarations merged with the binding;
          // anonymous defaults have only their own signature to inspect.
          if (decl.id) localExports.add(decl.id.name)
          else signatures.add(decl)
        }
      },

      FunctionDeclaration(node): void {
        collectDefinedSymbol(node)
      },

      TSDeclareFunction(node): void {
        if (isTopLevel(node)) rememberDeclaration(node)
      },

      TSModuleDeclaration(node): void {
        if (isTopLevel(node)) rememberDeclaration(node)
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
        for (const name of localExports) {
          // A local export exposes every merged meaning of the binding, so
          // inspect each declaration just as separately exported declarations.
          for (const declaration of declarations.get(name) ?? []) {
            signatures.add(declaration)
            // An inline variable export exposes every identifier in the same
            // declaration, which is also the walk's unit of comparison.
            if (declaration.type === AST_NODE_TYPES.VariableDeclaration) {
              for (const declarator of declaration.declarations) {
                if (declarator.id.type === AST_NODE_TYPES.Identifier)
                  exportedSymbols.add(declarator.id.name)
              }
            } else if (
              'id' in declaration &&
              declaration.id?.type === AST_NODE_TYPES.Identifier
            ) {
              exportedSymbols.add(declaration.id.name)
            }
          }
        }
        // Inline and indirect exports must compete in source order for the same
        // referenced symbol, just as inline declarations do on their own.
        for (const declaration of [...signatures].sort(
          (a, b) => a.range[0] - b.range[0],
        )) {
          collectTypeReferences(declaration, signatureName(declaration))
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
