// The supported runtime must satisfy every locked dependency's engine contract.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import semver from 'semver'
import { parse } from 'yaml'

const root = fileURLToPath(new URL('../', import.meta.url))

// Intersect each disjunct separately so an alternative Node line cannot mask 22.
function minimumOn22(range) {
  const alternatives = new semver.Range(range).set
    .map((set) =>
      semver.minVersion(`${set.map(String).join(' ')} >=22.0.0 <23.0.0`),
    )
    .filter(Boolean)
  return alternatives.sort(semver.compare)[0] ?? null
}

test('Node 22 engine range intersection handles alternatives and exclusions', () => {
  assert.equal(String(minimumOn22('^20.19.0 || ^22.13.0 || >=24')), '22.13.0')
  assert.equal(minimumOn22('>=24'), null)
  assert.equal(String(minimumOn22('>22.13.0 <23')), '22.13.1')
})

test('the stated floor satisfies all locked engines and workspace engine declarations', () => {
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const floor = semver.minVersion(manifest.engines.node)
  assert.ok(floor && floor.major === 22)
  assert.equal(manifest.engines.node, `>=${floor}`)
  const lock = parse(readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8'))
  let highest = new semver.SemVer('22.0.0')
  for (const [name, pkg] of Object.entries(lock.packages)) {
    const range = pkg.engines?.node
    if (!range) continue
    const minimum = minimumOn22(range)
    assert.ok(minimum, `${name}: Node ${range} excludes the 22 line`)
    assert.ok(
      semver.satisfies(floor, range),
      `${name}: Node ${range} rejects ${floor}`,
    )
    if (semver.gt(minimum, highest)) highest = minimum
  }
  assert.equal(
    String(floor),
    String(highest),
    'floor must match the highest locked minimum',
  )
  for (const dir of ['lib', 'tools']) {
    if (!existsSync(join(root, dir))) continue
    for (const name of readdirSync(join(root, dir))) {
      const path = join(root, dir, name, 'package.json')
      let pkg
      try {
        pkg = JSON.parse(readFileSync(path, 'utf8'))
      } catch (error) {
        if (error.code === 'ENOENT') continue
        throw error
      }
      if (pkg.engines?.node)
        assert.equal(pkg.engines.node, manifest.engines.node, path)
    }
  }
})

test('the semantic-release peer is the version installed for workspace tests', () => {
  const path = 'tools/change-detector-semantic-release-plugin'
  const pkg = JSON.parse(readFileSync(join(root, path, 'package.json'), 'utf8'))
  const lock = parse(readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8'))
  const installed =
    lock.importers[path].devDependencies['semantic-release'].version.split(
      '(',
    )[0]
  assert.equal(pkg.peerDependencies['semantic-release'], installed)
  assert.ok(
    semver.satisfies(
      semver.minVersion(pkg.engines.node),
      lock.packages[`semantic-release@${installed}`].engines.node,
    ),
  )
})
