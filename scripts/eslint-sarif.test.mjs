// Exercise the CI reporter with actual ESLint tasks in a disposable monorepo.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const repository = fileURLToPath(new URL('../', import.meta.url))
const reporter = join(repository, 'scripts/generate-eslint-sarif.mjs')
const reportPath = '.nx/eslint.sarif'

test('CI downloads the producer’s exact artifact and gives each retry its own name', () => {
  const workflow = readFileSync(
    join(repository, '.github/workflows/ci.yml'),
    'utf8',
  )
  assert.ok(workflow.includes('name: eslint-sarif-${{ github.run_attempt }}'))
  assert.ok(
    workflow.includes(
      'artifact-ids: ${{ needs.build-checks.outputs.eslint-artifact-id }}',
    ),
  )
})

test('artifact lookup rejects invalid IDs before calling the API', async () => {
  const workflow = readFileSync(
    join(repository, '.github/workflows/ci.yml'),
    'utf8',
  )
  const block = workflow.match(
    /          script: \|\n((?:            .*\n|\n)+)/,
  )?.[1]
  assert.ok(block)
  assert.doesNotMatch(block, /\$\{\{/)
  const lookup = new (Object.getPrototypeOf(async function () {}).constructor)(
    'process',
    'github',
    'context',
    'core',
    block,
  )
  const calls = []
  const github = {
    rest: {
      actions: {
        getArtifact: async (args) => {
          calls.push(args.artifact_id)
          return { data: { expired: false } }
        },
      },
    },
  }
  const context = { repo: { owner: 'owner', repo: 'repo' } }
  const core = { setOutput() {}, warning() {} }
  for (const id of [
    '',
    '0',
    '-1',
    '1.5',
    ' 1',
    '9007199254740992',
    "1');throw new Error('injected')//",
  ]) {
    await assert.rejects(
      lookup({ env: { ARTIFACT_ID: id } }, github, context, core),
      /positive safe integer/,
    )
  }
  assert.deepEqual(calls, [])
  await lookup({ env: { ARTIFACT_ID: '42' } }, github, context, core)
  assert.deepEqual(calls, [42])
})

/** Give the fixture the repository's installed tools without copying its source. */
function workspaceFixture(t) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'eslint-sarif-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  symlinkSync(
    join(repository, 'node_modules'),
    join(root, 'node_modules'),
    'dir',
  )
  put(root, 'nx.json', '{}')
  put(root, 'pnpm-workspace.yaml', 'packages:\n  - tools/*\n  - lib/*\n')
  put(
    root,
    'package.json',
    JSON.stringify({ name: 'lint-fixture', private: true }),
  )
  put(
    root,
    'eslint.config.mjs',
    'export default [{ rules: { "no-console": "warn", "no-debugger": "error" } }]\n',
  )
  return root
}

/** Write an input file while creating its containing directories. */
function put(root, path, contents) {
  const destination = join(root, path)
  mkdirSync(dirname(destination), { recursive: true })
  writeFileSync(destination, contents)
}

/** Model the same package-local lint entry point used by workspace CI. */
function lintPackage(root, path, name, script = 'eslint src') {
  put(
    root,
    `${path}/package.json`,
    JSON.stringify({ name, scripts: { 'check:eslint': script } }),
  )
}

/** Collect process diagnostics without losing the lint exit status. */
function runReporter(root) {
  const result = spawnSync(process.execPath, [reporter], {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      NX_DAEMON: 'false',
      NX_ISOLATE_PLUGINS: 'false',
      NX_NO_CLOUD: 'true',
    },
  })
  assert.ifError(result.error)
  return result
}

test('publishes one repository-relative SARIF report and preserves lint severity', (t) => {
  const root = workspaceFixture(t)
  lintPackage(root, 'tools/first', 'first')
  lintPackage(root, 'lib/second', 'second')
  put(root, 'tools/first/src/file with spaces.js', '\nconsole.log("warning")\n')
  put(root, 'lib/second/src/index.js', 'export const value = 1\n')

  const warningsOnly = runReporter(root)
  assert.equal(
    warningsOnly.status,
    0,
    warningsOnly.stdout + warningsOnly.stderr,
  )
  const path = join(root, reportPath)
  const initial = JSON.parse(readFileSync(path, 'utf8'))
  assert.equal(initial.runs[0].results.length, 1)

  put(root, 'lib/second/src/index.js', 'debugger\n')
  const hasError = runReporter(root)
  assert.equal(hasError.status, 1, hasError.stdout + hasError.stderr)
  const report = JSON.parse(readFileSync(path, 'utf8'))
  assert.equal(report.version, '2.1.0')
  assert.equal(report.runs.length, 1)
  const { driver } = report.runs[0].tool
  assert.equal(driver.name, 'ESLint')
  const findings = report.runs[0].results.map((result) => {
    const { artifactLocation, region } = result.locations[0].physicalLocation
    return [result.ruleId, result.level, artifactLocation.uri, region.startLine]
  })
  assert.deepEqual(findings.sort(), [
    ['no-console', 'warning', 'tools/first/src/file%20with%20spaces.js', 2],
    ['no-debugger', 'error', 'lib/second/src/index.js', 1],
  ])
})

test('publishes parse errors and rule violations as successful analysis results', (t) => {
  const root = workspaceFixture(t)
  lintPackage(root, 'tools/first', 'first')
  put(root, 'tools/first/src/parse.js', 'const value = ;\n')
  put(root, 'tools/first/src/rule.js', '\ndebugger\n')

  const result = runReporter(root)
  assert.equal(result.status, 1, result.stdout + result.stderr)
  const {
    runs: [run],
  } = JSON.parse(readFileSync(join(root, reportPath), 'utf8'))
  assert.equal(run.invocations[0].executionSuccessful, true)
  const findings = run.results.map(({ ruleId, level, locations }) => {
    const { artifactLocation, region } = locations[0].physicalLocation
    return [
      ruleId,
      level,
      artifactLocation.uri,
      region.startLine,
      region.startColumn,
    ]
  })
  assert.deepEqual(findings.sort(), [
    ['eslint/parse-error', 'error', 'tools/first/src/parse.js', 1, 15],
    ['no-debugger', 'error', 'tools/first/src/rule.js', 2, 1],
  ])
})

test('an incomplete run removes the old report and fails without publishing a partial analysis', (t) => {
  const root = workspaceFixture(t)
  lintPackage(root, 'tools/first', 'first')
  lintPackage(root, 'lib/second', 'second', 'node missing.mjs')
  put(root, 'tools/first/src/index.js', 'console.log("warning")\n')
  put(root, reportPath, 'previous report')

  const result = runReporter(root)
  assert.equal(result.status, 1, result.stdout + result.stderr)
  assert.equal(existsSync(join(root, reportPath)), false)
  assert.match(result.stderr, /missing ESLint results/i)
})
