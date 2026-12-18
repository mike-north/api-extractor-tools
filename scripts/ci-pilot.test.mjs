// These tests exercise the workspace commands in disposable project directories.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, normalize } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { stripVTControlCharacters } from 'node:util'
import semver from 'semver'
import ts from 'typescript'
import { parse } from 'yaml'

// Use the real tool versions while keeping every generated file in the fixture.
const workspace = fileURLToPath(new URL('../', import.meta.url))
const nodeVersion = readFileSync(
  join(workspace, '.node-version'),
  'utf8',
).trim()
const nodeRange = JSON.parse(
  readFileSync(join(workspace, 'package.json'), 'utf8'),
).engines.node

test('the CI contract rejects unsafe workflow mutations', () => {
  const source = readFileSync(
    join(workspace, '.github/workflows/ci.yml'),
    'utf8',
  )
  checkCiContract(parse(source), nodeVersion, nodeRange)
  const changedVersion = semver.inc(nodeVersion, 'patch')
  assert.ok(changedVersion)
  assert.notEqual(changedVersion, nodeVersion)
  assert.throws(() => checkCiContract(parse(source), changedVersion, nodeRange))
  const mutations = [
    source.replace(
      '      - name: Require CI lanes to succeed',
      '      - name: Require CI lanes to succeed\n        "continue-on-error": true',
    ),
    source.replace(
      '      - name: Test package entry points\n        run: pnpm test:entrypoints\n',
      '',
    ),
    source.replace(
      'test "$NODE_22_RESULT" = success\n',
      'test "$NODE_22_RESULT" = success || true\n',
    ),
    source.replace(
      '    runs-on: ubuntu-latest',
      '    continue-on-error: false\n    runs-on: ubuntu-latest',
    ),
    source.replace(
      '      - name: Checkout',
      '      - name: Checkout\n        Continue-On-Error: false',
    ),
    source.replace(
      '      - name: Build packages',
      '      - uses: actions/setup-node@v4\n        with:\n          node-version: "24"\n      - name: Build packages',
    ),
    source.replace(
      '      - name: Build packages',
      '      - run: nvm use 24\n      - name: Build packages',
    ),
    source.replace(
      '      - name: Build packages',
      '      - uses: example/install-node@v1\n      - name: Build packages',
    ),
    source
      .replace(
        '      - name: Require CI lanes to succeed',
        '      - name: Require CI lanes to succeed\n        shell: bash {0}',
      )
      .replace(
        'test "$SOURCE_CHECKS_RESULT" = success && test "$BUILD_CHECKS_RESULT" = success && test "$NODE_22_RESULT" = success',
        'test "$SOURCE_CHECKS_RESULT" = success\n          test "$BUILD_CHECKS_RESULT" = success\n          test "$NODE_22_RESULT" = success\n          echo done',
      ),
    source.replace(
      '        run: pnpm test:workspace',
      '        run: echo skipped',
    ),
    source.replace('          install-args: --engine-strict\n', ''),
    source.replace(
      '          install-args: --engine-strict\n',
      "          node-version: '99.0.0'\n          install-args: --engine-strict\n",
    ),
    source.replace(
      "          cache-key-prefix: ${{ hashFiles('ci-cache-version.txt') }}\n",
      '',
    ),
    source.replace(
      "        if: steps.changed-files.outputs.non_markdown_any_changed == 'true'",
      '        if: ${{ false }}',
    ),
    source.replace(
      '        run: pnpm test:coverage',
      '        run: echo skipped',
    ),
  ]
  for (const mutated of mutations) {
    assert.notEqual(mutated, source)
    assert.throws(() => checkCiContract(parse(mutated), nodeVersion, nodeRange))
  }
})

// The required job must faithfully report every lane and never skip runtime steps.
function checkCiContract(ci, versionFile, enginesRange) {
  assert.equal(versionFile, semver.minVersion(enginesRange)?.version)
  const lane = ci.jobs['node-22-runtime']
  const gate = ci.jobs['build-and-test']
  assert.ok(lane && gate)
  assert.equal(ci.defaults, undefined)
  assert.equal(ci.env, undefined)
  assert.deepEqual(Object.keys(lane).sort(), ['runs-on', 'steps'])
  assert.equal(lane['runs-on'], 'ubuntu-latest')
  assert.deepEqual(Object.keys(gate).sort(), [
    'if',
    'needs',
    'runs-on',
    'steps',
  ])
  assert.equal(gate['runs-on'], 'ubuntu-latest')
  // GitHub treats this key case-insensitively; no job may mask a failure.
  for (const job of Object.values(ci.jobs))
    for (const item of [job, ...(job.steps ?? [])])
      for (const key of Object.keys(item))
        assert.notEqual(key.toLowerCase(), 'continue-on-error')
  const source = ci.jobs['source-checks']
  assert.deepEqual(Object.keys(source).sort(), ['runs-on', 'steps'])
  assert.equal(source['runs-on'], 'ubuntu-latest')
  assert.deepEqual(
    source.steps.map((step) => step.name),
    [
      'Checkout',
      'Setup',
      'Check workspace',
      'Test workspace scripts',
      'Block unapproved major releases',
    ],
  )
  assert.deepEqual(
    source.steps.slice(2).map((step) => step.run),
    [
      'pnpm check:workspace',
      'pnpm test:workspace',
      'pnpm check:major-releases',
    ],
  )
  assert.match(source.steps[0].uses, /^actions\/checkout@/)
  const setup = (job, version, args) => {
    const step = job.steps.find((item) => item.name === 'Setup')
    assert.match(
      step.uses,
      /^mike-north\/actions\/setup-ts-monorepo@[0-9a-f]{40}$/,
    )
    assert.deepEqual(step.with, {
      ...(version ? { 'node-version': version } : {}),
      'cache-dependency-path': 'pnpm-lock.yaml\nci-cache-version.txt\n',
      'cache-key-prefix': "${{ hashFiles('ci-cache-version.txt') }}",
      ...(args ? { 'install-args': args } : {}),
    })
  }
  setup(source, '24')
  const build = ci.jobs['build-checks']
  assert.deepEqual(Object.keys(build).sort(), [
    'outputs',
    'permissions',
    'runs-on',
    'steps',
  ])
  assert.equal(build['runs-on'], 'ubuntu-latest')
  assert.deepEqual(
    build.steps.map((item) => item.name),
    [
      'Checkout',
      'Detect changed files',
      'Setup',
      'Build declaration-file-normalizer first',
      'Build',
      'Test Node package entry points',
      'Run ESLint and generate SARIF',
      'Preserve ESLint report for Code Scanning',
      'Check built packages',
      'Test package type assertions',
      'Test with coverage',
      'Upload coverage to Codecov',
    ],
  )
  setup(build, '24')
  const buildStepKeys = [
    ['name', 'uses', 'with'],
    ['name', 'id', 'uses', 'with'],
    ['name', 'uses', 'with'],
    ['name', 'run'],
    ['name', 'run'],
    ['name', 'run'],
    ['name', 'id', 'run'],
    ['name', 'id', 'if', 'uses', 'with'],
    ['name', 'if', 'run'],
    ['name', 'run'],
    ['name', 'if', 'run'],
    ['name', 'if', 'uses', 'with'],
  ]
  for (const [index, step] of build.steps.entries()) {
    assert.deepEqual(Object.keys(step).sort(), [...buildStepKeys[index]].sort())
  }
  assert.deepEqual(
    build.steps.filter((step) => step.run).map((step) => step.run),
    [
      'pnpm --filter @api-extractor-tools/declaration-file-normalizer build',
      'pnpm build',
      'pnpm test:entrypoints',
      'pnpm generate:eslint-sarif',
      'pnpm exec nx run-many -t check:typecheck-tests,check:api-report --exclude api-extractor-tools --parallel',
      'pnpm test:types',
      'pnpm test:coverage',
    ],
  )
  const lintCondition =
    "${{ !cancelled() && (steps.eslint.outcome == 'success' || steps.eslint.outcome == 'failure') }}"
  assert.equal(build.steps[7].if, lintCondition)
  assert.equal(build.steps[8].if, lintCondition)
  assert.equal(
    build.steps[10].if,
    "steps.changed-files.outputs.non_markdown_any_changed == 'true'",
  )
  assert.equal(
    build.steps[11].if,
    "steps.changed-files.outputs.non_markdown_any_changed == 'true'",
  )
  assert.equal(build.steps[1].id, 'changed-files')
  assert.equal(build.steps[6].id, 'eslint')
  assert.equal(build.steps[7].id, 'eslint-artifact')
  assert.deepEqual(build.permissions, {
    contents: 'read',
    'pull-requests': 'read',
  })
  assert.deepEqual(build.outputs, {
    'eslint-artifact-id': '${{ steps.eslint-artifact.outputs.artifact-id }}',
  })
  assert.match(build.steps[0].uses, /^actions\/checkout@[0-9a-f]{40}$/)
  assert.deepEqual(build.steps[0].with, { 'fetch-depth': 0 })
  assert.match(build.steps[1].uses, /^tj-actions\/changed-files@[0-9a-f]{40}$/)
  assert.deepEqual(build.steps[1].with, {
    files_yaml:
      "markdown:\n  - '**/*.md'\nnon_markdown:\n  - '**'\n  - '!**/*.md'\n",
  })
  assert.match(build.steps[7].uses, /^actions\/upload-artifact@[0-9a-f]{40}$/)
  assert.deepEqual(build.steps[7].with, {
    name: 'eslint-sarif-${{ github.run_attempt }}',
    path: '.nx/eslint.sarif',
    'include-hidden-files': true,
    'if-no-files-found': 'ignore',
  })
  assert.match(build.steps[11].uses, /^codecov\/codecov-action@[0-9a-f]{40}$/)
  assert.deepEqual(build.steps[11].with, {
    token: '${{ secrets.CODECOV_TOKEN }}',
    files:
      'tools/change-detector/coverage/coverage-final.json,\ntools/change-detector-core/coverage/coverage-final.json,\ntools/module-declaration-merger/coverage/coverage-final.json,\ntools/changeset-change-detector/coverage/coverage-final.json,\ntools/change-detector-semantic-release-plugin/coverage/coverage-final.json\n',
    flags:
      'change-detector,change-detector-core,module-declaration-merger,changeset-change-detector,change-detector-semantic-release-plugin',
    fail_ci_if_error: false,
    verbose: true,
  })
  setup(lane, undefined, '--engine-strict')
  for (const step of source.steps)
    assert.ok(
      Object.keys(step).every((key) =>
        (step.uses ? ['name', 'uses', 'with'] : ['name', 'run']).includes(key),
      ),
    )
  assert.equal(source.steps[0].with, undefined)
  assert.equal(lane.if, undefined)
  for (const step of lane.steps) assert.equal(step.if, undefined)
  // The lane has a closed set of actions and commands: arbitrary steps could
  // replace Node or alter PATH even without invoking a known version manager.
  assert.deepEqual(
    lane.steps.map((step) => step.name),
    [
      'Checkout',
      'Setup',
      'Build packages',
      'Test package runtimes',
      'Test package entry points',
    ],
  )
  assert.match(lane.steps[0].uses, /^actions\/checkout@/)
  for (const step of lane.steps) {
    const allowed = step.uses ? ['name', 'uses', 'with'] : ['name', 'run']
    assert.ok(Object.keys(step).every((key) => allowed.includes(key)))
  }
  assert.equal(lane.steps[0].with, undefined)
  for (const [name, command] of [
    ['Build packages', 'pnpm build'],
    [
      'Test package runtimes',
      'NX_TUI=false pnpm exec nx run-many -t test --exclude api-extractor-tools --parallel',
    ],
    ['Test package entry points', 'pnpm test:entrypoints'],
  ]) {
    assert.equal(
      lane.steps.filter((step) => step.name === name && step.run === command)
        .length,
      1,
      name,
    )
  }
  assert.match(gate.if, /^(?:\$\{\{\s*)?always\(\)(?:\s*\}\})?$/)
  assert.deepEqual([...gate.needs].sort(), [
    'build-checks',
    'node-22-runtime',
    'source-checks',
  ])
  assert.equal(gate.steps.length, 1)
  const step = gate.steps[0]
  assert.ok(
    Object.keys(step).every((key) =>
      ['name', 'env', 'run', 'shell'].includes(key),
    ),
  )
  assert.equal(step.if, undefined)
  const lanes = {
    SOURCE_CHECKS_RESULT: 'source-checks',
    BUILD_CHECKS_RESULT: 'build-checks',
    NODE_22_RESULT: 'node-22-runtime',
  }
  assert.deepEqual(
    Object.keys(step.env ?? {}).sort(),
    Object.keys(lanes).sort(),
  )
  for (const [variable, name] of Object.entries(lanes)) {
    assert.equal(step.env?.[variable], `\${{ needs.${name}.result }}`)
  }
  // Default bash enables errexit and pipefail; an explicit template controls
  // its own flags, so run the same script file through that template.
  const dir = mkdtempSync(join(tmpdir(), 'ci-gate-'))
  const script = join(dir, 'gate.sh')
  writeFileSync(script, step.run)
  const shell = step.shell ?? 'bash -e -o pipefail {0}'
  const parts = shell.trim().split(/\s+/)
  assert.equal(parts[0], 'bash')
  assert.equal(parts.filter((part) => part === '{0}').length, 1)
  const run = (env) => {
    const result = spawnSync(
      'bash',
      parts.slice(1).map((part) => (part === '{0}' ? script : part)),
      { env: { ...process.env, ...env } },
    )
    assert.ifError(result.error)
    assert.notEqual(result.status, null)
    return result.status
  }
  const success = Object.fromEntries(
    Object.keys(lanes).map((key) => [key, 'success']),
  )
  try {
    assert.equal(run(success), 0)
    for (const a of ['success', 'failure', 'cancelled', 'skipped'])
      for (const b of ['success', 'failure', 'cancelled', 'skipped'])
        for (const c of ['success', 'failure', 'cancelled', 'skipped'])
          if ([a, b, c].some((result) => result !== 'success'))
            assert.notEqual(
              run({
                SOURCE_CHECKS_RESULT: a,
                BUILD_CHECKS_RESULT: b,
                NODE_22_RESULT: c,
              }),
              0,
              `${a}, ${b}, ${c}`,
            )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('the required CI check includes the supported Node runtime lane', () => {
  checkCiContract(
    parse(readFileSync(join(workspace, '.github/workflows/ci.yml'), 'utf8')),
    nodeVersion,
    nodeRange,
  )
})

/** Lay out only the files needed by a command so the real checkout is never modified. */
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'ci-pilot-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

/** Create a fixture file and any parents it needs. */
function put(root, relativePath, contents) {
  const path = join(root, relativePath)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, contents)
  return path
}

function copy(root, relativePath) {
  return put(root, relativePath, readFileSync(join(workspace, relativePath)))
}

function nxFixture(t) {
  const root = fixture(t)
  for (const path of [
    'nx.json',
    'pnpm-workspace.yaml',
    'ci-cache-version.txt',
  ]) {
    copy(root, path)
  }
  put(root, 'package.json', JSON.stringify({ name: 'fixture', private: true }))
  put(root, '.gitignore', 'node_modules/\ndist/\ntemp/\n.nx/\n')
  symlinkSync(
    join(workspace, 'node_modules'),
    join(root, 'node_modules'),
    'dir',
  )
  execFileSync('git', ['init', '--quiet'], { cwd: root })
  return root
}

function runNx(root, target, env = {}) {
  return execFileSync(
    process.execPath,
    [
      join(workspace, 'node_modules/nx/bin/nx.js'),
      'run',
      target,
      '--outputStyle=static',
    ],
    {
      cwd: root,
      encoding: 'utf8',
      stdio: 'pipe',
      env: {
        ...process.env,
        NX_DAEMON: 'false',
        NX_TUI: 'false',
        NX_NO_CLOUD: 'true',
        NX_WORKSPACE_DATA_DIRECTORY: join(root, '.nx/workspace-data'),
        NX_CACHE_DIRECTORY: join(root, '.nx/cache'),
        ...env,
      },
    },
  )
}

function commitFixture(root, message) {
  execFileSync(
    'git',
    [
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.com',
      'commit',
      '--quiet',
      '--no-gpg-sign',
      '--allow-empty',
      '-m',
      message,
    ],
    { cwd: root },
  )
}

for (const [script, command, exitCode] of [
  ['changeset:auto', 'generate', 0],
  ['changeset:validate', 'validate', 1],
]) {
  test(`${script} forwards arguments and preserves the CLI exit status`, (t) => {
    const root = join(fixture(t), 'workspace with spaces')
    put(root, 'package.json', readFileSync(join(workspace, 'package.json')))
    put(
      root,
      'tools/changeset-change-detector/dist/cli.js',
      `console.log(JSON.stringify(process.argv.slice(2)))\nprocess.exitCode = ${exitCode}\n`,
    )

    // Use pnpm's JS entry when available, including when pnpm is a .cmd shim.
    const pnpm = process.env.npm_execpath ?? 'pnpm'
    const pnpmIsScript = /\.[cm]?js$/i.test(pnpm)
    const args = [
      '--base',
      'example@1.0.0-rc.1',
      '--summary',
      'API with spaces',
    ]
    const result = spawnSync(
      pnpmIsScript ? process.execPath : pnpm,
      pnpmIsScript ? [pnpm, script, ...args] : [script, ...args],
      { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    )
    assert.ifError(result.error)
    assert.equal(result.status, exitCode, result.stderr)
    assert.ok(
      result.stdout.split(/\r?\n/).includes(JSON.stringify([command, ...args])),
      result.stdout + result.stderr,
    )
  })
}

test('changing the isolated runtime fixture invalidates cached package tests', (t) => {
  const root = fixture(t)
  for (const path of [
    'nx.json',
    'ci-cache-version.txt',
    'pnpm-workspace.yaml',
  ]) {
    put(root, path, readFileSync(join(workspace, path)))
  }
  put(root, 'package.json', JSON.stringify({ name: 'runtime-cache-fixture' }))
  put(
    root,
    'tools/example/package.json',
    JSON.stringify({
      name: 'example',
      scripts: { test: 'node ../../scripts/runtime-package-fixture.mjs' },
    }),
  )
  symlinkSync(
    join(workspace, 'node_modules'),
    join(root, 'node_modules'),
    'junction',
  )

  const env = {
    ...process.env,
    NX_DAEMON: 'false',
    NX_ISOLATE_PLUGINS: 'false',
    NX_CACHE_DIRECTORY: join(root, 'cache'),
    NX_WORKSPACE_DATA_DIRECTORY: join(root, 'workspace-data'),
  }
  const nx = join(workspace, 'node_modules/nx/bin/nx.js')
  const args = [
    nx,
    'run',
    'example:test',
    '--skipRemoteCache',
    '--outputStyle=static',
  ]
  const options = {
    cwd: root,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }
  const helper = 'scripts/runtime-package-fixture.mjs'
  const marker = join(root, 'tools/example/marker.txt')
  put(
    root,
    helper,
    'import { writeFileSync } from "node:fs"\nwriteFileSync("marker.txt", "original")\n',
  )
  const initial = spawnSync(process.execPath, args, options)
  assert.ifError(initial.error)
  assert.equal(initial.status, 0, initial.stdout + initial.stderr)
  assert.equal(readFileSync(marker, 'utf8'), 'original')

  put(
    root,
    helper,
    'import { writeFileSync } from "node:fs"\nwriteFileSync("marker.txt", "changed")\nprocess.exitCode = 43\n',
  )
  const changed = spawnSync(process.execPath, args, options)
  assert.ifError(changed.error)
  assert.equal(changed.status, 1, changed.stdout + changed.stderr)
  assert.equal(readFileSync(marker, 'utf8'), 'changed')
})

test('workspace clean removes untracked generator output and keeps tracked and handwritten files', (t) => {
  const root = fixture(t)
  const doc =
    '<!-- Do not edit this file. It is automatically generated by API Documenter. -->\r\n'
  const report =
    '## API Report File for "example"\r\n\r\n> Do not edit this file. It is a report generated by [API Extractor](https://api-extractor.com/).\r\n'
  const obsoleteDoc = put(root, 'docs/example.removed.md', doc)
  const obsoleteReport = put(root, 'api-reports/example.api.md', report)
  const trackedDoc = put(root, 'docs/index.md', doc)
  const trackedReport = put(root, 'api-reports/kept.api.md', report)
  const notes = put(root, 'docs/notes.md', 'Handwritten notes\n')
  const unrelatedReport = put(
    root,
    'api-reports/notes.api.md',
    'Handwritten notes\n',
  )
  const outside = put(root, 'outside.md', doc)
  const linkedDoc = join(root, 'docs/symlink.md')
  symlinkSync(outside, linkedDoc)
  const scriptPath = 'scripts/clean-api-scratch.mjs'
  put(root, scriptPath, readFileSync(join(workspace, scriptPath)))
  execFileSync('git', ['init', '--quiet'], { cwd: root })
  execFileSync('git', ['add', 'docs/index.md', 'api-reports/kept.api.md'], {
    cwd: root,
  })

  for (let attempt = 0; attempt < 2; attempt += 1) {
    execFileSync(process.execPath, [scriptPath], { cwd: root })
  }

  assert.equal(existsSync(obsoleteDoc), false)
  assert.equal(existsSync(obsoleteReport), false)
  for (const path of [
    trackedDoc,
    trackedReport,
    notes,
    unrelatedReport,
    outside,
    linkedDoc,
  ]) {
    assert.equal(existsSync(path), true, `expected to preserve ${path}`)
  }
})

test('API artifact generation preserves a stale baseline for the strict check', (t) => {
  const root = fixture(t)
  const project = join(root, 'tools/example')
  const config = 'api-extractor-base.json'
  put(root, config, readFileSync(join(workspace, config)))
  put(
    project,
    'package.json',
    JSON.stringify({
      name: 'example',
      version: '0.0.0',
      types: 'dist/index.d.ts',
    }),
  )
  put(
    project,
    'tsconfig.json',
    JSON.stringify({
      compilerOptions: { skipLibCheck: true },
      include: ['dist/index.d.ts'],
    }),
  )
  put(
    project,
    'api-extractor.json',
    JSON.stringify({
      extends: '../../api-extractor-base.json',
      mainEntryPointFilePath: '<projectFolder>/dist/index.d.ts',
    }),
  )
  put(
    project,
    'dist/index.d.ts',
    '/** Current interface. @public */\nexport interface Current {}\n',
  )
  const baseline = 'Outdated API report\n'
  const reportPath = put(root, 'api-reports/example.api.md', baseline)
  const normalizerModules = join(
    workspace,
    'tools/declaration-file-normalizer/node_modules',
  )
  symlinkSync(normalizerModules, join(project, 'node_modules'), 'dir')
  const packageJson = JSON.parse(
    readFileSync(
      join(workspace, 'tools/declaration-file-normalizer/package.json'),
      'utf8',
    ),
  )
  const artifactScript = packageJson.scripts['build:api-artifacts']
  const scriptPath = 'scripts/run-api-extractor.mjs'
  put(root, scriptPath, readFileSync(join(workspace, scriptPath)))
  const env = {
    ...process.env,
    PATH: `${join(normalizerModules, '.bin')}${delimiter}${process.env.PATH}`,
  }

  execFileSync(artifactScript, {
    cwd: project,
    env,
    shell: true,
    stdio: 'pipe',
  })

  assert.equal(readFileSync(reportPath, 'utf8'), baseline)
  const model = join(root, 'temp/example.api.json')
  const rollup = join(project, 'dist/example-public.d.ts')
  assert.equal(existsSync(model), true)
  assert.equal(existsSync(rollup), true)

  // A validation task can run alongside consumers of the already-built artifacts.
  writeFileSync(model, 'existing doc model')
  writeFileSync(rollup, 'existing declaration rollup')
  const check = spawnSync(packageJson.scripts['check:api-report'], {
    cwd: project,
    env,
    encoding: 'utf8',
    shell: true,
  })
  assert.equal(check.status, 1, check.stderr)
  assert.match(check.stdout + check.stderr, /changed the API signature/)
  assert.equal(readFileSync(reportPath, 'utf8'), baseline)
  assert.equal(readFileSync(model, 'utf8'), 'existing doc model')
  assert.equal(readFileSync(rollup, 'utf8'), 'existing declaration rollup')

  // Only explicit report generation can replace the baseline. Artifact writers
  // remain separate even when Nx runs generation for several packages at once.
  execFileSync(packageJson.scripts['generate:api-report'], {
    cwd: project,
    env,
    shell: true,
    stdio: 'pipe',
  })
  assert.match(readFileSync(reportPath, 'utf8'), /export interface Current/)
  assert.equal(readFileSync(model, 'utf8') === 'existing doc model', true)
  assert.equal(
    readFileSync(rollup, 'utf8') === 'existing declaration rollup',
    true,
  )
})

test('demo builds invalidate the cache when Vite inputs change', (t) => {
  const root = nxFixture(t)
  const projectPath = 'tools/demo-site'
  const project = join(root, projectPath)
  put(
    root,
    'tools/change-detector-core/package.json',
    JSON.stringify({
      name: '@api-extractor-tools/change-detector-core',
      version: '1.0.0',
    }),
  )
  const dependencyType = put(
    root,
    'tools/change-detector-core/src/types.ts',
    'export type Value = string\n',
  )
  const manifest = JSON.parse(
    readFileSync(copy(root, `${projectPath}/package.json`), 'utf8'),
  )
  const config = copy(root, `${projectPath}/vite.config.ts`)
  copy(root, `${projectPath}/build-id.mjs`)
  symlinkSync(
    join(workspace, projectPath, 'node_modules'),
    join(project, 'node_modules'),
    'dir',
  )
  put(
    project,
    'tsconfig.json',
    JSON.stringify({
      compilerOptions: {
        noEmit: true,
        module: 'ESNext',
        target: 'ES2020',
        types: [],
      },
      include: ['src'],
    }),
  )
  put(
    project,
    'src/index.ts',
    `/// <reference types="vite/client" />
import type { Value } from '../../change-detector-core/src/types'
const value: Value = 'valid'
declare const __BUILD_ID__: string
document.body.dataset.build = __BUILD_ID__ + value.slice(0, 0)
document.body.dataset.mode = import.meta.env.PROD ? 'production' : 'development'
`,
  )
  const html =
    '<title>Demo</title><script type="module" src="/src/index.ts"></script>\n'
  put(project, 'index.html', html)
  const build = `${manifest.name}:build`
  const buildDemo = (NODE_ENV = 'production') =>
    runNx(root, build, { NODE_ENV })
  const outputHtml = join(project, 'dist/index.html')
  const readBundle = () => {
    const bundle = readFileSync(outputHtml, 'utf8').match(
      /src="\/[^"]+\/(assets\/[^" ]+\.js)"/,
    )?.[1]
    assert.ok(bundle, 'expected a JavaScript bundle in the compiled HTML')
    return readFileSync(join(project, 'dist', bundle), 'utf8')
  }
  buildDemo()
  assert.match(readBundle(), /\.build="unknown"/)
  commitFixture(root, 'Initial commit')
  buildDemo()
  assert.match(buildDemo(), /\[local cache\]/)
  assert.match(readBundle(), /\.mode="production"/)
  writeFileSync(dependencyType, 'export type Value = number\n')
  assert.throws(() => buildDemo(), { status: 1 })
  writeFileSync(dependencyType, 'export type Value = string\n')

  buildDemo('development')
  assert.match(readBundle(), /\.mode="development"/)

  const marker = 'New public asset\n'
  put(project, 'public/nested/marker.txt', marker)
  buildDemo()
  assert.equal(
    readFileSync(join(project, 'dist/nested/marker.txt'), 'utf8'),
    marker,
  )

  put(project, 'index.html', html.replace('Demo', 'Updated demo'))
  buildDemo()
  assert.match(readFileSync(outputHtml, 'utf8'), /<title>Updated demo<\/title>/)

  writeFileSync(
    config,
    readFileSync(config, 'utf8').replace(
      "base: '/api-extractor-tools/'",
      "base: '/updated-base/'",
    ),
  )
  buildDemo()
  assert.match(
    readFileSync(outputHtml, 'utf8'),
    /src="\/updated-base\/assets\//,
  )

  commitFixture(root, 'Update revision')
  const revision = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
    cwd: root,
    encoding: 'utf8',
  }).trim()
  buildDemo()
  assert.ok(readBundle().includes(revision))
})

test('standalone type assertions detect changes to a workspace dependency on a warm cache', (t) => {
  const root = nxFixture(t)
  const dependency = join(root, 'tools/dependency')
  const consumer = join(root, 'tools/consumer')
  const tsdModules = join(workspace, 'tools/extractor-lib/node_modules')
  for (const [project, name] of [
    [dependency, 'dependency'],
    [consumer, 'consumer'],
  ]) {
    put(
      project,
      'package.json',
      JSON.stringify({
        name,
        version: '0.0.0',
        types: 'dist/index.d.ts',
        scripts: {
          build: 'tsc',
          ...(name === 'consumer' && {
            'test:types':
              'tsd --files test/index.test-d.ts > type-check.log 2>&1',
          }),
        },
        ...(name === 'consumer' && {
          dependencies: { dependency: 'workspace:*' },
        }),
      }),
    )
    put(
      project,
      'tsconfig.json',
      JSON.stringify({
        compilerOptions: { declaration: true, outDir: 'dist', types: [] },
        include: ['src'],
      }),
    )
  }
  const entry = put(
    dependency,
    'src/index.ts',
    "export const value: string = 'ok'\n",
  )
  put(consumer, 'src/index.ts', 'export {}\n')
  put(
    consumer,
    'test/index.test-d.ts',
    "import { expectType } from 'tsd'\nimport { value } from 'dependency'\nexpectType<string>(value)\n",
  )
  const modules = join(consumer, 'node_modules')
  mkdirSync(modules, { recursive: true })
  symlinkSync(dependency, join(modules, 'dependency'), 'dir')
  symlinkSync(join(tsdModules, 'tsd'), join(modules, 'tsd'), 'dir')
  symlinkSync(
    join(workspace, 'node_modules/typescript'),
    join(modules, 'typescript'),
    'dir',
  )
  symlinkSync(join(tsdModules, '.bin'), join(modules, '.bin'), 'dir')

  runNx(root, 'consumer:test:types')
  assert.match(
    runNx(root, 'consumer:test:types'),
    /dependency:build\s+\[local cache\]/,
  )
  writeFileSync(entry, 'export const value: number = 1\n')
  assert.throws(() => runNx(root, 'consumer:test:types'), { status: 1 })
  assert.match(
    stripVTControlCharacters(
      readFileSync(join(consumer, 'type-check.log'), 'utf8'),
    ),
    /Argument of type number is not assignable to parameter of type string/,
  )
})

test('a warm API report check preserves the declared package types', (t) => {
  const root = nxFixture(t)
  const project = join(root, 'tools/example')
  copy(root, 'scripts/run-api-extractor.mjs')
  copy(root, 'api-extractor-base.json')
  mkdirSync(join(root, 'api-reports'))
  const { scripts } = JSON.parse(
    readFileSync(
      join(workspace, 'tools/module-declaration-merger/package.json'),
      'utf8',
    ),
  )
  const types = 'dist/example-public.d.ts'
  put(
    project,
    'package.json',
    JSON.stringify({
      name: 'example',
      version: '0.0.0',
      types,
      scripts: {
        build: 'tsc',
        'build:api-artifacts': scripts['build:api-artifacts'],
        'check:api-report': scripts['check:api-report'],
        'generate:api-report': scripts['generate:api-report'],
      },
    }),
  )
  put(
    project,
    'src/index.ts',
    `/** The public interface. @public */
interface Model { value: string }
export { Model as Example }

/** A preview interface. @alpha */
export interface Preview { draft: boolean }
`,
  )
  put(
    project,
    'tsconfig.json',
    JSON.stringify({
      compilerOptions: {
        declaration: true,
        outDir: 'dist',
        skipLibCheck: true,
        types: [],
      },
      include: ['src'],
    }),
  )
  put(
    project,
    'api-extractor.json',
    JSON.stringify({
      extends: '../../api-extractor-base.json',
      mainEntryPointFilePath: '<projectFolder>/dist/index.d.ts',
    }),
  )
  symlinkSync(
    join(workspace, 'tools/module-declaration-merger/node_modules'),
    join(project, 'node_modules'),
    'dir',
  )
  mkdirSync(join(root, 'consumer/node_modules'), { recursive: true })
  symlinkSync(project, join(root, 'consumer/node_modules/example'), 'dir')
  const consumers = [
    ['mts', ts.ModuleKind.ESNext],
    ['cts', ts.ModuleKind.CommonJS],
  ].map(([extension, mode]) => ({
    mode,
    file: put(
      root,
      `consumer/index.${extension}`,
      "import type { Example } from 'example'\n",
    ),
  }))
  const assertTypes = () => {
    for (const { file, mode } of consumers) {
      const resolved = ts.resolveModuleName(
        'example',
        file,
        { moduleResolution: ts.ModuleResolutionKind.NodeNext },
        ts.sys,
        undefined,
        undefined,
        mode,
      ).resolvedModule
      assert.ok(
        resolved,
        `expected the declared rollup to resolve from ${file}`,
      )
      assert.equal(normalize(resolved.resolvedFileName), join(project, types))
    }
    const publicTypes = readFileSync(join(project, types), 'utf8')
    assert.match(publicTypes, /\bExample\b/)
    assert.doesNotMatch(publicTypes, /interface Preview/)
    assert.match(
      readFileSync(join(project, 'dist/example-alpha.d.ts'), 'utf8'),
      /interface Preview/,
    )
  }

  runNx(root, 'example:generate:api-report')
  assertTypes()
  const report = join(root, 'api-reports/example.api.md')
  const baseline = readFileSync(report, 'utf8')

  const check = runNx(root, 'example:check:api-report')
  assert.match(check, /example:build\s+\[local cache\]/)
  assertTypes()
  assert.equal(readFileSync(report, 'utf8'), baseline)
})

test('the required CI build lane runs standalone type assertions', () => {
  const jobs = parse(
    readFileSync(join(workspace, '.github/workflows/ci.yml'), 'utf8'),
  ).jobs
  const step = jobs['build-checks'].steps.find(
    (item) => item.run === 'pnpm test:types',
  )
  assert.ok(step)
  assert.equal(step.if, undefined)
  assert.ok(!step['continue-on-error'])
  assert.ok(jobs['build-and-test'].needs.includes('build-checks'))
})

test('extractor-lib typechecks its compiler tests and package type assertions', () => {
  const tests = join(workspace, 'tools/extractor-lib/test')
  const config = ts.readConfigFile(
    join(tests, 'tsconfig.json'),
    ts.sys.readFile,
  )
  assert.equal(config.error, undefined)
  const { fileNames } = ts.parseJsonConfigFileContent(
    config.config,
    ts.sys,
    tests,
  )
  for (const file of ['compiler/program-factory.test.ts', 'types.test-d.ts']) {
    assert.ok(
      fileNames.map(normalize).includes(join(tests, file)),
      `expected the test typecheck to include ${file}`,
    )
  }
})

test('a warm declaration build reruns when the normalizer changes', (t) => {
  const root = fixture(t)
  const normalizer = 'tools/declaration-file-normalizer'
  const merger = 'tools/module-declaration-merger'
  const readWorkspace = (path) => readFileSync(join(workspace, path), 'utf8')
  const normalizerName = JSON.parse(
    readWorkspace(`${normalizer}/package.json`),
  ).name
  const mergerPackage = JSON.parse(readWorkspace(`${merger}/package.json`))

  put(root, 'nx.json', readWorkspace('nx.json'))
  put(
    root,
    'package.json',
    JSON.stringify({ name: 'workspace', private: true }),
  )
  put(root, 'pnpm-workspace.yaml', "packages: ['tools/*']\n")
  put(
    root,
    `${normalizer}/package.json`,
    JSON.stringify({
      name: normalizerName,
      scripts: { build: 'node --version' },
    }),
  )
  put(
    root,
    `${merger}/package.json`,
    JSON.stringify({
      name: mergerPackage.name,
      nx: mergerPackage.nx,
      devDependencies: { [normalizerName]: 'workspace:*' },
      scripts: {
        build: 'node build.cjs',
      },
    }),
  )
  put(
    root,
    `${merger}/build.cjs`,
    `const fs = require('node:fs');
    fs.mkdirSync('dist', { recursive: true });
    fs.copyFileSync('../declaration-file-normalizer/src/marker.txt', 'dist/index.d.ts');`,
  )
  symlinkSync(
    join(workspace, 'node_modules'),
    join(root, 'node_modules'),
    'dir',
  )
  const input = `${normalizer}/src/marker.txt`
  const output = join(root, merger, 'dist/index.d.ts')
  const nx = join(workspace, 'node_modules/nx/bin/nx.js')
  const build = () =>
    execFileSync(process.execPath, [nx, 'run', `${mergerPackage.name}:build`], {
      cwd: root,
      env: {
        ...process.env,
        NX_CACHE_DIRECTORY: join(root, '.nx/cache'),
        NX_DAEMON: 'false',
        NX_DISABLE_NX_CACHE: 'false',
        NX_ISOLATE_PLUGINS: 'false',
        NX_SKIP_NX_CACHE: 'false',
        NX_TUI: 'false',
        NX_WORKSPACE_DATA_DIRECTORY: join(root, '.nx/workspace-data'),
      },
    })

  put(root, input, 'before')
  build()
  // Fixture state must remain separate from any cache inherited from CI.
  assert.equal(existsSync(join(root, '.nx/cache')), true)
  assert.equal(existsSync(join(root, '.nx/workspace-data')), true)
  assert.equal(readFileSync(output, 'utf8'), 'before')

  put(root, input, 'after')
  build()
  assert.equal(readFileSync(output, 'utf8'), 'after')
})

test('a cached consumer test reruns when its workspace dependency changes', (t) => {
  const root = nxFixture(t)
  put(
    root,
    'tools/dependency/package.json',
    JSON.stringify({
      name: 'dependency',
      version: '1.0.0',
      dependencies: { leaf: 'workspace:*' },
    }),
  )
  put(
    root,
    'tools/leaf/package.json',
    JSON.stringify({ name: 'leaf', version: '1.0.0' }),
  )
  const leaf = put(root, 'tools/leaf/src/value.txt', 'valid')
  const input = put(root, 'tools/dependency/src/value.txt', 'valid')
  put(
    root,
    'tools/consumer/package.json',
    JSON.stringify({
      name: 'consumer',
      version: '1.0.0',
      dependencies: { dependency: 'workspace:*' },
      scripts: { test: 'node verify.cjs' },
    }),
  )
  put(
    root,
    'tools/consumer/verify.cjs',
    "const fs = require('fs'); if (['../dependency/src/value.txt', '../leaf/src/value.txt'].some(p => fs.readFileSync(p, 'utf8') !== 'valid')) process.exit(42)\n",
  )
  runNx(root, 'consumer:test')
  assert.match(
    stripVTControlCharacters(runNx(root, 'consumer:test')),
    /Nx read the output from the cache/,
  )
  writeFileSync(input, 'invalid')
  assert.throws(() => runNx(root, 'consumer:test'), { status: 1 })
  writeFileSync(input, 'valid')
  writeFileSync(leaf, 'invalid')
  assert.throws(() => runNx(root, 'consumer:test'), { status: 1 })
})

test('README changes invalidate tests that consume a relocated dependency', (t) => {
  const root = nxFixture(t)
  const dependency = '@api-extractor-tools/change-detector-core'
  put(
    root,
    'tools/relocated-core/package.json',
    JSON.stringify({ name: dependency, version: '1.0.0' }),
  )
  const readme = put(root, 'tools/relocated-core/README.md', 'valid')
  const demoNx = JSON.parse(
    readFileSync(join(workspace, 'tools/demo-site/package.json'), 'utf8'),
  ).nx
  for (const [name, nx] of [
    ['cli-consumer', undefined],
    ['demo-consumer', demoNx],
  ]) {
    put(
      root,
      `tools/${name}/package.json`,
      JSON.stringify({
        name,
        version: '1.0.0',
        dependencies: { [dependency]: 'workspace:*' },
        scripts: {
          test: 'node verify.cjs',
          'test:coverage': 'node verify.cjs',
        },
        ...(nx ? { nx } : {}),
      }),
    )
    put(
      root,
      `tools/${name}/verify.cjs`,
      "if (require('fs').readFileSync('../relocated-core/README.md', 'utf8') !== 'valid') process.exit(42)\n",
    )
    for (const target of ['test', 'test:coverage']) {
      runNx(root, `${name}:${target}`)
      assert.match(
        stripVTControlCharacters(runNx(root, `${name}:${target}`)),
        /Nx read the output from the cache/,
      )
    }
  }
  writeFileSync(readme, 'invalid')
  for (const name of ['cli-consumer', 'demo-consumer'])
    for (const target of ['test', 'test:coverage'])
      assert.throws(() => runNx(root, `${name}:${target}`), { status: 1 })
})

test('a cached test reruns when the Node runtime version changes', (t) => {
  const root = nxFixture(t)
  put(
    root,
    'tools/consumer/package.json',
    JSON.stringify({
      name: 'consumer',
      version: '1.0.0',
      scripts: { test: 'node -e "console.log(123)"' },
    }),
  )
  const bin = join(root, 'bin')
  mkdirSync(bin)
  const shim = put(
    root,
    'bin/node',
    `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "$FAKE_NODE_VERSION"; else exec "${process.execPath}" "$@"; fi\n`,
  )
  chmodSync(shim, 0o755)
  const env = {
    PATH: `${bin}${delimiter}${process.env.PATH}`,
    FAKE_NODE_VERSION: 'v22.13.0',
  }
  runNx(root, 'consumer:test', env)
  assert.match(
    stripVTControlCharacters(runNx(root, 'consumer:test', env)),
    /Nx read the output from the cache/,
  )
  assert.doesNotMatch(
    stripVTControlCharacters(
      runNx(root, 'consumer:test', { ...env, FAKE_NODE_VERSION: 'v24.0.0' }),
    ),
    /Nx read the output from the cache/,
  )
})

test('generated version files do not spoil warm build and test results', (t) => {
  const root = nxFixture(t)
  const manifest = (version) =>
    JSON.stringify({
      name: 'dependency',
      version,
      scripts: { build: 'node build.cjs' },
    })
  const packagePath = put(
    root,
    'tools/dependency/package.json',
    manifest('1.0.0'),
  )
  const generator = put(
    root,
    'tools/dependency/build.cjs',
    `const fs = require('fs');
const version = require('./package.json').version;
fs.writeFileSync('src/version.ts', version);
fs.mkdirSync('dist', { recursive: true });
fs.writeFileSync('dist/version.txt', version);
`,
  )
  const versionFile = put(root, 'tools/dependency/src/version.ts', 'stale')
  put(
    root,
    'tools/consumer/package.json',
    JSON.stringify({
      name: 'consumer',
      version: '1.0.0',
      dependencies: { dependency: 'workspace:*' },
      scripts: { build: 'node build.cjs', test: 'node test.cjs' },
    }),
  )
  put(
    root,
    'tools/consumer/build.cjs',
    "const fs = require('fs'); fs.mkdirSync('dist', {recursive:true}); fs.copyFileSync('../dependency/dist/version.txt', 'dist/version.txt')\n",
  )
  put(
    root,
    'tools/consumer/test.cjs',
    "const fs = require('fs'); if (fs.readFileSync('dist/version.txt', 'utf8') !== require('../dependency/package.json').version) process.exit(1)\n",
  )
  execFileSync('git', ['add', '--all'], { cwd: root })
  runNx(root, 'consumer:test')
  assert.equal(readFileSync(versionFile, 'utf8'), '1.0.0')
  const warm = stripVTControlCharacters(runNx(root, 'consumer:test'))
  assert.match(
    warm,
    /cache instead of running the command for 3 out of 3 tasks/,
  )
  writeFileSync(packagePath, manifest('1.0.1'))
  const changed = stripVTControlCharacters(runNx(root, 'consumer:test'))
  assert.doesNotMatch(changed, /Nx read the output from the cache/)
  assert.equal(readFileSync(versionFile, 'utf8'), '1.0.1')
  writeFileSync(
    generator,
    `${readFileSync(generator, 'utf8')}\n// Generator change\n`,
  )
  const generatorChange = stripVTControlCharacters(runNx(root, 'consumer:test'))
  assert.doesNotMatch(generatorChange, /Nx read the output from the cache/)
})

test('lint and typechecking invalidate cached results when live version files change', (t) => {
  const root = nxFixture(t)
  const version = put(root, 'tools/eslint-plugin/src/version.ts', 'valid')
  put(root, 'tools/example/src/version.ts', 'valid')
  const own = join(root, 'tools/example/src/version.ts')
  put(
    root,
    'tools/example/package.json',
    JSON.stringify({
      name: 'example',
      version: '1.0.0',
      scripts: {
        'check:eslint': 'node check.cjs',
        'check:typecheck-tests': 'node check.cjs',
      },
    }),
  )
  put(
    root,
    'tools/example/check.cjs',
    "const fs = require('fs'); if (['../eslint-plugin/src/version.ts', 'src/version.ts'].some(p => fs.readFileSync(p, 'utf8') !== 'valid')) process.exit(1)\n",
  )
  for (const target of ['check:eslint', 'check:typecheck-tests']) {
    runNx(root, `example:${target}`)
    assert.match(
      stripVTControlCharacters(runNx(root, `example:${target}`)),
      /Nx read the output from the cache/,
    )
  }
  writeFileSync(version, 'broken')
  assert.throws(() => runNx(root, 'example:check:eslint'), { status: 1 })
  writeFileSync(version, 'valid')
  writeFileSync(own, 'broken')
  assert.throws(() => runNx(root, 'example:check:typecheck-tests'), {
    status: 1,
  })
})

test('warm plugin builds restore the version from the package manifest', (t) => {
  const root = fixture(t)
  const packages = [
    'eslint-plugin',
    'input-processor-protobuf',
    'plugin-json-schema',
    'plugin-openapi',
  ]
  const staleVersion = "export const VERSION = '1.2.3-alpha.2'\n"
  const currentVersion = '1.2.3'
  for (const path of ['nx.json', 'pnpm-workspace.yaml']) {
    put(root, path, readFileSync(join(workspace, path)))
  }
  put(root, 'package.json', JSON.stringify({ name: 'fixture', private: true }))
  symlinkSync(
    join(workspace, 'node_modules'),
    join(root, 'node_modules'),
    'junction',
  )

  const sources = packages.map((name) => {
    const path = `tools/${name}`
    const original = JSON.parse(
      readFileSync(join(workspace, path, 'package.json'), 'utf8'),
    )
    put(
      root,
      `${path}/package.json`,
      JSON.stringify({
        name: original.name,
        version: currentVersion,
        scripts: { build: original.scripts['inject-version'] },
        nx: original.nx,
      }),
    )
    put(
      root,
      `${path}/scripts/inject-version.mjs`,
      readFileSync(join(workspace, path, 'scripts/inject-version.mjs')),
    )
    return put(root, `${path}/src/version.ts`, staleVersion)
  })
  const build = () =>
    execFileSync(
      process.execPath,
      [
        join(workspace, 'node_modules/nx/bin/nx.js'),
        'run-many',
        '-t',
        'build',
        '--exclude',
        'fixture',
      ],
      {
        cwd: root,
        encoding: 'utf8',
        env: {
          ...process.env,
          NX_CACHE_DIRECTORY: join(root, '.nx/cache'),
          NX_DAEMON: 'false',
          NX_DISABLE_NX_CACHE: 'false',
          NX_ISOLATE_PLUGINS: 'false',
          NX_SKIP_NX_CACHE: 'false',
          NX_WORKSPACE_DATA_DIRECTORY: join(root, '.nx/workspace-data'),
        },
      },
    )

  build()
  for (const source of sources) {
    assert.match(readFileSync(source, 'utf8'), /VERSION = '1\.2\.3'/)
    writeFileSync(source, staleVersion)
  }
  assert.match(
    stripVTControlCharacters(build()),
    new RegExp(
      `from the cache .*${packages.length} out of ${packages.length} tasks`,
    ),
  )
  for (const source of sources) {
    assert.match(readFileSync(source, 'utf8'), /VERSION = '1\.2\.3'/)
  }
})
