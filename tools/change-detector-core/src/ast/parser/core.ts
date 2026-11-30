/**
 * AST-based parser for TypeScript declaration files.
 *
 * Uses \@typescript-eslint/typescript-estree for parsing and optionally
 * TypeScript's type checker for type resolution.
 */

import { parse } from '@typescript-eslint/typescript-estree'
import type * as ts from 'typescript'
import type {
  AnalyzableNode,
  ModuleAnalysis,
  ModuleAnalysisWithTypes,
  ParseOptions,
} from '../types.js'
import { processStatement } from './declaration-extraction.js'
import { rememberSourceTokens } from './source-location.js'
import {
  bindDeclarationIdentity,
  bindDeclarations,
  exportPath,
  isIdentifierName,
  isShadowedLocal,
  resolveExport,
} from './bindings.js'

// Keep array syntax resolvable in the virtual program without loading libraries from disk.
const virtualLib = `
interface Array<T> {
  length: number;
  [index: number]: T;
}
interface ReadonlyArray<T> {
  readonly length: number;
  readonly [index: number]: T;
}
`

/**
 * Parses a TypeScript declaration string into a ModuleAnalysis.
 *
 * This uses \@typescript-eslint/typescript-estree for parsing and produces
 * an AST-based analysis without type resolution. For type resolution,
 * use parseWithTypes().
 *
 * @param source - The source code to parse
 * @param options - Parse options
 * @returns ModuleAnalysis with all extracted nodes
 *
 * @alpha
 */
export function parseModule(
  source: string,
  options: ParseOptions = {},
): ModuleAnalysis {
  const { filename = 'input.d.ts', extractMetadata = true } = options

  const nodes = new Map<string, AnalyzableNode>()
  const exports = new Map<string, AnalyzableNode>()
  const errors: string[] = []

  if (!source.trim()) {
    return { filename, source, nodes, exports, errors }
  }

  try {
    const ast = parse(source, {
      loc: true,
      range: true,
      tokens: true,
      // Don't throw on recoverable errors
      errorOnUnknownASTType: false,
    })

    // Process all top-level statements
    for (const statement of ast.body) {
      processStatement(source, statement, undefined, extractMetadata, nodes)
    }

    // Identify exports
    for (const [name, node] of nodes) {
      if (
        node.modifiers.has('exported') ||
        node.modifiers.has('default-export')
      ) {
        exports.set(name, node)
      }
    }

    // Also recursively add nested nodes to the flat map
    const sourceTokens = { source, tokens: ast.tokens }
    function addNestedNodes(node: AnalyzableNode): void {
      if (node.astNode && node.children.size) {
        rememberSourceTokens(node.astNode, sourceTokens)
      }
      for (const [, child] of node.children) {
        nodes.set(child.path, child)
        addNestedNodes(child)
      }
    }
    for (const [, node] of nodes) {
      addNestedNodes(node)
    }
  } catch (e) {
    errors.push(`Parse error: ${e instanceof Error ? e.message : String(e)}`)
  }

  return { filename, source, nodes, exports, errors }
}

/** Copies a declaration under its public path, including its nested members. */
function rebaseExport(
  node: AnalyzableNode,
  name: string,
  parent?: string,
  parentIsNamespace = false,
  ancestors = new Set<AnalyzableNode['astNode']>(),
): AnalyzableNode {
  const suffix = isShadowedLocal(node) ? ' (local)' : ''
  const path =
    parent === undefined || parentIsNamespace
      ? exportPath(name, parent) + suffix
      : `${parent}.${name}`
  const children = new Map<string, AnalyzableNode>()
  if (node.astNode && ancestors.has(node.astNode))
    return { ...node, name, path, parent, children }
  if (node.astNode) ancestors.add(node.astNode)
  for (const [key, child] of node.children) {
    children.set(
      key,
      rebaseExport(
        child,
        child.name,
        path,
        node.kind === 'namespace',
        ancestors,
      ),
    )
  }
  if (node.astNode) ancestors.delete(node.astNode)

  return { ...node, name, path, parent, children }
}

interface AliasPropertyNames {
  normalize: boolean
  hasNonLiteralComputedName: boolean
}

function hasNonLiteralComputedName(
  node: ts.Node,
  tsModule: typeof ts,
): boolean {
  if (tsModule.isComputedPropertyName(node)) {
    return (
      !tsModule.isStringLiteral(node.expression) &&
      !tsModule.isNumericLiteral(node.expression)
    )
  }
  return (
    tsModule.forEachChild(
      node,
      (child) => hasNonLiteralComputedName(child, tsModule) || undefined,
    ) === true
  )
}

/** Expands and orders plain object properties while retaining recursive references. */
function formatAliasType(
  type: ts.Type,
  checker: ts.TypeChecker,
  tsModule: typeof ts,
  reference: string,
  propertyNames: AliasPropertyNames,
  ancestors = new Map<ts.Type, string>(),
): string {
  const existingReference = ancestors.get(type)
  if (existingReference) return existingReference

  const renderType = () =>
    checker.typeToString(
      type,
      undefined,
      tsModule.TypeFormatFlags.NoTruncation |
        tsModule.TypeFormatFlags.InTypeAlias,
    )
  const symbol = type.getSymbol()
  const declarations = symbol?.getDeclarations()
  if (propertyNames.normalize && !propertyNames.hasNonLiteralComputedName) {
    propertyNames.hasNonLiteralComputedName =
      declarations?.some(
        (node) =>
          tsModule.isTypeLiteralNode(node) &&
          hasNonLiteralComputedName(node, tsModule),
      ) ?? false
  }
  if (
    !declarations?.some(tsModule.isTypeLiteralNode) ||
    // Recursive generics can instantiate the same declaration with new type arguments.
    [...ancestors.keys()].some((ancestor) => ancestor.getSymbol() === symbol) ||
    type.getCallSignatures().length ||
    type.getConstructSignatures().length ||
    checker.getIndexInfosOfType(type).length
  ) {
    return renderType()
  }

  const properties = type.getProperties().map((symbol) => {
    const declaration = symbol.valueDeclaration
    return declaration && tsModule.isPropertySignature(declaration)
      ? { symbol, declaration }
      : undefined
  })
  if (
    !properties.length ||
    !properties.every((property) => property !== undefined)
  ) {
    return renderType()
  }

  ancestors.set(type, reference)
  const members = properties.map(({ symbol, declaration }) => {
    const key = declaration.name
    const name =
      propertyNames.normalize &&
      (tsModule.isIdentifier(key) || tsModule.isStringLiteral(key))
        ? isIdentifierName(key.text)
          ? key.text
          : JSON.stringify(key.text)
        : key.getText()
    const readonly =
      tsModule.getCombinedModifierFlags(declaration) &
      tsModule.ModifierFlags.Readonly
    const optional = declaration.questionToken ? '?' : ''
    const propertyType = formatAliasType(
      checker.getTypeOfSymbolAtLocation(symbol, declaration),
      checker,
      tsModule,
      `${reference}[${JSON.stringify(symbol.getName())}]`,
      propertyNames,
      ancestors,
    )
    return `${readonly ? 'readonly ' : ''}${name}${optional}: ${propertyType};`
  })
  ancestors.delete(type)
  return `{ ${members.sort().join(' ')} }`
}

function formatAliasTypeInfo(
  type: ts.Type,
  declaration: ts.Declaration,
  checker: ts.TypeChecker,
  tsModule: typeof ts,
  name: string,
) {
  const propertyNames: AliasPropertyNames = {
    normalize: !hasNonLiteralComputedName(declaration, tsModule),
    hasNonLiteralComputedName: false,
  }
  const format = () => ({
    signature: formatAliasType(type, checker, tsModule, name, propertyNames),
    unionMembers: type.isUnion()
      ? type.types.map((member) =>
          formatAliasType(
            member,
            checker,
            tsModule,
            name,
            propertyNames,
            new Map([[type, name]]),
          ),
        )
      : undefined,
  })
  const result = format()
  if (!propertyNames.hasNonLiteralComputedName) return result
  propertyNames.normalize = false
  return format()
}

/**
 * Parses a TypeScript declaration string with type resolution.
 *
 * This uses both \@typescript-eslint/typescript-estree for AST parsing
 * and TypeScript's type checker for type resolution.
 *
 * @param source - The source code to parse
 * @param tsModule - The TypeScript module
 * @param options - Parse options
 * @returns ModuleAnalysisWithTypes with TypeScript program access
 *
 * @alpha
 */
export function parseModuleWithTypes(
  source: string,
  tsModule: typeof ts,
  options: ParseOptions = {},
): ModuleAnalysisWithTypes {
  const { filename = 'input.d.ts' } = options

  // First, get the basic AST analysis
  const basicAnalysis = parseModule(source, options)

  // Create a TypeScript program for type resolution
  const toVirtualPath = (path: string) =>
    tsModule.resolveTripleslashReference(path, '/input.d.ts')
  const sourcePath = toVirtualPath(filename)
  const libPath = tsModule.getDefaultLibFileName({})
  const files = new Map([
    [toVirtualPath(libPath), virtualLib],
    [sourcePath, source],
  ])

  const compilerHost: ts.CompilerHost = {
    getSourceFile: (fileName, languageVersion) => {
      const content = files.get(toVirtualPath(fileName))
      if (content !== undefined) {
        return tsModule.createSourceFile(fileName, content, languageVersion)
      }
      // Return empty source for lib files
      if (fileName.includes('lib.') && fileName.endsWith('.d.ts')) {
        return tsModule.createSourceFile(fileName, '', languageVersion)
      }
      return undefined
    },
    getDefaultLibFileName: () => libPath,
    writeFile: () => {},
    getCurrentDirectory: () => '/',
    getCanonicalFileName: (fileName) => fileName,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
    fileExists: (fileName) => files.has(toVirtualPath(fileName)),
    readFile: (fileName) => files.get(toVirtualPath(fileName)),
    directoryExists: () => true,
    getDirectories: () => [],
  }

  const program = tsModule.createProgram(
    [filename],
    {
      target: tsModule.ScriptTarget.Latest,
      module: tsModule.ModuleKind.ESNext,
      moduleResolution: tsModule.ModuleResolutionKind.Node10,
      declaration: true,
      noEmit: true,
      strict: true,
    },
    compilerHost,
  )

  const checker = program.getTypeChecker()
  const sourceFile = program.getSourceFile(filename)
  const symbols = new Map<string, ts.Symbol>()

  // Map AST nodes to TypeScript symbols
  if (sourceFile) {
    bindDeclarations(
      basicAnalysis.nodes.values(),
      sourceFile,
      checker,
      tsModule,
    )
    for (const [key, node] of basicAnalysis.nodes) {
      if (!node.parent && node.kind === 'namespace') {
        basicAnalysis.nodes.set(key, rebaseExport(node, node.name))
      }
    }
    const moduleSymbol = checker.getSymbolAtLocation(sourceFile)
    if (moduleSymbol) {
      const moduleExports = checker.getExportsOfModule(moduleSymbol)
      const publicNames = new Set(
        moduleExports.map((symbol) => symbol.getName()),
      )
      for (const exportSymbol of moduleExports) {
        const name = exportSymbol.getName()
        const {
          target: resolvedSymbol,
          alias,
          typeOnly,
        } = resolveExport(exportSymbol, checker, tsModule)
        symbols.set(name, resolvedSymbol)

        const decl = resolvedSymbol.getDeclarations()?.[0]
        if (!decl || decl.getSourceFile() !== sourceFile) continue

        const fromDefaultAssignment = exportSymbol
          .getDeclarations()
          ?.some(tsModule.isExportAssignment)
        const localName = tsModule.getNameOfDeclaration(decl)
        // The checker can also include implicit ambient exports in .d.ts files.
        const localIdentifier =
          localName && tsModule.isIdentifier(localName)
            ? localName.text
            : undefined
        const localNode = localIdentifier
          ? basicAnalysis.nodes.get(localIdentifier)
          : basicAnalysis.exports.get(name)
        if (!localNode) continue
        const isDefault =
          name === 'default' &&
          (fromDefaultAssignment ||
            (tsModule.getCombinedModifierFlags(decl) &
              tsModule.ModifierFlags.Default) !==
              0)
        if (!alias && !isDefault && !basicAnalysis.exports.has(name)) {
          continue
        }

        const node =
          localNode.name === name ? localNode : rebaseExport(localNode, name)
        const isTypeAlias = node.kind === 'type-alias'
        const type = isTypeAlias
          ? checker.getDeclaredTypeOfSymbol(resolvedSymbol)
          : checker.getTypeOfSymbolAtLocation(resolvedSymbol, decl)
        const aliasType = isTypeAlias
          ? formatAliasTypeInfo(type, decl, checker, tsModule, name)
          : undefined
        const renderedType =
          aliasType?.signature ??
          checker.typeToString(
            type,
            undefined,
            tsModule.TypeFormatFlags.NoTruncation,
          )
        const signature =
          node.kind === 'namespace' || node.kind === 'enum'
            ? node.typeInfo.signature
            : node.kind === 'class' &&
                renderedType === `typeof ${localIdentifier}`
              ? `typeof ${name}`
              : renderedType
        node.typeInfo = {
          ...node.typeInfo,
          signature,
          unionMembers: aliasType?.unionMembers,
        }

        if (isDefault && !publicNames.has(localNode.name)) {
          basicAnalysis.exports.delete(localNode.name)
        }
        bindDeclarationIdentity(
          node,
          localNode.path,
          resolvedSymbol,
          checker,
          tsModule,
        )
        if (alias || isDefault) {
          node.modifiers = new Set([...node.modifiers, 'exported'])
          if (name === 'default') node.modifiers.add('default-export')
          else node.modifiers.delete('default-export')
          node.modifiers.delete('type-only-export')
          if (typeOnly) node.modifiers.add('type-only-export')
        }
        basicAnalysis.exports.set(name, node)
      }
    }
  }

  return {
    ...basicAnalysis,
    program,
    checker,
    symbols,
  }
}
