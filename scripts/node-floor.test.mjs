// The support policy applies to every workspace declaration and locked dependency.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  readFileSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  symlinkSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import semver from 'semver'
import { parse } from 'yaml'

const root = fileURLToPath(new URL('../', import.meta.url))
const policy = '^22.13.0 || >=24'

test('workspace discovery follows pnpm into symlinked packages', (t) => {
  const fixture = mkdtempSync(join(tmpdir(), 'node-floor-'))
  t.after(() => rmSync(fixture, { recursive: true, force: true }))
  mkdirSync(join(fixture, 'actual'), { recursive: true })
  mkdirSync(join(fixture, 'tools'), { recursive: true })
  writeFileSync(
    join(fixture, 'package.json'),
    JSON.stringify({ name: 'root', private: true, engines: { node: policy } }),
  )
  writeFileSync(
    join(fixture, 'pnpm-workspace.yaml'),
    'packages:\n  - tools/*\n',
  )
  writeFileSync(
    join(fixture, 'actual/package.json'),
    JSON.stringify({ name: 'linked' }),
  )
  symlinkSync(join(fixture, 'actual'), join(fixture, 'tools/linked'), 'dir')
  assert.throws(
    () => workspaceManifests(fixture).forEach(checkManifest),
    /missing engines.node/,
  )
})

test('locked ranges may express the policy in equivalent pieces', () => {
  acceptsPolicy('equivalent', '^22.13.0 || >=24 <26 || >=26')
  acceptsPolicy('equivalent', '^22.13.0 || ^24.0.0 || >=25')
  assert.throws(
    () => acceptsPolicy('bounded', '^22.13.0 || >=24 <26'),
    /bounded: \^22\.13\.0 \|\| >=24 <26.*26\.0\.0/,
  )
  assert.throws(
    () => acceptsPolicy('raised-floor', '>=22.14.0'),
    /raised-floor: >=22\.14\.0.*22\.13\.0/,
  )
})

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
    JSON.stringify({ name: 'root', private: true }),
  )
  assert.throws(
    () => workspaceManifests(fixture).forEach(checkManifest),
    /missing engines.node/,
  )
  writeFileSync(
    join(fixture, 'package.json'),
    JSON.stringify({ name: 'root', private: true, engines: { node: policy } }),
  )
  mkdirSync(join(fixture, 'tools/example'), { recursive: true })
  for (const name of ['package.yaml', 'package.json5']) {
    const path = join(fixture, 'tools/example', name)
    writeFileSync(
      path,
      name === 'package.yaml' ? 'name: example\n' : '{name: "example"}',
    )
    assert.throws(() => workspaceManifests(fixture), /unsupported manifest/)
    rmSync(path)
  }
})
const lock = parse(readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8'))
// pnpm owns workspace discovery, including symlinks and manifest formats.
function workspaceManifests(directory) {
  const packages = JSON.parse(
    execFileSync('pnpm', ['ls', '-r', '--depth', '-1', '--json'], {
      cwd: directory,
      encoding: 'utf8',
    }),
  )
  // pnpm may omit the root when it has no version; its policy is still required.
  if (!packages.some((pkg) => relative(directory, pkg.path) === ''))
    packages.push({ path: directory })
  return packages.map((pkg) => {
    const path = relative(directory, pkg.path) || '.'
    const manifest = join(pkg.path, 'package.json')
    assert.ok(existsSync(manifest), `unsupported manifest in ${path}`)
    return { ...JSON.parse(readFileSync(manifest, 'utf8')), path }
  })
}
const manifests = workspaceManifests(root)

// A declared range must admit the entire policy, including future majors.
function acceptsPolicy(name, range) {
  if (range === undefined) return
  // Membership can change only at comparator boundaries; the next patch also
  // represents the interval immediately following each boundary.
  const boundaries = [
    '0.0.0',
    ...[policy, range].flatMap((value) =>
      new semver.Range(value).set.flatMap((set) =>
        set.map((comparator) => comparator.semver.version).filter(Boolean),
      ),
    ),
  ]
  const points = boundaries
    .flatMap((boundary) => [boundary, semver.inc(boundary, 'patch')])
    .filter(Boolean)
    .sort(semver.compare)
  for (const version of points)
    if (semver.satisfies(version, policy, { includePrerelease: false }))
      assert.ok(
        semver.satisfies(version, range, { includePrerelease: false }),
        `${name}: ${range} excludes supported Node version ${version}`,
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
