// The support policy applies to every workspace declaration and locked dependency.
import assert from 'node:assert/strict'
import {
  globSync,
  readFileSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import semver from 'semver'
import { parse } from 'yaml'

const root = fileURLToPath(new URL('../', import.meta.url))
const policy = '^22.18.0 || ^24.11.0 || >=26'

test('workspace discovery checks packages under newly added globs', (t) => {
  const fixture = mkdtempSync(join(tmpdir(), 'node-floor-'))
  t.after(() => rmSync(fixture, { recursive: true, force: true }))
  mkdirSync(join(fixture, 'other', 'nested', 'package'), { recursive: true })
  writeFileSync(
    join(fixture, 'package.json'),
    JSON.stringify({ private: true, engines: { node: policy } }),
  )
  writeFileSync(
    join(fixture, 'pnpm-workspace.yaml'),
    'packages:\n  - other/**\n',
  )
  writeFileSync(
    join(fixture, 'other/nested/package/package.json'),
    JSON.stringify({ name: 'new-package' }),
  )
  assert.throws(
    () => workspaceManifests(fixture).forEach(checkManifest),
    /other\/nested\/package: missing engines.node/,
  )
})

test('workspace discovery rejects alternative manifests and requires the root policy', (t) => {
  const fixture = mkdtempSync(join(tmpdir(), 'node-floor-'))
  t.after(() => rmSync(fixture, { recursive: true, force: true }))
  writeFileSync(
    join(fixture, 'pnpm-workspace.yaml'),
    'packages:\n  - tools/*\n',
  )
  writeFileSync(
    join(fixture, 'package.json'),
    JSON.stringify({ private: true }),
  )
  assert.throws(
    () => workspaceManifests(fixture).forEach(checkManifest),
    /missing engines.node/,
  )
  writeFileSync(
    join(fixture, 'package.json'),
    JSON.stringify({ private: true, engines: { node: policy } }),
  )
  mkdirSync(join(fixture, 'tools/example'), { recursive: true })
  for (const name of ['package.yaml', 'package.json5']) {
    const path = join(fixture, 'tools/example', name)
    writeFileSync(path, 'name: example')
    assert.throws(() => workspaceManifests(fixture), /unsupported manifest/)
    rmSync(path)
  }
})
const lock = parse(readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8'))
// Resolve workspace patterns independently of lockfile importers, including exclusions.
function workspaceManifests(directory) {
  const { packages } = parse(
    readFileSync(join(directory, 'pnpm-workspace.yaml'), 'utf8'),
  )
  const paths = new Set(['.'])
  const expand = (pattern, filename = 'package.json') =>
    globSync(`${pattern.replace(/\/$/, '')}/${filename}`, {
      cwd: directory,
    }).map((path) => path.slice(0, -`/${filename}`.length))
  for (const filename of ['package.yaml', 'package.json5']) {
    const alternatives = new Set([
      ...(globSync(filename, { cwd: directory }).length ? ['.'] : []),
    ])
    for (const pattern of packages.filter((item) => !item.startsWith('!')))
      for (const path of expand(pattern, filename)) alternatives.add(path)
    for (const pattern of packages.filter((item) => item.startsWith('!')))
      for (const path of expand(pattern.slice(1), filename))
        alternatives.delete(path)
    assert.equal(
      alternatives.size,
      0,
      `unsupported manifest ${filename}: ${[...alternatives].join(', ')}`,
    )
  }
  for (const pattern of packages.filter((item) => !item.startsWith('!'))) {
    for (const path of expand(pattern)) paths.add(path)
  }
  for (const pattern of packages.filter((item) => item.startsWith('!'))) {
    for (const path of expand(pattern.slice(1))) paths.delete(path)
  }
  return [...paths].map((path) => ({
    path,
    ...JSON.parse(readFileSync(join(directory, path, 'package.json'), 'utf8')),
  }))
}
const manifests = workspaceManifests(root)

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
    (pkg.private && pkg.path !== '.') || range !== undefined,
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
