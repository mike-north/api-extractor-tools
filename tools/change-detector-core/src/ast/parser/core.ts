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
import {
  processStatement,
  type InsertDeclaration,
} from './declaration-extraction.js'
import { rememberSourceTokens } from './source-location.js'
import {
  bindDeclarationIdentity,
  bindDeclarations,
  exportPath,
  getModuleExports,
  hasNamespaceValue,
  localPathSuffix,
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
  return indexModule(parseDeclarations(source, options))
}

function parseDeclarations(
  source: string,
  options: ParseOptions,
  insert?: InsertDeclaration,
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
      processStatement(
        source,
        statement,
        undefined,
        extractMetadata,
        nodes,
        insert,
      )
    }

    // Retain source tokens for every declaration before typed analysis composes
    // repeated namespace blocks and rebases their nested declarations.
    const sourceTokens = { source, tokens: ast.tokens }
    function rememberNestedSourceTokens(node: AnalyzableNode): void {
      if (node.astNode) rememberSourceTokens(node.astNode, sourceTokens)
      for (const child of node.children.values())
        rememberNestedSourceTokens(child)
    }
    for (const node of nodes.values()) rememberNestedSourceTokens(node)
  } catch (e) {
    errors.push(`Parse error: ${e instanceof Error ? e.message : String(e)}`)
  }

  return { filename, source, nodes, exports, errors }
}

function indexModule(analysis: ModuleAnalysis): ModuleAnalysis {
  const { nodes, exports } = analysis
  function addNestedNodes(node: AnalyzableNode): void {
    for (const child of node.children.values()) {
      nodes.set(child.path, child)
      addNestedNodes(child)
    }
  }
  for (const [name, node] of [...nodes]) {
    if (
      node.modifiers.has('exported') ||
      node.modifiers.has('default-export')
    ) {
      exports.set(name, node)
    }
    addNestedNodes(node)
  }
  return analysis
}

/** Copies a declaration under its public path, including its nested members. */
function rebaseExport(
  node: AnalyzableNode,
  name: string,
  parent?: string,
  parentIsNamespace = false,
  ancestors = new Set<AnalyzableNode['astNode']>(),
): AnalyzableNode {
  const path =
    (parent === undefined || parentIsNamespace
      ? exportPath(name, parent)
      : `${parent}.${name}`) + localPathSuffix(node)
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
        node.kind === 'namespace' || key.startsWith('\0namespace:'),
        ancestors,
      ),
    )
  }
  if (node.astNode) ancestors.delete(node.astNode)

  return { ...node, name, path, parent, children }
}

/** Expands and orders plain object properties while retaining recursive references. */
function formatAliasType(
  type: ts.Type,
  checker: ts.TypeChecker,
  tsModule: typeof ts,
  reference: string,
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
  if (
    !symbol?.getDeclarations()?.some(tsModule.isTypeLiteralNode) ||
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
    const name = declaration.name.getText()
    const readonly =
      tsModule.getCombinedModifierFlags(declaration) &
      tsModule.ModifierFlags.Readonly
    const optional = declaration.questionToken ? '?' : ''
    const propertyType = formatAliasType(
      checker.getTypeOfSymbolAtLocation(symbol, declaration),
      checker,
      tsModule,
      `${reference}[${JSON.stringify(symbol.getName())}]`,
      ancestors,
    )
    return `${readonly ? 'readonly ' : ''}${name}${optional}: ${propertyType};`
  })
  ancestors.delete(type)
  return `{ ${members.sort().join(' ')} }`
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
  // Keep each namespace block intact until the checker identifies its declarations.
  const basicAnalysis = parseDeclarations(
    source,
    options,
    sourceFile
      ? (nodes, node) => nodes.set(String(nodes.size), node)
      : undefined,
  )

  // Map AST nodes to TypeScript symbols
  if (sourceFile) {
    const findLocalDeclaration = bindDeclarations(
      basicAnalysis.nodes,
      sourceFile,
      checker,
      tsModule,
    )
    for (const [key, node] of basicAnalysis.nodes) {
      if (node.kind === 'namespace' || hasNamespaceValue(node) !== undefined) {
        basicAnalysis.nodes.set(key, rebaseExport(node, node.name))
      }
    }
    indexModule(basicAnalysis)
    const moduleSymbol = checker.getSymbolAtLocation(sourceFile)
    if (moduleSymbol) {
      const moduleExports = getModuleExports(moduleSymbol, checker, tsModule)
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
        const localNode =
          name === String(tsModule.InternalSymbolName.ExportEquals)
            ? findLocalDeclaration(resolvedSymbol)
            : localIdentifier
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
        const renderedType = isTypeAlias
          ? formatAliasType(type, checker, tsModule, name)
          : checker.typeToString(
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
        const unionMembers =
          isTypeAlias && type.isUnion()
            ? type.types.map((member) =>
                formatAliasType(
                  member,
                  checker,
                  tsModule,
                  name,
                  new Map([[type, name]]),
                ),
              )
            : undefined
        node.typeInfo = { ...node.typeInfo, signature, unionMembers }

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
  } else {
    indexModule(basicAnalysis)
  }

  return {
    ...basicAnalysis,
    program,
    checker,
    symbols,
  }
}
