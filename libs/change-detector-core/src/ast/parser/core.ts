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
import {
  addDeclaration,
  finalizeOverloads,
  processStatement,
  type ResolvedComputedName,
  type InsertDeclaration,
} from './declaration-extraction.js'
import {
  exportPath,
  memberDisplayPath,
  rememberSourceTokens,
} from './source-location.js'
import {
  bindDeclarationIdentity,
  bindDeclarations,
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

const defaultComparisonResults = new WeakMap<
  TypeParameterInfo,
  boolean | undefined
>()
const defaultIdentityResults = new WeakMap<
  TypeParameterInfo,
  boolean | undefined
>()
const programTypeScriptModules = new WeakMap<ts.Program, typeof ts>()

interface DefaultComparison {
  newTypeParameter: TypeParameterInfo
  oldRendering: RenderedType
  oldProbeText: string
  fallbackProbeName?: string
  fallbackProbeText?: string
  newDeclaration: ts.TypeParameterDeclaration
  probeName: string
}

interface VarianceComparison {
  node: AnalyzableNode
  typeParameterIndex: number
}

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

interface RenderedType {
  type: ts.Type
  parts?: readonly (string | RenderedType)[] | null
  work: number
  complete?: boolean
}

const maxRenderingWork = 16_384
const maxRenderingDepth = 384
const maxActiveInstantiations = 4

/** Renders each type as a shared node, with edges to its resolved member types. */
function resolvedTypeRenderer(
  checker: ts.TypeChecker,
  source: ts.SourceFile,
  tsModule: typeof ts,
): (type: ts.Type) => RenderedType | undefined {
  const printer = tsModule.createPrinter()
  const flags =
    tsModule.NodeBuilderFlags.NoTruncation |
    tsModule.NodeBuilderFlags.InTypeAlias |
    tsModule.NodeBuilderFlags.UseFullyQualifiedType
  const cache = new WeakMap<ts.Type, RenderedType>()
  const rejectedRoots = new WeakSet<ts.Type>()
  const entryFor = (type: ts.Type): RenderedType => {
    const cached = cache.get(type)
    if (cached) return cached
    const entry = { type, work: 0 }
    cache.set(type, entry)
    return entry
  }

  const renderParts = (entry: RenderedType): boolean => {
    if (entry.parts !== undefined) return entry.parts !== null
    entry.parts = null
    const { type } = entry
    if (type.flags & tsModule.TypeFlags.Any && type !== checker.getAnyType()) {
      return false
    }

    const parts: (string | RenderedType)[] = []
    const spend = (work: number) => (entry.work += work) <= maxRenderingWork
    const members =
      type.flags & tsModule.TypeFlags.Object ? type.getProperties() : []
    if (!spend(members.length)) return false
    const render = (node: ts.Node | undefined): boolean => {
      if (!node) return false
      const text = printer.printNode(
        tsModule.EmitHint.Unspecified,
        node,
        source,
      )
      // The compiler can emit elision comments even with NoTruncation.
      if (
        !spend(1 + Math.ceil(text.length / 32)) ||
        /\/\*\s*(?:unresolved|elided|\.\.\. \d+ more elided \.\.\.)\s*\*\//.test(
          text,
        )
      )
        return false
      parts.push(text)
      return true
    }
    if (!render(checker.typeToTypeNode(type, undefined, flags))) return false
    if (type.isUnionOrIntersection()) {
      if (!spend(type.types.length)) return false
      for (const constituent of type.types) parts.push(entryFor(constituent))
    } else if (type.flags & tsModule.TypeFlags.Object) {
      for (const member of members) {
        const declaration = member.valueDeclaration ?? member.declarations?.[0]
        const memberKind = declaration
          ? tsModule.isMethodDeclaration(declaration) ||
            tsModule.isMethodSignature(declaration)
            ? 'method'
            : tsModule.isPropertyDeclaration(declaration) ||
                tsModule.isPropertySignature(declaration)
              ? 'property'
              : String(declaration.kind)
          : undefined
        parts.push(
          JSON.stringify([
            member.getName(),
            member.flags & tsModule.SymbolFlags.Optional,
            declaration && tsModule.getCombinedModifierFlags(declaration),
            memberKind,
          ]),
          entryFor(checker.getTypeOfSymbol(member)),
        )
      }
      for (const index of checker.getIndexInfosOfType(type)) {
        if (!spend(3)) return false
        parts.push(
          String(index.isReadonly),
          entryFor(index.keyType),
          entryFor(index.type),
        )
      }
      for (const kind of [
        tsModule.SignatureKind.Call,
        tsModule.SignatureKind.Construct,
      ]) {
        const nodeKind =
          kind === tsModule.SignatureKind.Call
            ? tsModule.SyntaxKind.CallSignature
            : tsModule.SyntaxKind.ConstructSignature
        for (const signature of checker.getSignaturesOfType(type, kind)) {
          const parameters = signature.getParameters()
          if (
            !spend(parameters.length + 1) ||
            !render(
              checker.signatureToSignatureDeclaration(
                signature,
                nodeKind,
                undefined,
                flags,
              ),
            )
          )
            return false
          for (const parameter of parameters)
            parts.push(entryFor(checker.getTypeOfSymbol(parameter)))
          parts.push(entryFor(signature.getReturnType()))
        }
      }
    }
    entry.parts = parts
    return true
  }

  return (type) => {
    const root = entryFor(type)
    if (root.complete) return root
    if (rejectedRoots.has(type)) return undefined

    let remaining = maxRenderingWork
    const spend = (work = 1) => (remaining -= work) >= 0
    const visited = new Set<RenderedType>()
    const activeSymbols = new Map<ts.Symbol, number>()
    const visit = (entry: RenderedType, depth: number): boolean => {
      if (!spend()) return false
      if (entry.complete || visited.has(entry)) return true
      if (depth >= maxRenderingDepth) return false

      // A growing recursive type can have a fresh Type at every step.
      const symbol = entry.type.getSymbol()
      const active = symbol ? (activeSymbols.get(symbol) ?? 0) : 0
      if (
        active >= maxActiveInstantiations ||
        !renderParts(entry) ||
        !spend(entry.work)
      )
        return false
      if (symbol) activeSymbols.set(symbol, active + 1)
      visited.add(entry)
      const complete = entry.parts!.every(
        (part) => typeof part === 'string' || visit(part, depth + 1),
      )
      if (symbol) {
        if (active === 0) activeSymbols.delete(symbol)
        else activeSymbols.set(symbol, active)
      }
      return complete
    }

    try {
      if (visit(root, 0)) {
        // Publish completeness together so a cycle cannot cache a partial rendering.
        for (const entry of visited) entry.complete = true
        return root
      }
    } catch {
      // Incomplete renderings cannot establish that a copied type is stable.
    }
    rejectedRoots.add(type)
    return undefined
  }
}

/** Compares complete renderings and reuses matching subgraphs across probes. */
function renderingComparator(tsModule: typeof ts) {
  const matched = new WeakMap<RenderedType, WeakSet<RenderedType>>()
  return (
    left: RenderedType,
    right: RenderedType,
    ignoreRootSyntax = false,
  ): boolean | undefined => {
    const visited = new Map<RenderedType, Set<RenderedType>>()
    const pending: [RenderedType, RenderedType, boolean][] = [
      [left, right, true],
    ]
    let remaining = maxRenderingWork
    while (pending.length) {
      const [a, b, root] = pending.pop()!
      if (
        a === b ||
        (!ignoreRootSyntax && matched.get(a)?.has(b)) ||
        visited.get(a)?.has(b)
      )
        continue
      const aParts = a.parts!
      const bParts = b.parts!
      if (aParts.length !== bParts.length) return false
      if ((remaining -= aParts.length + 1) < 0) return undefined

      let partners = visited.get(a)
      if (!partners) visited.set(a, (partners = new Set()))
      partners.add(b)
      const firstIndex =
        root &&
        ignoreRootSyntax &&
        aParts.length > 1 &&
        bParts.length > 1 &&
        a.type.flags & tsModule.TypeFlags.Object &&
        b.type.flags & tsModule.TypeFlags.Object
          ? 1
          : 0
      for (let index = firstIndex; index < aParts.length; index++) {
        const part = aParts[index]!
        const other = bParts[index]!
        if (typeof part === 'string' || typeof other === 'string') {
          if (part !== other) return false
        } else {
          pending.push([part, other, false])
        }
      }
    }

    // Pairs reached through back edges are only proven after all edges match.
    if (!ignoreRootSyntax) {
      for (const [entry, partners] of visited) {
        let confirmed = matched.get(entry)
        if (!confirmed) matched.set(entry, (confirmed = new WeakSet()))
        for (const partner of partners) confirmed.add(partner)
      }
    }
    return true
  }
}

/**
 * Prepares semantic default comparisons using at most one additional program.
 * @internal
 */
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
  const renderOld = resolvedTypeRenderer(
    oldAnalysis.checker,
    oldSource,
    tsModule,
  )
  const renderNew = resolvedTypeRenderer(
    newAnalysis.checker,
    newSource,
    tsModule,
  )
  const renderingsMatch = renderingComparator(tsModule)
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
      defaultComparisonResults.delete(newTypeParameter)
      defaultIdentityResults.delete(newTypeParameter)
      const oldDeclaration = oldDeclarations.get(
        oldTypeParameter.location.start.offset,
      )
      const newDeclaration = newDeclarations.get(
        newTypeParameter.location.start.offset,
      )
      if (!oldDeclaration?.default || !newDeclaration?.default) continue
      const oldType = oldAnalysis.checker.getTypeFromTypeNode(
        oldDeclaration.default,
      )
      const oldRendering = renderOld(oldType)
      if (oldRendering === undefined) continue
      const oldProbeText = formatAliasType(
        oldType,
        oldAnalysis.checker,
        tsModule,
        oldTypeParameter.default,
      )
      const newRendering = renderNew(
        newAnalysis.checker.getTypeFromTypeNode(newDeclaration.default),
      )
      if (
        oldRendering !== undefined &&
        newRendering !== undefined &&
        renderingsMatch(oldRendering, newRendering) === true
      ) {
        defaultComparisonResults.set(newTypeParameter, true)
        defaultIdentityResults.set(newTypeParameter, true)
        continue
      }

      let probeName = `__ApiExtractorToolsPreviousDefault${probeIndex++}`
      while (usedNames.has(probeName)) probeName += '_'
      usedNames.add(probeName)
      let fallbackProbeName: string | undefined
      const fallbackProbeText = oldTypeParameter.default
      if (fallbackProbeText !== oldProbeText) {
        fallbackProbeName = `${probeName}Spelling`
        while (usedNames.has(fallbackProbeName)) fallbackProbeName += '_'
        usedNames.add(fallbackProbeName)
      }
      pending.push({
        newTypeParameter,
        oldRendering,
        oldProbeText,
        fallbackProbeName,
        fallbackProbeText:
          fallbackProbeName === undefined ? undefined : fallbackProbeText,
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
        .flatMap(
          ({
            probeName,
            oldProbeText,
            fallbackProbeName,
            fallbackProbeText,
          }) => [
            `${probeName} = ${oldProbeText}`,
            ...(fallbackProbeName && fallbackProbeText
              ? [`${fallbackProbeName} = ${fallbackProbeText}`]
              : []),
          ],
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
    const renderProbe = resolvedTypeRenderer(
      checker,
      comparisonSource,
      tsModule,
    )
    const declarations = typeParameterDeclarations(comparisonSource, tsModule)
    const probes = new Map<string, ts.TypeParameterDeclaration>()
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
      const fallbackDeclaration = comparison.fallbackProbeName
        ? probes.get(comparison.fallbackProbeName)
        : undefined
      if (!currentDeclaration?.default || !previousDeclaration?.default) {
        defaultComparisonResults.set(comparison.newTypeParameter, undefined)
        defaultIdentityResults.set(comparison.newTypeParameter, undefined)
        continue
      }
      const currentType = checker.getTypeFromTypeNode(
        currentDeclaration.default,
      )
      const candidates = [previousDeclaration, fallbackDeclaration].flatMap(
        (declaration) => {
          if (!declaration?.default) return []
          const type = checker.getTypeFromTypeNode(declaration.default)
          const rendering = renderProbe(type)
          return rendering ? [{ type, rendering }] : []
        },
      )
      const currentRendering = renderProbe(currentType)
      const preserved = candidates.find(
        ({ rendering }) =>
          renderingsMatch(comparison.oldRendering, rendering) === true ||
          renderingsMatch(comparison.oldRendering, rendering, true) === true,
      )
      if (!currentRendering || !preserved) {
        defaultComparisonResults.set(comparison.newTypeParameter, undefined)
        defaultIdentityResults.set(comparison.newTypeParameter, undefined)
        continue
      }
      defaultIdentityResults.set(
        comparison.newTypeParameter,
        renderingsMatch(preserved.rendering, currentRendering, true),
      )
      defaultComparisonResults.set(
        comparison.newTypeParameter,
        checker.isTypeAssignableTo(currentType, preserved.type) &&
          checker.isTypeAssignableTo(preserved.type, currentType),
      )
    }
  } catch {
    for (const { newTypeParameter } of pending) {
      defaultComparisonResults.set(newTypeParameter, undefined)
      defaultIdentityResults.set(newTypeParameter, undefined)
    }
  }
}

/**
 * Returns a prepared semantic comparison for a type parameter default.
 * @internal
 */
export function typeParameterDefaultsEquivalent(
  typeParameter: TypeParameterInfo,
): boolean | undefined {
  return defaultComparisonResults.get(typeParameter)
}

/**
 * Returns whether a prepared type parameter default is rendering-identical.
 * @internal
 */
export function typeParameterDefaultsIdentical(
  typeParameter: TypeParameterInfo,
): boolean | undefined {
  return defaultIdentityResults.get(typeParameter)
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

/**
 * Prepares variance comparisons only where an annotation changed.
 * @internal
 */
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
  return indexModule(parseDeclarations(source, options))
}

function parseDeclarations(
  source: string,
  options: ParseOptions,
  insert?: InsertDeclaration,
  computedNames?: ReadonlyMap<number, ResolvedComputedName>,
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
        false,
        computedNames,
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
    finalizeOverloads(node)
    for (const child of node.children.values()) {
      nodes.set(memberDisplayPath(child), child)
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
      : parent +
        (node.parent ? node.path.slice(node.parent.length) : `.${name}`)) +
    localPathSuffix(node)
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
  programTypeScriptModules.set(program, tsModule)

  const checker = program.getTypeChecker()
  const sourceFile = program.getSourceFile(filename)
  const moduleSymbol = sourceFile && checker.getSymbolAtLocation(sourceFile)
  const moduleQualifier =
    moduleSymbol && `${checker.getFullyQualifiedName(moduleSymbol)}.`
  const computedNames = new Map<number, ResolvedComputedName>()
  const uniqueSymbols = new Map<ts.Symbol, ResolvedComputedName>()
  function collectComputedNames(node: ts.Node): void {
    if (tsModule.isComputedPropertyName(node)) {
      const type = checker.getTypeAtLocation(node.expression)
      const offset = node.expression.getStart(sourceFile)
      if (type.isStringLiteral() || type.isNumberLiteral()) {
        computedNames.set(offset, { name: String(type.value) })
      } else if (type.flags & tsModule.TypeFlags.UniqueESSymbol) {
        const symbol = type.getSymbol()
        if (symbol?.getDeclarations()?.length) {
          let resolved = uniqueSymbols.get(symbol)
          if (!resolved) {
            // The checker assigns symbol IDs per program. Use the declaration's qualified name across versions.
            const qualifiedName = checker.getFullyQualifiedName(symbol)
            const local =
              moduleQualifier &&
              qualifiedName.startsWith(moduleQualifier) &&
              symbol
                .getDeclarations()
                ?.some(
                  (declaration) => declaration.getSourceFile() === sourceFile,
                )
            const name = local
              ? qualifiedName.slice(moduleQualifier.length)
              : qualifiedName
            resolved = { name, symbol: JSON.stringify([Boolean(local), name]) }
            uniqueSymbols.set(symbol, resolved)
          }
          computedNames.set(offset, resolved)
        }
      }
    }
    tsModule.forEachChild(node, collectComputedNames)
  }
  if (sourceFile && source.includes('[')) collectComputedNames(sourceFile)
  const symbols = new Map<string, ts.Symbol>()
  // Keep each namespace block intact until the checker identifies its declarations.
  const basicAnalysis = parseDeclarations(
    source,
    options,
    sourceFile
      ? (nodes, node) => {
          if (node.kind === 'namespace') nodes.set(String(nodes.size), node)
          else addDeclaration(nodes, node)
        }
      : undefined,
    computedNames,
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
