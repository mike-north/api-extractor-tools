// Exercises the major-release gate against disposable workspaces.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  check,
  parseRegistryEntry,
  unapprovedMajors,
} from './major-releases.mjs'

function put(root, relativePath, contents) {
  const path = join(root, relativePath)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(
    path,
    typeof contents === 'string' ? contents : JSON.stringify(contents),
  )
}

/** A pnpm workspace with one public and one private package. */
function workspace(t, { version = '0.1.1', approvals = [], changesets = {} }) {
  const root = mkdtempSync(join(tmpdir(), 'major-gate-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  put(root, 'package.json', { name: 'root', private: true })
  put(root, 'pnpm-workspace.yaml', "packages:\n  - 'tools/*'\n")
  put(root, 'tools/a/package.json', { name: '@scope/a', version })
  put(root, 'tools/private/package.json', {
    name: '@scope/private',
    version: '0.0.0',
    private: true,
  })
  put(root, '.changeset/config.json', {
    changelog: false,
    commit: false,
    access: 'public',
    baseBranch: 'main',
    updateInternalDependencies: 'patch',
    ignore: [],
  })
  for (const [name, body] of Object.entries(changesets)) {
    put(root, `.changeset/${name}.md`, body)
  }
  put(root, '.github/major-release-approvals.json', { approvals })
  return root
}

const major = "---\n'@scope/a': major\n---\n\nBreaking.\n"
const minor = "---\n'@scope/a': minor\n---\n\nFeature.\n"
const npm = (latest) => async (name) =>
  latest[name] === undefined
    ? null
    : { latest: latest[name], versions: [latest[name]] }

test('a major changeset on a 0.x package is blocked', async (t) => {
  const root = workspace(t, { changesets: { m: major } })
  const found = await check(root, ['plan'])
  assert.deepEqual(
    found.map(({ name, from, to }) => [name, from, to]),
    [['@scope/a', '0.1.1', '1.0.0']],
  )
})

test('a major changeset on a 1.x package is blocked', async (t) => {
  const root = workspace(t, { version: '1.2.3', changesets: { m: major } })
  const found = await check(root, ['plan'])
  assert.deepEqual(
    found.map(({ to }) => to),
    ['2.0.0'],
  )
})

test('minor and patch changesets pass', async (t) => {
  const root = workspace(t, { changesets: { m: minor } })
  assert.deepEqual(await check(root, ['plan']), [])
})

test('an exact approval lets a major through', async (t) => {
  const root = workspace(t, {
    changesets: { m: major },
    approvals: [{ package: '@scope/a', version: '1.0.0' }],
  })
  assert.deepEqual(await check(root, ['plan']), [])
})

test('an approval for another version does not', async (t) => {
  const root = workspace(t, {
    changesets: { m: major },
    approvals: [{ package: '@scope/a', version: '1.0.1' }],
  })
  assert.equal((await check(root, ['plan'])).length, 1)
})

test('a version already on disk above npm latest is blocked', async (t) => {
  const root = workspace(t, { version: '1.0.0' })
  const found = await check(root, ['published'], {
    lookup: npm({ '@scope/a': '0.1.1' }),
  })
  assert.deepEqual(
    found.map(({ from, to }) => [from, to]),
    [['0.1.1', '1.0.0']],
  )
})

test('a prerelease of the next major is blocked', async (t) => {
  const root = workspace(t, { version: '1.0.0-rc.0' })
  const found = await check(root, ['published'], {
    lookup: npm({ '@scope/a': '0.9.0' }),
  })
  assert.equal(found.length, 1)
})

test('a package npm has never seen must start below 1.0.0', async (t) => {
  assert.equal(
    (
      await check(workspace(t, { version: '1.0.0' }), ['published'], {
        lookup: npm({}),
      })
    ).length,
    1,
  )
  assert.deepEqual(
    await check(workspace(t, { version: '0.1.0' }), ['published'], {
      lookup: npm({}),
    }),
    [],
  )
})

test('moving back down from 1.x to 0.x is allowed', async (t) => {
  const root = workspace(t, { version: '0.2.0' })
  assert.deepEqual(
    await check(root, ['published'], { lookup: npm({ '@scope/a': '1.0.1' }) }),
    [],
  )
})

test('registry failures and malformed approvals fail closed', async (t) => {
  const root = workspace(t, {})
  await assert.rejects(
    check(root, ['published'], {
      lookup: async () => {
        throw new Error('offline')
      },
    }),
    /offline/,
  )
  const bad = workspace(t, {
    approvals: [{ package: '@scope/a', version: '^1.0.0' }],
  })
  await assert.rejects(check(bad, ['plan']), /exact "version"/)
})

test('unapprovedMajors rejects invalid versions', () => {
  assert.throws(
    () =>
      unapprovedMajors(
        [{ name: 'x', from: '0.1.0', to: 'latest', source: '' }],
        [],
      ),
    /invalid version/,
  )
})

test('an approval for another package does not count', async (t) => {
  const root = workspace(t, {
    changesets: { m: major },
    approvals: [{ package: '@scope/b', version: '1.0.0' }],
  })
  assert.equal((await check(root, ['plan'])).length, 1)
})

test('a version npm already has is not checked again', async (t) => {
  // 0.2.0 published as latest while 1.0.1 is still on disk and on npm.
  const root = workspace(t, { version: '1.0.1' })
  const lookup = async () => ({ latest: '0.2.0', versions: ['1.0.1', '0.2.0'] })
  assert.deepEqual(await check(root, ['published'], { lookup }), [])
})

test('registry documents without latest or versions fail closed', () => {
  assert.deepEqual(
    parseRegistryEntry('x', {
      'dist-tags': { latest: '0.1.0' },
      versions: { '0.1.0': {} },
    }),
    { latest: '0.1.0', versions: ['0.1.0'] },
  )
  assert.throws(() => parseRegistryEntry('x', { versions: {} }), /latest/)
  assert.throws(
    () => parseRegistryEntry('x', { 'dist-tags': { latest: '0.1.0' } }),
    /versions/,
  )
})

const repo = fileURLToPath(new URL('../', import.meta.url))

test('the CLI rejects unknown or extra arguments', () => {
  const cli = fileURLToPath(
    new URL('check-major-releases.mjs', import.meta.url),
  )
  for (const args of [['bogus'], ['published', '&&', 'pnpm']]) {
    const run = spawnSync(process.execPath, [cli, ...args], { cwd: repo })
    assert.equal(run.status, 2, String(run.stderr))
  }
})

test('the release workflow hands the changesets action plain commands', () => {
  // changesets/action runs `version` and `publish` without a shell, so shell
  // operators there would be passed through as arguments.
  const workflow = readFileSync(
    join(repo, '.github/workflows/release.yml'),
    'utf8',
  )
  const commands = [
    ...workflow.matchAll(/^\s+(?:version|publish): (.+)$/gm),
  ].map((m) => m[1])
  assert.deepEqual(commands, ['pnpm version-packages', 'pnpm publish-packages'])
})

test('the version and publish scripts run the gate first', () => {
  const { scripts } = JSON.parse(
    readFileSync(join(repo, 'package.json'), 'utf8'),
  )
  assert.match(
    scripts['version-packages'],
    /^pnpm check:major-releases plan && /,
  )
  assert.match(
    scripts['publish-packages'],
    /^pnpm check:major-releases published && /,
  )
})
