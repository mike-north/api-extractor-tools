/** Reads nominal declarations from rollups; names only confirm possible emission, not origin. */
import * as ts from 'typescript'
import * as path from 'node:path'
import type { ExtractorConfig } from '@microsoft/api-extractor'
import { isNominal } from './declaration-graph'

/** A stable structural description used to reject incompatible rollup matches. @internal */
export function nominalShape(declaration: ts.Declaration): string {
  if (ts.isClassDeclaration(declaration)) {
    return JSON.stringify({
      kind: 'class',
      members: declaration.members.map((member) => ({
        kind: member.kind,
        name: member.name?.getText(),
        modifiers: ts.canHaveModifiers(member)
          ? (ts.getModifiers(member) ?? [])
              .map((modifier) => modifier.kind)
              .filter((kind) => kind !== ts.SyntaxKind.DeclareKeyword)
          : [],
        text: member.getText().replace(/\s+/g, '').replace(/;$/, ''),
      })),
    })
  }
  if (
    ts.isVariableDeclaration(declaration) ||
    ts.isPropertyDeclaration(declaration) ||
    ts.isPropertySignature(declaration)
  )
    return `${ts.SyntaxKind[declaration.kind]}:${declaration.type?.getText().replace(/\s+/g, '') ?? ''}`
  return ''
}

/** Finds nominal output declarations with their enclosing names and shapes. @internal */
export function nominalDeclarations(
  filename: string,
  source: string,
): { name: string; qualified: string; shape: string }[] {
  const result: { name: string; qualified: string; shape: string }[] = []
  const file = ts.createSourceFile(
    filename,
    source,
    ts.ScriptTarget.Latest,
    true,
  )
  const visit = (node: ts.Node, parents: string[]): void => {
    if (
      ts.isClassDeclaration(node) ||
      ts.isVariableDeclaration(node) ||
      ts.isPropertyDeclaration(node) ||
      ts.isPropertySignature(node)
    ) {
      const name = ts.getNameOfDeclaration(node)
      if (name && ts.isIdentifier(name) && isNominal(node))
        result.push({
          name: name.text,
          qualified: [...parents, name.text].join('.'),
          shape: nominalShape(node),
        })
    }
    if (ts.isModuleDeclaration(node) && ts.isIdentifier(node.name))
      parents = [...parents, node.name.text]
    ts.forEachChild(node, (child) => {
      visit(child, parents)
    })
  }
  visit(file, [])
  return result
}

/** Collects nominal declaration names at every nesting level. @internal */
export function nominalNames(
  filename: string,
  source: string,
): ReadonlySet<string> {
  const names = new Set<string>()
  const file = ts.createSourceFile(
    filename,
    source,
    ts.ScriptTarget.Latest,
    true,
  )
  const visit = (node: ts.Node): void => {
    if (
      (ts.isClassDeclaration(node) ||
        ts.isVariableDeclaration(node) ||
        ts.isPropertyDeclaration(node) ||
        ts.isPropertySignature(node)) &&
      isNominal(node)
    ) {
      const name = ts.getNameOfDeclaration(node)
      if (
        name &&
        (ts.isIdentifier(name) ||
          ts.isPrivateIdentifier(name) ||
          ts.isStringLiteral(name))
      )
        names.add(name.text)
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return names
}

/** Selects the configured rollup exposed by the manifest when it is identifiable. @internal */
export function publishedRollup(config: ExtractorConfig): string {
  const outputs = [
    config.untrimmedFilePath,
    config.publicTrimmedFilePath,
    config.betaTrimmedFilePath,
    config.alphaTrimmedFilePath,
  ].filter(Boolean)
  const types = config.packageJson?.types ?? config.packageJson?.typings
  if (typeof types === 'string') {
    const published = path.resolve(config.projectFolder, types)
    if (outputs.includes(published)) return published
  }
  return (
    config.untrimmedFilePath ||
    config.publicTrimmedFilePath ||
    config.betaTrimmedFilePath ||
    config.alphaTrimmedFilePath
  )
}

/** Checks whether a declaration rollup still imports a sibling by name. @internal */
export function importsPackage(
  filename: string,
  source: string,
  packageName: string,
): boolean {
  const file = ts.createSourceFile(
    filename,
    source,
    ts.ScriptTarget.Latest,
    true,
  )
  let found = false
  const visit = (node: ts.Node): void => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      (node.moduleSpecifier.text === packageName ||
        node.moduleSpecifier.text.startsWith(`${packageName}/`))
    )
      found = true
    if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteral(node.argument.literal) &&
      (node.argument.literal.text === packageName ||
        node.argument.literal.text.startsWith(`${packageName}/`))
    )
      found = true
    ts.forEachChild(node, visit)
  }
  visit(file)
  return found
}
