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
  TypeParameterInfo,
} from '../types.js'
import { processStatement } from './declaration-extraction.js'
import { rememberSourceTokens } from './source-location.js'
import {
  bindDeclarationIdentity,
  bindDeclarations,
  exportPath,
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

const defaultComparisonResults = new WeakMap<
  TypeParameterInfo,
  boolean | undefined
>()
const programTypeScriptModules = new WeakMap<ts.Program, typeof ts>()

interface DefaultComparison {
  oldTypeParameter: TypeParameterInfo
  newTypeParameter: TypeParameterInfo
  oldDeclaration: ts.TypeParameterDeclaration
  newDeclaration: ts.TypeParameterDeclaration
  probeName: string
}

interface VarianceComparison {
  node: AnalyzableNode
  typeParameterIndex: number
}

interface SymbolComparison {
  state: boolean | 'visiting'
  dependents: Set<SymbolComparison>
}

type SymbolComparisonMemo = Map<ts.Symbol, Map<ts.Symbol, SymbolComparison>>

function typeParameterDeclarations(
  sourceFile: ts.SourceFile,
  tsModule: typeof ts,
): Map<number, ts.TypeParameterDeclaration> {
  const declarations = new Map<number, ts.TypeParameterDeclaration>()
  const visit = (node: ts.Node): void => {
    if (tsModule.isTypeParameterDeclaration(node)) {
      declarations.set(node.getStart(sourceFile), node)
    }
    tsModule.forEachChild(node, visit)
  }
  visit(sourceFile)
  return declarations
}

function renderedDefault(
  declaration: ts.TypeParameterDeclaration,
  checker: ts.TypeChecker,
  tsModule: typeof ts,
): string | undefined {
  return declaration.default
    ? checker.typeToString(
        checker.getTypeFromTypeNode(declaration.default),
        undefined,
        tsModule.TypeFormatFlags.NoTruncation |
          tsModule.TypeFormatFlags.InTypeAlias,
      )
    : undefined
}

function referencedIdentifiers(
  node: ts.Node,
  tsModule: typeof ts,
): ts.Identifier[] {
  const identifiers: ts.Identifier[] = []
  const visit = (child: ts.Node): void => {
    if (tsModule.isQualifiedName(child)) {
      visit(child.left)
      identifiers.push(child.right)
      return
    }
    if (tsModule.isPropertyAccessExpression(child)) {
      visit(child.expression)
      if (tsModule.isIdentifier(child.name)) identifiers.push(child.name)
      return
    }
    if (tsModule.isIdentifier(child)) identifiers.push(child)
    tsModule.forEachChild(child, visit)
  }
  visit(node)
  return identifiers
}

function symbolTypeRendering(
  symbol: ts.Symbol,
  checker: ts.TypeChecker,
  tsModule: typeof ts,
): string | undefined {
  try {
    const resolved =
      symbol.flags & tsModule.SymbolFlags.Alias
        ? checker.getAliasedSymbol(symbol)
        : symbol
    const declaration = resolved.getDeclarations()?.[0]
    if (!declaration) return undefined
    const type =
      resolved.flags & tsModule.SymbolFlags.Type
        ? checker.getDeclaredTypeOfSymbol(resolved)
        : checker.getTypeOfSymbolAtLocation(resolved, declaration)
    return checker.typeToString(
      type,
      declaration,
      tsModule.TypeFormatFlags.NoTruncation |
        tsModule.TypeFormatFlags.InTypeAlias,
    )
  } catch {
    return undefined
  }
}

function referencedDeclarationsUnchanged(
  oldDefault: ts.TypeNode,
  newDefault: ts.TypeNode,
  oldChecker: ts.TypeChecker,
  newChecker: ts.TypeChecker,
  oldSource: ts.SourceFile,
  newSource: ts.SourceFile,
  tsModule: typeof ts,
  comparedSymbols: SymbolComparisonMemo,
): boolean {
  const comparisonStack: SymbolComparison[] = []
  const markChanged = (comparison: SymbolComparison): void => {
    if (comparison.state === false) return
    comparison.state = false
    for (const dependent of comparison.dependents) markChanged(dependent)
  }

  const compareNodes = (oldNode: ts.Node, newNode: ts.Node): boolean => {
    const oldIdentifiers = referencedIdentifiers(oldNode, tsModule)
    const newIdentifiers = referencedIdentifiers(newNode, tsModule)
    return (
      oldIdentifiers.length === newIdentifiers.length &&
      oldIdentifiers.every((oldIdentifier, index) => {
        const newIdentifier = newIdentifiers[index]
        if (!newIdentifier || oldIdentifier.text !== newIdentifier.text) {
          return false
        }
        const oldSymbol = oldChecker.getSymbolAtLocation(oldIdentifier)
        const newSymbol = newChecker.getSymbolAtLocation(newIdentifier)
        return (
          oldSymbol !== undefined &&
          newSymbol !== undefined &&
          compareSymbols(oldSymbol, newSymbol)
        )
      })
    )
  }

  const compareSymbols = (
    oldSymbol: ts.Symbol,
    newSymbol: ts.Symbol,
  ): boolean => {
    let comparisons = comparedSymbols.get(oldSymbol)
    const previous = comparisons?.get(newSymbol)
    if (previous !== undefined) {
      const dependent = comparisonStack.at(-1)
      if (dependent && dependent !== previous)
        previous.dependents.add(dependent)
      return previous.state === 'visiting' ? true : previous.state
    }
    if (!comparisons) {
      comparisons = new Map()
      comparedSymbols.set(oldSymbol, comparisons)
    }
    const comparison: SymbolComparison = {
      state: 'visiting',
      dependents: new Set(),
    }
    comparisons.set(newSymbol, comparison)
    const dependent = comparisonStack.at(-1)
    if (dependent) comparison.dependents.add(dependent)
    comparisonStack.push(comparison)
    const finish = (result: boolean) => {
      comparisonStack.pop()
      if (result) {
        if (comparison.state === 'visiting') comparison.state = true
      } else {
        markChanged(comparison)
      }
      return comparison.state === true
    }

    const oldIsModule = Boolean(oldSymbol.flags & tsModule.SymbolFlags.Module)
    const newIsModule = Boolean(newSymbol.flags & tsModule.SymbolFlags.Module)
    if (oldIsModule || newIsModule) {
      const declarationKeys = (symbol: ts.Symbol) =>
        (symbol.getDeclarations() ?? [])
          .map((declaration) => {
            const name = tsModule.getNameOfDeclaration(declaration)
            return `${declaration.kind}:${name?.getText() ?? ''}`
          })
          .sort()
      const oldDeclarations = declarationKeys(oldSymbol)
      const newDeclarations = declarationKeys(newSymbol)
      return finish(
        oldIsModule === newIsModule &&
          oldDeclarations.length > 0 &&
          oldDeclarations.length === newDeclarations.length &&
          oldDeclarations.every(
            (declaration, index) => declaration === newDeclarations[index],
          ),
      )
    }

    const withText = (symbol: ts.Symbol) =>
      (symbol.getDeclarations() ?? [])
        .map((declaration) => ({ declaration, text: declaration.getText() }))
        .sort((left, right) => left.text.localeCompare(right.text))
    const oldDeclarations = withText(oldSymbol)
    const newDeclarations = withText(newSymbol)
    if (
      !oldDeclarations.length ||
      oldDeclarations.length !== newDeclarations.length
    ) {
      return finish(false)
    }

    const sameDeclarations = oldDeclarations.every(
      ({ text }, index) => text === newDeclarations[index]?.text,
    )
    if (!sameDeclarations) {
      const oldRendering = symbolTypeRendering(oldSymbol, oldChecker, tsModule)
      const newRendering = symbolTypeRendering(newSymbol, newChecker, tsModule)
      if (oldRendering === undefined || oldRendering !== newRendering) {
        return finish(false)
      }
    }

    return finish(
      oldDeclarations.every(({ declaration }, index) => {
        const newDeclaration = newDeclarations[index]!.declaration
        if (
          declaration.getSourceFile() !== oldSource ||
          newDeclaration.getSourceFile() !== newSource
        ) {
          return true
        }
        return compareNodes(declaration, newDeclaration)
      }),
    )
  }

  return compareNodes(oldDefault, newDefault)
}

/** Prepares semantic default comparisons using at most one additional program. */
export function prepareTypeParameterDefaultComparisons(
  oldAnalysis: ModuleAnalysisWithTypes,
  newAnalysis: ModuleAnalysisWithTypes,
): void {
  const tsModule = programTypeScriptModules.get(newAnalysis.program)
  if (
    !tsModule ||
    tsModule !== programTypeScriptModules.get(oldAnalysis.program)
  ) {
    return
  }
  const oldSource = oldAnalysis.program.getSourceFile(oldAnalysis.filename)
  const newSource = newAnalysis.program.getSourceFile(newAnalysis.filename)
  if (!oldSource || !newSource) return

  const oldDeclarations = typeParameterDeclarations(oldSource, tsModule)
  const newDeclarations = typeParameterDeclarations(newSource, tsModule)
  const pending: DefaultComparison[] = []
  const seen = new Set<TypeParameterInfo>()
  const usedNames = new Set<string>()
  const rememberIdentifier = (node: ts.Node): void => {
    if (tsModule.isIdentifier(node)) usedNames.add(node.text)
    tsModule.forEachChild(node, rememberIdentifier)
  }
  rememberIdentifier(newSource)
  let probeIndex = 0

  for (const [path, oldNode] of oldAnalysis.nodes) {
    const newNode = newAnalysis.nodes.get(path)
    if (!newNode) continue
    const newByName = new Map(
      (newNode.typeInfo.typeParameters ?? []).map((parameter) => [
        parameter.name,
        parameter,
      ]),
    )
    for (const oldTypeParameter of oldNode.typeInfo.typeParameters ?? []) {
      const newTypeParameter = newByName.get(oldTypeParameter.name)
      if (
        !newTypeParameter ||
        seen.has(newTypeParameter) ||
        oldTypeParameter.default === undefined ||
        newTypeParameter.default === undefined ||
        oldTypeParameter.default === newTypeParameter.default
      ) {
        continue
      }
      seen.add(newTypeParameter)
      const oldDeclaration = oldDeclarations.get(
        oldTypeParameter.location.start.offset,
      )
      const newDeclaration = newDeclarations.get(
        newTypeParameter.location.start.offset,
      )
      if (!oldDeclaration?.default || !newDeclaration?.default) continue
      const oldRendering = renderedDefault(
        oldDeclaration,
        oldAnalysis.checker,
        tsModule,
      )
      const newRendering = renderedDefault(
        newDeclaration,
        newAnalysis.checker,
        tsModule,
      )
      if (oldRendering !== undefined && oldRendering === newRendering) {
        defaultComparisonResults.set(newTypeParameter, true)
        continue
      }

      let probeName = `__ApiExtractorToolsPreviousDefault${probeIndex++}`
      while (usedNames.has(probeName)) probeName += '_'
      usedNames.add(probeName)
      pending.push({
        oldTypeParameter,
        newTypeParameter,
        oldDeclaration,
        newDeclaration,
        probeName,
      })
    }
  }
  if (!pending.length) return

  const groups = new Map<
    number,
    {
      parameters: ts.NodeArray<ts.TypeParameterDeclaration>
      comparisons: DefaultComparison[]
    }
  >()
  for (const comparison of pending) {
    const parameters = (
      comparison.newDeclaration.parent as ts.Node & {
        typeParameters?: ts.NodeArray<ts.TypeParameterDeclaration>
      }
    ).typeParameters
    if (!parameters) continue
    const group = groups.get(parameters.end)
    if (group) group.comparisons.push(comparison)
    else groups.set(parameters.end, { parameters, comparisons: [comparison] })
  }
  const insertions = [...groups.entries()].map(
    ([offset, { parameters, comparisons }]) => ({
      offset,
      text: `${parameters.hasTrailingComma ? ' ' : ', '}${comparisons
        .map(
          ({ probeName, oldTypeParameter }) =>
            `${probeName} = ${oldTypeParameter.default!}`,
        )
        .join(', ')}`,
    }),
  )
  let sourceWithProbes = newSource.text
  for (const { offset, text } of [...insertions].sort(
    (left, right) => right.offset - left.offset,
  )) {
    sourceWithProbes =
      sourceWithProbes.slice(0, offset) + text + sourceWithProbes.slice(offset)
  }

  const sourceFiles = new Map(
    newAnalysis.program
      .getSourceFiles()
      .map((file) => [
        file.fileName,
        file === newSource ? sourceWithProbes : file.text,
      ]),
  )
  const compilerHost: ts.CompilerHost = {
    getSourceFile: (fileName, languageVersion) => {
      const source = sourceFiles.get(fileName)
      return source === undefined
        ? undefined
        : tsModule.createSourceFile(fileName, source, languageVersion)
    },
    getDefaultLibFileName: () =>
      tsModule.getDefaultLibFileName(newAnalysis.program.getCompilerOptions()),
    writeFile: () => {},
    getCurrentDirectory: () => '/',
    getCanonicalFileName: (fileName) => fileName,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
    fileExists: (fileName) => sourceFiles.has(fileName),
    readFile: (fileName) => sourceFiles.get(fileName),
    directoryExists: () => true,
    getDirectories: () => [],
  }

  try {
    const comparisonProgram = tsModule.createProgram(
      newAnalysis.program.getRootFileNames(),
      newAnalysis.program.getCompilerOptions(),
      compilerHost,
    )
    const comparisonSource = comparisonProgram.getSourceFile(newSource.fileName)
    if (!comparisonSource) return
    const checker = comparisonProgram.getTypeChecker()
    const declarations = typeParameterDeclarations(comparisonSource, tsModule)
    const probes = new Map<string, ts.TypeParameterDeclaration>()
    const comparedSymbols: SymbolComparisonMemo = new Map()
    for (const declaration of declarations.values()) {
      probes.set(declaration.name.text, declaration)
    }
    for (const comparison of pending) {
      const shift = insertions
        .filter(({ offset }) => offset < comparison.newDeclaration.getStart())
        .reduce((total, { text }) => total + text.length, 0)
      const currentDeclaration = declarations.get(
        comparison.newDeclaration.getStart() + shift,
      )
      const previousDeclaration = probes.get(comparison.probeName)
      if (!currentDeclaration?.default || !previousDeclaration?.default) {
        defaultComparisonResults.set(comparison.newTypeParameter, undefined)
        continue
      }
      if (
        !referencedDeclarationsUnchanged(
          comparison.oldDeclaration.default!,
          previousDeclaration.default,
          oldAnalysis.checker,
          checker,
          oldSource,
          comparisonSource,
          tsModule,
          comparedSymbols,
        ) ||
        referencedIdentifiers(currentDeclaration.default, tsModule).some(
          (identifier) => checker.getSymbolAtLocation(identifier) === undefined,
        )
      ) {
        defaultComparisonResults.set(comparison.newTypeParameter, undefined)
        continue
      }

      const currentType = checker.getTypeFromTypeNode(
        currentDeclaration.default,
      )
      const previousType = checker.getTypeFromTypeNode(
        previousDeclaration.default,
      )
      defaultComparisonResults.set(
        comparison.newTypeParameter,
        checker.isTypeAssignableTo(currentType, previousType) &&
          checker.isTypeAssignableTo(previousType, currentType),
      )
    }
  } catch {
    for (const { newTypeParameter } of pending) {
      defaultComparisonResults.set(newTypeParameter, undefined)
    }
  }
}

/** Returns a prepared semantic comparison for a type parameter default. */
export function typeParameterDefaultsEquivalent(
  typeParameter: TypeParameterInfo,
): boolean | undefined {
  return defaultComparisonResults.get(typeParameter)
}

function prepareEffectiveVariances(
  analysis: ModuleAnalysisWithTypes,
  comparisons: VarianceComparison[],
  tsModule: typeof ts,
): void {
  if (!comparisons.length) return

  const probeFilename = '__api-extractor-tools-variance-probes.ts'
  const modulePath = analysis.filename
    .replace(/\\/g, '/')
    .replace(/^(?!\.)/, './')
    .replace(/(?:\.d)?\.[cm]?ts$/i, '')
  const probeSource = `import type * as Public from ${JSON.stringify(modulePath)};\n${comparisons
    .flatMap(({ node, typeParameterIndex }, probeIndex) => {
      const argumentsFor = (type: string) =>
        node.typeInfo
          .typeParameters!.map((_, index) =>
            index === typeParameterIndex ? type : 'any',
          )
          .join(', ')
      return [
        `type __ApiExtractorToolsVarianceNarrow${probeIndex} = Public.${node.path}<${argumentsFor('"a"')}>;`,
        `type __ApiExtractorToolsVarianceWide${probeIndex} = Public.${node.path}<${argumentsFor('string')}>;`,
      ]
    })
    .join('\n')}`
  const sourceFiles = new Map(
    analysis.program
      .getSourceFiles()
      .map((sourceFile) => [sourceFile.fileName, sourceFile.text]),
  )
  sourceFiles.set(probeFilename, probeSource)
  const compilerHost: ts.CompilerHost = {
    getSourceFile: (fileName, languageVersion) => {
      const source = sourceFiles.get(fileName)
      return source === undefined
        ? undefined
        : tsModule.createSourceFile(fileName, source, languageVersion)
    },
    getDefaultLibFileName: () =>
      tsModule.getDefaultLibFileName(analysis.program.getCompilerOptions()),
    writeFile: () => {},
    getCurrentDirectory: () => '/',
    getCanonicalFileName: (fileName) => fileName,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
    fileExists: (fileName) => sourceFiles.has(fileName),
    readFile: (fileName) => sourceFiles.get(fileName),
    directoryExists: () => true,
    getDirectories: () => [],
  }

  try {
    const program = tsModule.createProgram(
      [...analysis.program.getRootFileNames(), probeFilename],
      analysis.program.getCompilerOptions(),
      compilerHost,
    )
    const probeFile = program.getSourceFile(probeFilename)
    if (!probeFile) return
    const checker = program.getTypeChecker()
    const aliases = new Map<string, ts.TypeAliasDeclaration>()
    for (const statement of probeFile.statements) {
      if (tsModule.isTypeAliasDeclaration(statement)) {
        aliases.set(statement.name.text, statement)
      }
    }
    for (const [
      probeIndex,
      { node, typeParameterIndex },
    ] of comparisons.entries()) {
      const narrowDeclaration = aliases.get(
        `__ApiExtractorToolsVarianceNarrow${probeIndex}`,
      )
      const wideDeclaration = aliases.get(
        `__ApiExtractorToolsVarianceWide${probeIndex}`,
      )
      if (!narrowDeclaration || !wideDeclaration) continue
      const narrow = checker.getTypeFromTypeNode(narrowDeclaration.type)
      const wide = checker.getTypeFromTypeNode(wideDeclaration.type)
      if (
        narrow.flags & tsModule.TypeFlags.Any ||
        wide.flags & tsModule.TypeFlags.Any
      ) {
        continue
      }
      const narrowToWide = checker.isTypeAssignableTo(narrow, wide)
      const wideToNarrow = checker.isTypeAssignableTo(wide, narrow)
      node.typeInfo.typeParameters![typeParameterIndex]!.effectiveVariance =
        narrowToWide
          ? wideToNarrow
            ? 'bivariant'
            : 'out'
          : wideToNarrow
            ? 'in'
            : 'in-out'
    }
  } catch {
    // Leave the effective variance unset when a probe cannot be resolved.
  }
}

/** Prepares variance comparisons only where an annotation changed. */
export function prepareTypeParameterVarianceComparisons(
  oldAnalysis: ModuleAnalysisWithTypes,
  newAnalysis: ModuleAnalysisWithTypes,
): void {
  const tsModule = programTypeScriptModules.get(newAnalysis.program)
  if (
    !tsModule ||
    tsModule !== programTypeScriptModules.get(oldAnalysis.program)
  ) {
    return
  }
  const oldComparisons: VarianceComparison[] = []
  const newComparisons: VarianceComparison[] = []
  for (const [path, oldNode] of oldAnalysis.nodes) {
    const newNode = newAnalysis.nodes.get(path)
    if (!newNode) continue
    if (
      !['interface', 'type-alias', 'class'].includes(oldNode.kind) ||
      oldNode.kind !== newNode.kind ||
      !/^(?:[A-Za-z_$][\w$]*)(?:\.[A-Za-z_$][\w$]*)*$/.test(path)
    ) {
      continue
    }
    const newParameters = newNode.typeInfo.typeParameters ?? []
    for (const [oldIndex, oldParameter] of (
      oldNode.typeInfo.typeParameters ?? []
    ).entries()) {
      const newIndex = newParameters.findIndex(
        ({ name }) => name === oldParameter.name,
      )
      if (newIndex < 0) continue
      const newParameter = newParameters[newIndex]!
      if (oldParameter.variance === newParameter.variance) continue
      if (
        oldParameter.variance === undefined &&
        (newParameter.variance === 'in' || newParameter.variance === 'out')
      ) {
        continue
      }
      if (oldParameter.variance) {
        oldParameter.effectiveVariance = oldParameter.variance
      } else {
        oldComparisons.push({ node: oldNode, typeParameterIndex: oldIndex })
      }
      if (newParameter.variance) {
        newParameter.effectiveVariance = newParameter.variance
      } else {
        newComparisons.push({ node: newNode, typeParameterIndex: newIndex })
      }
    }
  }
  prepareEffectiveVariances(oldAnalysis, oldComparisons, tsModule)
  prepareEffectiveVariances(newAnalysis, newComparisons, tsModule)
}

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
      if (node.astNode) rememberSourceTokens(node.astNode, sourceTokens)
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
  programTypeScriptModules.set(program, tsModule)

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
  }

  return {
    ...basicAnalysis,
    program,
    checker,
    symbols,
  }
}
