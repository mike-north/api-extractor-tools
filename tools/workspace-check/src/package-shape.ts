/**
 * Classifies how a package exposes declarations to an ESM consumer.
 *
 * Only the ESM surface is checked: CommonJS declarations are second class and
 * are never examined. A package either has a supported shape, whose import-mode
 * declaration entries are returned, or an unsupported one, which the checker
 * must report as unexamined with the reasons given here. The checker reaches a
 * package's entries only through a supported value.
 */
import * as fs from 'node:fs/promises'
import * as path from 'node:path'

/** A declaration file that an ESM consumer can reach, and the subpath exposing it. @internal */
export interface EsmEntry {
  file: string
  subpath: string
}

/** Either the ESM entries of a package, or the reasons it cannot be checked. @internal */
export type PackageShape =
  | { kind: 'supported'; entries: EsmEntry[] }
  | { kind: 'unsupported'; reasons: string[] }

const DECLARATION = /\.d\.[cm]?ts$/i

/** Resolves one export target in import mode, following key order like Node does. */
function resolveTarget(
  value: unknown,
  where: string,
  reasons: string[],
): string | undefined {
  if (typeof value === 'string') {
    if (DECLARATION.test(value)) return value
    reasons.push(`${where}: target ${value} is not a declaration file`)
    return undefined
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    reasons.push(`${where}: unsupported exports value`)
    return undefined
  }
  for (const [condition, child] of Object.entries(value)) {
    if (
      condition === 'types' ||
      condition === 'import' ||
      condition === 'default'
    ) {
      const before = reasons.length
      const resolved = resolveTarget(child, `${where} ${condition}`, reasons)
      if (resolved !== undefined) return resolved
      if (reasons.length > before) return undefined
    } else if (condition === 'require') {
      // CommonJS is second class; the ESM surface is checked only.
      continue
    } else {
      reasons.push(`${where}: unsupported export condition ${condition}`)
      return undefined
    }
  }
  return undefined
}

/** Classifies a package directory; every missing or unusual input is a named reason. @internal */
export async function classifyPackage(
  directory: string,
): Promise<PackageShape> {
  let manifest: {
    types?: unknown
    typings?: unknown
    exports?: unknown
    typesVersions?: unknown
  }
  try {
    manifest = JSON.parse(
      await fs.readFile(path.join(directory, 'package.json'), 'utf8'),
    ) as typeof manifest
  } catch (error) {
    return {
      kind: 'unsupported',
      reasons: [`could not read package.json: ${String(error)}`],
    }
  }
  const reasons: string[] = []
  const targets: { subpath: string; target: string }[] = []
  const { exports } = manifest
  if (exports === undefined) {
    if (manifest.typesVersions !== undefined)
      reasons.push('typesVersions without an exports map is not supported')
    const types = manifest.types ?? manifest.typings
    if (typeof types !== 'string' || !DECLARATION.test(types))
      reasons.push('no types or typings field naming a declaration file')
    else targets.push({ subpath: '.', target: types })
  } else if (
    exports === null ||
    typeof exports !== 'object' ||
    Array.isArray(exports)
  ) {
    reasons.push(
      'exports must be an object (string and array forms unsupported)',
    )
  } else {
    const keys = Object.keys(exports)
    const subpathKeys = keys.filter((key) => key.startsWith('.'))
    if (subpathKeys.length > 0 && subpathKeys.length !== keys.length)
      reasons.push('exports mixes subpaths and conditions')
    const table: [string, unknown][] =
      subpathKeys.length > 0
        ? Object.entries(exports)
        : [['.', exports as unknown]]
    for (const [subpath, value] of table) {
      if (subpath.includes('*')) {
        reasons.push(`wildcard exports subpath ${subpath} is not supported`)
        continue
      }
      const before = reasons.length
      const target = resolveTarget(value, subpath, reasons)
      if (target !== undefined) targets.push({ subpath, target })
      else if (reasons.length === before)
        reasons.push(`${subpath}: no ESM declarations`)
    }
    if (!table.some(([subpath]) => subpath === '.'))
      reasons.push('exports has no "." entry')
  }
  const entries: EsmEntry[] = []
  const seen = new Set<string>()
  for (const { subpath, target } of targets) {
    const file = path.resolve(directory, target)
    try {
      await fs.access(file)
    } catch {
      reasons.push(
        `${subpath}: missing declaration ${target}; run the build first (build:api-artifacts)`,
      )
      continue
    }
    if (seen.has(`${subpath}|${file}`)) continue
    seen.add(`${subpath}|${file}`)
    entries.push({ file, subpath })
  }
  if (reasons.length > 0) return { kind: 'unsupported', reasons }
  if (entries.length === 0)
    return { kind: 'unsupported', reasons: ['no ESM declarations'] }
  return { kind: 'supported', entries }
}
