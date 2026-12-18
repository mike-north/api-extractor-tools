/** Reads nominal declarations from rollups; names only confirm possible emission, not origin. */
import * as ts from 'typescript'
import * as path from 'node:path'
import type { ExtractorConfig } from '@microsoft/api-extractor'
import { isNominal } from './declaration-graph'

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
