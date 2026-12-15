// The support policy applies to every workspace declaration and locked dependency.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import semver from 'semver'
import { parse } from 'yaml'

const root = fileURLToPath(new URL('../', import.meta.url))
const policy = '^22.13.0 || >=24'
const lock = parse(readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8'))
// Discover workspace manifests independently of the lockfile's importer list.
const paths = [
  '.',
  ...['lib', 'tools'].flatMap((dir) =>
    existsSync(join(root, dir))
      ? readdirSync(join(root, dir), { withFileTypes: true })
          .filter(
            (entry) =>
              entry.isDirectory() &&
              existsSync(join(root, dir, entry.name, 'package.json')),
          )
          .map((entry) => join(dir, entry.name))
      : [],
  ),
]
const manifests = paths.map((path) => ({
  path,
  ...JSON.parse(readFileSync(join(root, path, 'package.json'), 'utf8')),
}))

// A declared range must admit the entire policy, including future majors.
function acceptsPolicy(name, range) {
  if (range !== undefined)
    assert.ok(
      semver.subset(policy, range),
      `${name}: ${range} excludes supported Node versions`,
    )
}

// Public packages promise the policy; private packages must agree when declaring it.
function checkManifest(pkg) {
  const range = pkg.engines?.node
  assert.ok(
    pkg.private || range !== undefined,
    `${pkg.path}: missing engines.node`,
  )
  acceptsPolicy(pkg.path, range)
  if (range !== undefined) assert.equal(range, policy, `${pkg.path}: ${range}`)
}

test('workspace manifests declare the common policy', () => {
  for (const pkg of manifests) checkManifest(pkg)
})

test('all locked packages accept the common policy', () => {
  for (const [name, pkg] of Object.entries(lock.packages))
    acceptsPolicy(name, pkg.engines?.node)
})

test('policy checks reject incompatible locked and workspace packages', () => {
  assert.throws(
    () => acceptsPolicy('locked-package', '^22.13.0'),
    /locked-package: \^22\.13\.0/,
  )
  assert.throws(
    () =>
      checkManifest({
        path: 'demo-site',
        private: true,
        engines: { node: '>=24' },
      }),
    /demo-site: >=24/,
  )
  assert.throws(
    () => checkManifest({ path: 'published' }),
    /published: missing engines.node/,
  )
})

test('semantic-release peer supports exactly the 24 line', () => {
  const peer = manifests.find(
    (pkg) => pkg.path === 'tools/change-detector-semantic-release-plugin',
  ).peerDependencies['semantic-release']
  assert.equal(peer, '^24.0.0')
})
