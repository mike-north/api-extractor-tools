// Produce one complete ESLint analysis for GitHub while keeping Nx's lint exit status.
import formatSarif from '@microsoft/eslint-formatter-sarif'
import { execFileSync, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const workspace = process.cwd()
const output = resolve(workspace, '.nx/eslint.sarif')

/** Discover the lint entry points using pnpm's workspace membership rules. */
function lintPackages() {
  const packages = JSON.parse(
    execFileSync('pnpm', ['--recursive', 'list', '--depth', '-1', '--json'], {
      encoding: 'utf8',
    }),
  )
  return packages.filter(({ path }) => {
    const manifest = JSON.parse(
      readFileSync(join(path, 'package.json'), 'utf8'),
    )
    return Boolean(manifest.scripts?.['check:eslint'])
  })
}

/** Keep report URIs independent of the CI runner and valid for paths containing spaces. */
function relativize(location) {
  const path = relative(workspace, fileURLToPath(location.uri))
  if (isAbsolute(path) || path === '..' || path.startsWith(`..${sep}`)) {
    throw new Error('ESLint reported a file outside the workspace')
  }
  location.uri = path.split(sep).map(encodeURIComponent).join('/')
}

/** Merge rule metadata and active findings into one stable Code Scanning analysis. */
function writeSarif(paths) {
  const reports = paths.map((path) => JSON.parse(readFileSync(path, 'utf8')))
  const results = reports.flatMap(({ results }) =>
    results.map(({ filePath, messages }) => ({
      filePath,
      messages: messages.map((message) =>
        message.fatal && !message.ruleId
          ? { ...message, ruleId: 'eslint/parse-error' }
          : message,
      ),
    })),
  )
  const rulesMeta = Object.assign(
    {},
    ...reports.map(({ metadata }) => metadata.rulesMeta),
    {
      'eslint/parse-error': {
        type: 'problem',
        docs: { description: 'File could not be parsed' },
      },
    },
  )

  const report = JSON.parse(formatSarif(results, { rulesMeta }))
  const [run] = report.runs
  run.invocations ??= [{ executionSuccessful: true }]
  for (const artifact of run.artifacts ?? []) relativize(artifact.location)
  const notifications = (run.invocations ?? []).flatMap(
    ({ toolConfigurationNotifications }) =>
      toolConfigurationNotifications ?? [],
  )
  for (const finding of [...run.results, ...notifications]) {
    for (const { physicalLocation } of finding.locations)
      relativize(physicalLocation.artifactLocation)
  }

  mkdirSync(dirname(output), { recursive: true })
  writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`)
  console.log(`Wrote ESLint SARIF with ${run.results.length} findings.`)
}

// An absent package report means the analysis is incomplete. Publishing an old
// or partial result could make GitHub resolve alerts we did not actually check.
rmSync(output, { force: true })
const packages = lintPackages()
if (!packages.length) throw new Error('No workspace check:eslint targets found')

// A fresh output argument makes Nx execute the lint targets while their build
// dependencies remain eligible for cache hits.
const packageReport = `.nx/eslint-${randomUUID()}.json`
const paths = packages.map(({ path }) => join(path, packageReport))
const require = createRequire(import.meta.url)
try {
  const lint = spawnSync(
    process.execPath,
    [
      require.resolve('nx/bin/nx.js'),
      'run-many',
      '-t',
      'check:eslint',
      '--format=json-with-metadata',
      `--output-file=${packageReport}`,
    ],
    { stdio: 'inherit', env: { ...process.env, NX_TUI: 'false' } },
  )
  if (lint.error) throw lint.error
  const missing = packages.filter((_, index) => !existsSync(paths[index]))
  if (missing.length) {
    console.error(
      `Missing ESLint results for ${missing.map(({ name }) => name).join(', ')}`,
    )
    process.exitCode = lint.status || 1
  } else {
    writeSarif(paths)
    process.exitCode = lint.status ?? 1
  }
} finally {
  for (const path of paths) rmSync(path, { force: true })
}
