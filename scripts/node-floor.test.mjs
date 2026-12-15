// Engine declarations describe the supported part of each locked install closure.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, normalize } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import semver from 'semver'
import { parse } from 'yaml'

const root = fileURLToPath(new URL('../', import.meta.url))
const lock = parse(readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8'))
const manifest = (path) =>
  JSON.parse(readFileSync(join(root, path, 'package.json'), 'utf8'))

// Keep the intersection as alternatives, removing redundant subsets.
function intersection(ranges) {
  let alternatives = ['>=22.13.0']
  for (const range of new Set(ranges)) {
    const next = []
    for (const left of alternatives) {
      for (const right of new semver.Range(range).set) {
        const combined = `${left} ${right.map(String).join(' ')}`
        if (!semver.minVersion(combined)) continue
        if (next.some((existing) => semver.subset(combined, existing))) continue
        for (let i = next.length - 1; i >= 0; i--)
          if (semver.subset(next[i], combined)) next.splice(i, 1)
        next.push(combined)
      }
    }
    alternatives = next
  }
  return alternatives.join(' || ')
}

// Follow production links through workspace importers and resolved snapshots.
function productionRanges(importer) {
  const visited = new Set()
  const ranges = []
  function visit(name, version, from) {
    if (version.startsWith('link:')) {
      const path = normalize(
        join(
          dirname(from === '.' ? 'package.json' : `${from}/package.json`),
          version.slice(5),
        ),
      )
      visitImporter(path)
      return
    }
    const key = `${name}@${version}`
    if (visited.has(key)) return
    visited.add(key)
    const snapshot = lock.snapshots[key]
    assert.ok(snapshot, `Missing snapshot ${key}`)
    const pkg = lock.packages[key.split('(')[0]]
    assert.ok(pkg, `Missing package ${key}`)
    if (pkg.engines?.node) ranges.push(pkg.engines.node)
    for (const [child, resolved] of Object.entries(snapshot.dependencies ?? {}))
      visit(child, resolved, from)
    for (const [child, resolved] of Object.entries(
      snapshot.optionalDependencies ?? {},
    ))
      visit(child, resolved, from)
  }
  function visitImporter(path) {
    if (visited.has(`importer:${path}`)) return
    visited.add(`importer:${path}`)
    const entry = lock.importers[path]
    assert.ok(entry, `Missing importer ${path}`)
    for (const group of ['dependencies', 'optionalDependencies'])
      for (const [name, dependency] of Object.entries(entry[group] ?? {}))
        visit(name, dependency.version, path)
  }
  visitImporter(importer)
  return ranges
}

function assertExact(declared, ranges, label) {
  assert.ok(declared, `${label}: missing engines.node`)
  const expected = intersection(ranges)
  assert.ok(
    semver.subset(declared, expected),
    `${label}: ${declared} admits versions excluded by ${expected}`,
  )
  assert.ok(
    semver.subset(expected, declared),
    `${label}: ${declared} excludes versions allowed by ${expected}`,
  )
}

test('range comparison catches gaps and unnecessary restrictions', () => {
  const ranges = ['^20.19.0 || ^22.13.0 || >=24']
  assertExact('^22.13.0 || >=24', ranges, 'valid')
  assert.throws(() => assertExact('>=22.13.0', ranges, 'gap'))
  assert.throws(() => assertExact('^22.13.0 || >=25', ranges, 'restriction'))
})

test('workspace declares exactly its locked engine intersection', () => {
  const workspaceRanges = Object.values(lock.packages)
    .map((pkg) => pkg.engines?.node)
    .filter(Boolean)
  assertExact(manifest('.').engines?.node, workspaceRanges, 'workspace')
})

for (const path of Object.keys(lock.importers).filter((path) => path !== '.')) {
  const pkg = manifest(path)
  if (!pkg.private)
    test(`${path} declares its locked engine intersection`, () => {
      assertExact(pkg.engines?.node, productionRanges(path), path)
    })
}

test('semantic-release peer supports the 24 line and excludes 25', () => {
  const peer = manifest('tools/change-detector-semantic-release-plugin')
    .peerDependencies['semantic-release']
  assert.ok(semver.subset('^24.0.0', peer))
  assert.ok(semver.subset(peer, '^24.0.0'))
})
