// Exercise the real hook in disposable repositories, including a linked worktree.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

test('the hook isolates temporary repositories after lint-staged sees the commit index', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'hook-fixture-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const main = join(root, 'main')
  const linked = join(root, 'linked')
  const temporary = join(root, 'temporary')
  const bin = join(root, 'bin')
  const hooks = join(root, 'hooks')
  for (const dir of [main, temporary, bin, hooks]) mkdirSync(dir)

  // Strip Git's repository and configuration overrides before any fixture command.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !key.toUpperCase().startsWith('GIT_'),
    ),
  )
  Object.assign(env, {
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: join(root, 'missing-config'),
    GIT_AUTHOR_NAME: 'Fixture',
    GIT_AUTHOR_EMAIL: 'fixture@example.com',
    GIT_COMMITTER_NAME: 'Fixture',
    GIT_COMMITTER_EMAIL: 'fixture@example.com',
    PATH: `${bin}${delimiter}${process.env.PATH}`,
    FIXTURE_TEMP: temporary,
    FIXTURE_INDEX: join(root, 'index-seen'),
  })
  const git = (cwd, ...args) =>
    execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim()
  git(main, 'init', '--quiet')
  git(main, 'config', 'commit.gpgsign', 'false')
  git(main, 'commit', '--quiet', '--allow-empty', '-m', 'initial')
  git(main, 'worktree', 'add', '--quiet', '-b', 'linked', linked)
  const mainHead = git(main, 'rev-parse', 'HEAD')
  const refsBefore = git(main, 'show-ref')
  const mainIndex = git(main, 'ls-files', '--stage')
  copyFileSync(
    fileURLToPath(new URL('../.husky/pre-commit', import.meta.url)),
    join(hooks, 'pre-commit'),
  )
  // Git invokes this executable shell stub exactly as it invokes pnpm in the hook.
  writeFileSync(
    join(bin, 'pnpm'),
    `#!/bin/sh
set -e
case "$1" in
  lint:staged) printf '%s' "\${GIT_INDEX_FILE-}" > "$FIXTURE_INDEX" ;;
  test:uncommitted)
    cd "$FIXTURE_TEMP"
    git init --quiet
    git -c core.hooksPath=/dev/null commit --quiet --allow-empty --no-gpg-sign -m temporary
    ;;
esac
`,
    { mode: 0o755 },
  )
  git(main, 'config', 'core.hooksPath', hooks)
  writeFileSync(join(linked, 'change.txt'), 'intended change\n')
  git(linked, 'add', 'change.txt')
  const result = spawnSync(
    'git',
    ['commit', '--no-gpg-sign', '-m', 'intended'],
    { cwd: linked, env, encoding: 'utf8' },
  )

  assert.equal(git(main, 'config', '--get', 'core.bare'), 'false')
  assert.ifError(result.error)
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.ok(
    readFileSync(env.FIXTURE_INDEX, 'utf8'),
    'lint-staged must see the commit index',
  )
  assert.equal(git(main, 'rev-parse', 'HEAD'), mainHead)
  assert.equal(git(main, 'ls-files', '--stage'), mainIndex)
  const linkedHead = git(linked, 'rev-parse', 'HEAD')
  assert.equal(git(linked, 'rev-parse', 'HEAD^'), mainHead)
  assert.equal(
    git(main, 'show-ref'),
    refsBefore.replace(
      mainHead + ' refs/heads/linked',
      linkedHead + ' refs/heads/linked',
    ),
  )
  assert.ok(existsSync(join(temporary, '.git')))
  assert.equal(git(temporary, 'log', '-1', '--format=%s'), 'temporary')
})
