/** Resolves effective declaration exports and their reachable original symbols. */
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as ts from 'typescript'

/** A workspace package whose entry is a built declaration file. @internal */
interface GraphPackage {
  name: string
  directory: string
  entry: string
}

/** An exported binding and the declarations it can reach. @internal */
interface ExportGraph {
  name: string
  symbol: ts.Symbol
  origin: ts.Symbol
  declaration?: ts.Declaration
  reachable: ReadonlySet<ts.Symbol>
  edges: ReadonlyMap<ts.Symbol, ReadonlySet<ts.Symbol>>
}

/** Shared type checker for declaration files; it never emits or loads source code. @internal */
export class DeclarationGraph {
  readonly checker: ts.TypeChecker
  private readonly program: ts.Program
  private readonly owners = new Map<string, string | undefined>()
  private readonly symbolEdges = new Map<ts.Symbol, Set<ts.Symbol>>()
  private readonly packageDirectories: { name: string; directory: string }[]

  constructor(
    packages: readonly GraphPackage[],
    extraEntries: readonly string[] = [],
  ) {
    const paths: Record<string, string[]> = {}
    for (const pkg of packages) {
      paths[pkg.name] = [pkg.entry]
      paths[`${pkg.name}/*`] = [path.join(pkg.directory, '*')]
    }
    const options: ts.CompilerOptions = {
      noEmit: true,
      skipLibCheck: false,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      moduleResolution: ts.ModuleResolutionKind.Node10,
      baseUrl: process.cwd(),
      paths,
    }
    const host = ts.createCompilerHost(options)
    const fileExists = host.fileExists.bind(host)
    host.fileExists = (filename) => {
      if (
        /\.(?:[cm]?tsx?|[cm]?jsx?)$/i.test(filename) &&
        !/\.d\.[cm]?ts$/i.test(filename)
      )
        return false
      return fileExists(filename)
    }
    this.program = ts.createProgram(
      [...packages.map((pkg) => pkg.entry), ...extraEntries],
      options,
      host,
    )
    this.checker = this.program.getTypeChecker()
    this.packageDirectories = packages
      .map((pkg) => ({
        name: pkg.name,
        directory: fs.realpathSync(pkg.directory),
      }))
      .sort((a, b) => b.directory.length - a.directory.length)
  }

  /** Finds the workspace package that owns a declaration. */
  owner(declaration: ts.Declaration): string | undefined {
    const source = declaration.getSourceFile().fileName
    if (this.owners.has(source)) return this.owners.get(source)
    const filename = fs.realpathSync(source)
    const owner = this.packageDirectories.find((pkg) => {
      const relative = path.relative(pkg.directory, filename)
      return (
        relative !== '..' &&
        !relative.startsWith(`..${path.sep}`) &&
        !path.isAbsolute(relative) &&
        !relative.split(path.sep).includes('node_modules')
      )
    })?.name
    this.owners.set(source, owner)
    return owner
  }

  /** Follows aliases to their declaration-bearing symbol. */
  origin(symbol: ts.Symbol): ts.Symbol {
    return symbol.flags & ts.SymbolFlags.Alias
      ? this.checker.getAliasedSymbol(symbol)
      : symbol
  }

  /** Returns syntax diagnostics for a built declaration entry. */
  diagnostics(packageName: string): readonly ts.Diagnostic[] {
    return this.program
      .getSourceFiles()
      .filter(
        (file) => file.isDeclarationFile && this.owner(file) === packageName,
      )
      .flatMap((file) => [...this.program.getSyntacticDiagnostics(file)])
  }

  /** Computes direct symbol edges once for the entire declaration graph. */
  private dependencies(symbol: ts.Symbol): Set<ts.Symbol> {
    const cached = this.symbolEdges.get(symbol)
    if (cached) return cached
    const dependencies = new Set<ts.Symbol>()
    this.symbolEdges.set(symbol, dependencies)
    for (const declaration of symbol.declarations ?? []) {
      if (!this.owner(declaration)) continue
      const visit = (node: ts.Node): void => {
        // Preserve the declaration that carries an edge. Descending through
        // a nested declaration here would also attribute its references to
        // every enclosing namespace or type.
        if (
          ts.isModuleDeclaration(node) ||
          ts.isFunctionDeclaration(node) ||
          ts.isClassDeclaration(node) ||
          ts.isInterfaceDeclaration(node) ||
          ts.isTypeAliasDeclaration(node) ||
          ts.isVariableDeclaration(node)
        ) {
          const name = ts.getNameOfDeclaration(node)
          const nested = name && this.checker.getSymbolAtLocation(name)
          if (nested) {
            const target = this.origin(nested)
            if (target !== symbol) dependencies.add(target)
            return
          }
        }
        if (
          ts.isPropertySignature(node) ||
          ts.isMethodSignature(node) ||
          ts.isPropertyDeclaration(node) ||
          ts.isMethodDeclaration(node) ||
          ts.isGetAccessorDeclaration(node) ||
          ts.isSetAccessorDeclaration(node)
        ) {
          const member = this.checker.getSymbolAtLocation(node.name)
          if (member) {
            const target = this.origin(member)
            if (target !== symbol) dependencies.add(target)
            return
          }
        }
        if (
          ts.isIdentifier(node) ||
          ts.isPropertyAccessExpression(node) ||
          ts.isQualifiedName(node)
        ) {
          const referenced = this.checker.getSymbolAtLocation(node)
          if (referenced) {
            const target = this.origin(referenced)
            if (target !== symbol) dependencies.add(target)
          }
        }
        ts.forEachChild(node, visit)
      }
      ts.forEachChild(declaration, visit)
      if (symbol.flags & ts.SymbolFlags.Module) {
        for (const member of this.checker.getExportsOfModule(symbol))
          dependencies.add(this.origin(member))
      }
    }
    return dependencies
  }

  /** Returns semantic diagnostics for a built entry without emitting files. */
  semanticDiagnostics(packageName: string): readonly ts.Diagnostic[] {
    return this.program
      .getSourceFiles()
      .filter(
        (file) => file.isDeclarationFile && this.owner(file) === packageName,
      )
      .flatMap((file) => [...this.program.getSemanticDiagnostics(file)])
  }

  /** Returns effective exports and declarations reachable from each export. */
  exports(entry: string): ExportGraph[] {
    const file = this.program.getSourceFile(entry)
    if (!file) return []
    const module = this.checker.getSymbolAtLocation(file)
    if (!module) return []
    return this.checker.getExportsOfModule(module).map((symbol) => {
      const origin = this.origin(symbol)
      const reachable = new Set<ts.Symbol>()
      const edges = new Map<ts.Symbol, Set<ts.Symbol>>()
      const visitSymbol = (current: ts.Symbol): void => {
        const resolved = this.origin(current)
        if (reachable.has(resolved)) return
        reachable.add(resolved)
        const children = this.dependencies(resolved)
        edges.set(resolved, children)
        for (const child of children) visitSymbol(child)
      }
      visitSymbol(origin)
      return {
        name: symbol.name,
        symbol,
        origin,
        declaration: symbol.declarations?.[0],
        reachable,
        edges,
      }
    })
  }
  /** Traverses local and bundled declarations, stopping at external package boundaries. */
  exposedReferences(
    binding: ExportGraph,
    packageName: string,
    bundled: ReadonlySet<string>,
  ): { symbol: ts.Symbol; source: ts.Symbol }[] {
    const seen = new Map<ts.Symbol, Set<ts.Symbol>>()
    const references: { symbol: ts.Symbol; source: ts.Symbol }[] = []
    const visit = (symbol: ts.Symbol, source: ts.Symbol): void => {
      const owner = symbol.declarations
        ?.map((declaration) => this.owner(declaration))
        .find((name) => name !== undefined)
      const carrier = owner === packageName ? symbol : source
      const carriers = seen.get(symbol) ?? new Set<ts.Symbol>()
      if (carriers.has(carrier)) return
      carriers.add(carrier)
      seen.set(symbol, carriers)
      references.push({ symbol, source: carrier })
      if (
        owner &&
        owner !== packageName &&
        !bundled.has(owner) &&
        !symbol.declarations?.some(ts.isSourceFile)
      )
        return
      for (const child of binding.edges.get(symbol) ?? []) visit(child, carrier)
    }
    visit(binding.origin, binding.origin)
    return references
  }
}

/** Whether a declaration carries nominal TypeScript identity. @internal */
export function isNominal(declaration: ts.Declaration): boolean {
  if (ts.isClassDeclaration(declaration)) {
    return declaration.members.some(
      (member) =>
        (member.name !== undefined && ts.isPrivateIdentifier(member.name)) ||
        (ts.canHaveModifiers(member) &&
          (ts
            .getModifiers(member)
            ?.some(
              (modifier) =>
                modifier.kind === ts.SyntaxKind.PrivateKeyword ||
                modifier.kind === ts.SyntaxKind.ProtectedKeyword,
            ) ??
            false)),
    )
  }
  return (
    (ts.isVariableDeclaration(declaration) ||
      ts.isPropertyDeclaration(declaration) ||
      ts.isPropertySignature(declaration)) &&
    declaration.type !== undefined &&
    ts.isTypeOperatorNode(declaration.type) &&
    declaration.type.operator === ts.SyntaxKind.UniqueKeyword
  )
}
