/** Inventories declaration paths exposed by a package manifest. */
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import * as ts from 'typescript'

/** Every manifest entry is either usable or an explicit reason it cannot be checked. @internal */
export type Resolution<T> =
  | { kind: 'resolved'; value: T }
  | { kind: 'unexamined'; item: string; reason: string }

/** A declaration path and the conditions under which it is exposed. @internal */
export interface ConsumerEntry {
  file: string
  subpath: string
  condition: string
}

/** Returns each manifest declaration path and unsupported condition as a separate outcome. @internal */
export async function consumerEntries(
  directory: string,
): Promise<Resolution<ConsumerEntry>[]> {
  let manifest: { types?: unknown; typings?: unknown; exports?: unknown }
  try {
    manifest = JSON.parse(
      await fs.readFile(path.join(directory, 'package.json'), 'utf8'),
    ) as typeof manifest
  } catch (error) {
    return [{ kind: 'unexamined', item: 'package.json', reason: String(error) }]
  }
  const candidates: ConsumerEntry[] = []
  const errors: Resolution<ConsumerEntry>[] = []
  const add = (value: unknown, subpath: string, condition: string): void => {
    if (typeof value !== 'string' || !/\.d\.[cm]?ts$/i.test(value)) return
    candidates.push({
      file: path.resolve(directory, value),
      subpath,
      condition,
    })
  }
  add(manifest.types, '.', 'types')
  add(manifest.typings, '.', 'typings')
  const visit = (value: unknown, subpath: string, condition: string): void => {
    if (typeof value === 'string') {
      add(value, subpath, condition)
      return
    }
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      errors.push({
        kind: 'unexamined',
        item: `${subpath} ${condition}`,
        reason: 'Unsupported exports value',
      })
      return
    }
    for (const [key, child] of Object.entries(value)) {
      if (key.startsWith('.')) {
        if (key.includes('*'))
          errors.push({
            kind: 'unexamined',
            item: key,
            reason: 'Wildcard exports are not supported',
          })
        else visit(child, key, condition)
      } else if (key === 'types') {
        if (typeof child === 'string') add(child, subpath, condition)
        else
          errors.push({
            kind: 'unexamined',
            item: `${subpath} ${condition} types`,
            reason: 'Unsupported nested types condition',
          })
      } else if (key === 'import' || key === 'require')
        visit(child, subpath, key)
      else if (key !== 'default')
        errors.push({
          kind: 'unexamined',
          item: `${subpath} ${key}`,
          reason: `Unsupported export condition ${key}`,
        })
    }
  }
  if (manifest.exports !== undefined) visit(manifest.exports, '.', 'types')
  const unique = [
    ...new Map(
      candidates.map((entry) => [
        `${entry.subpath}|${entry.condition}|${entry.file}`,
        entry,
      ]),
    ).values(),
  ]
  for (const entry of unique) {
    try {
      await fs.access(entry.file)
      errors.push({ kind: 'resolved', value: entry })
    } catch {
      errors.push({
        kind: 'unexamined',
        item: `${entry.subpath} ${entry.condition}`,
        reason: `Missing declaration ${entry.file}; run the build first (build:api-artifacts)`,
      })
    }
  }
  return errors
}

/** Compares paired declaration trees, including their relative declaration imports. @internal */
export async function equivalentDeclarationTrees(
  importFile: string,
  requireFile: string,
): Promise<Resolution<boolean>> {
  const visited = new Set<string>()
  const visit = async (left: string, right: string): Promise<boolean> => {
    const key = `${left}|${right}`
    if (visited.has(key)) return true
    visited.add(key)
    const leftText = await fs.readFile(left, 'utf8')
    const rightText = await fs.readFile(right, 'utf8')
    if (leftText !== rightText) return false
    const references = ts
      .preProcessFile(leftText, true, true)
      .importedFiles.map((item) => item.fileName)
      .filter((name) => name.startsWith('.'))
    for (const reference of references) {
      const resolve = (from: string): string | undefined => {
        const result = ts.resolveModuleName(
          reference,
          from,
          { moduleResolution: ts.ModuleResolutionKind.Node10 },
          ts.sys,
        ).resolvedModule?.resolvedFileName
        return result && /\.d\.[cm]?ts$/i.test(result) ? result : undefined
      }
      const leftTarget = resolve(left)
      const rightTarget = resolve(right)
      if (!leftTarget || !rightTarget)
        throw new Error(`Cannot resolve ${reference} in both branches`)
      if (!(await visit(leftTarget, rightTarget))) return false
    }
    return true
  }
  try {
    return { kind: 'resolved', value: await visit(importFile, requireFile) }
  } catch (error) {
    return {
      kind: 'unexamined',
      item: `${importFile} | ${requireFile}`,
      reason: String(error),
    }
  }
}
