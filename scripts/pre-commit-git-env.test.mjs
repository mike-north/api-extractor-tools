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

// Each case gets its own linked worktree and observes the real hook's subprocesses.
function fixture(t, { discovery = 'normal' } = {}) {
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
    FIXTURE_BIN: bin,
    FIXTURE_FILES: join(root, 'files-seen'),
    FIXTURE_LATER: join(root, 'later-step'),
    FIXTURE_ENV: join(root, 'later-env'),
    FIXTURE_DISCOVERY: discovery,
    FIXTURE_REAL_GIT: execFileSync('which', ['git'], {
      encoding: 'utf8',
    }).trim(),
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
    join(hooks, 'hook-body'),
  )
  // Git prepends its own executable directory to hooks' PATH; restore the stub first.
  writeFileSync(
    join(hooks, 'pre-commit'),
    '#!/bin/sh\nPATH="$FIXTURE_BIN:$PATH"\nexport PATH\nexec "$(dirname "$0")/hook-body"\n',
    { mode: 0o755 },
  )
  // Control only the hook's discovery command, leaving fixture inspection usable.
  writeFileSync(
    join(bin, 'git'),
    `#!/bin/sh
if [ "$1" = rev-parse ] && [ "$2" = --local-env-vars ]; then
  case "$FIXTURE_DISCOVERY" in
    fail) exit 1 ;;
    empty) exit 0 ;;
  esac
fi
exec "$FIXTURE_REAL_GIT" "$@"
`,
    { mode: 0o755 },
  )
  // Git invokes this executable shell stub exactly as it invokes pnpm in the hook.
  writeFileSync(
    join(bin, 'pnpm'),
    `#!/bin/sh
set -e
case "$1" in
  lint:staged) git diff --cached --name-only > "$FIXTURE_FILES" ;;
  test:uncommitted)
    touch "$FIXTURE_LATER"
    cd "$FIXTURE_TEMP"
    git init --quiet
    git -c core.hooksPath=/dev/null commit --quiet --allow-empty --no-gpg-sign -m temporary
    ;;
  *) touch "$FIXTURE_LATER"; env > "$FIXTURE_ENV" ;;
esac
`,
    { mode: 0o755 },
  )
  git(main, 'config', 'core.hooksPath', hooks)
  return { main, linked, temporary, env, git, mainHead, refsBefore, mainIndex }
}

for (const partial of [false, true]) {
  test(`the hook preserves the ${partial ? 'partial' : 'normal'} commit index and isolates temporary repositories`, (t) => {
    const {
      main,
      linked,
      temporary,
      env,
      git,
      mainHead,
      refsBefore,
      mainIndex,
    } = fixture(t)
    writeFileSync(join(linked, 'change.txt'), 'intended change\n')
    git(linked, 'add', 'change.txt')
    if (partial) {
      writeFileSync(join(linked, 'other.txt'), 'other staged change\n')
      git(linked, 'add', 'other.txt')
    }
    const result = spawnSync(
      'git',
      [
        'commit',
        '--no-gpg-sign',
        '-m',
        'intended',
        ...(partial ? ['change.txt'] : []),
      ],
      { cwd: linked, env, encoding: 'utf8' },
    )

    assert.equal(git(main, 'config', '--get', 'core.bare'), 'false')
    assert.ifError(result.error)
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.equal(readFileSync(env.FIXTURE_FILES, 'utf8'), 'change.txt\n')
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
}

for (const discovery of ['fail', 'empty']) {
  test(`${discovery} Git variable discovery rejects the commit before later steps`, (t) => {
    const { main, linked, env, git, mainHead, refsBefore } = fixture(t, {
      discovery,
    })
    writeFileSync(join(linked, 'change.txt'), 'intended change\n')
    git(linked, 'add', 'change.txt')
    const result = spawnSync(
      'git',
      ['commit', '--no-gpg-sign', '-m', 'intended'],
      {
        cwd: linked,
        env,
        encoding: 'utf8',
      },
    )
    assert.ifError(result.error)
    assert.notEqual(result.status, 0, 'the hook must reject the commit')
    assert.equal(readFileSync(env.FIXTURE_FILES, 'utf8'), 'change.txt\n')
    assert.equal(existsSync(env.FIXTURE_LATER), false)
    assert.equal(git(main, 'config', '--get', 'core.bare'), 'false')
    assert.equal(git(main, 'rev-parse', 'HEAD'), mainHead)
    assert.equal(git(main, 'show-ref'), refsBefore)
  })
}

test('namespace and attribute source do not reach later steps', (t) => {
  const { linked, env, git, mainHead } = fixture(t)
  writeFileSync(join(linked, 'change.txt'), 'intended change\n')
  git(linked, 'add', 'change.txt')
  const result = spawnSync(
    'git',
    [
      '--namespace=fixture',
      `--attr-source=${mainHead}`,
      'commit',
      '--no-gpg-sign',
      '-m',
      'intended',
    ],
    { cwd: linked, env, encoding: 'utf8' },
  )
  assert.ifError(result.error)
  assert.equal(result.status, 0, result.stdout + result.stderr)
  const laterEnv = readFileSync(env.FIXTURE_ENV, 'utf8')
    .split('\n')
    .filter((line) => /^GIT_(NAMESPACE|ATTR_SOURCE)=/.test(line))
    .join('\n')
  assert.doesNotMatch(laterEnv, /^GIT_NAMESPACE=/m)
  assert.doesNotMatch(laterEnv, /^GIT_ATTR_SOURCE=/m)
})
