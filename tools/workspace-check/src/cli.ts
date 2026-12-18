#!/usr/bin/env node
/** Command line interface for workspace API checks. @packageDocumentation */
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { runWorkspaceCheck } from './index'
import type * as sarif from 'sarif'

function formatText(log: sarif.Log): string {
  return (log.runs[0]?.results ?? [])
    .map((result) => {
      const location =
        result.locations?.[0]?.physicalLocation?.artifactLocation?.uri ?? ''
      return `${location}: ${result.level ?? 'warning'} ${result.ruleId ?? ''}: ${result.message.text ?? ''}`
    })
    .join('\n')
}

async function main(args: string[]): Promise<void> {
  let root = process.cwd()
  let output: string | undefined
  let format = 'text'
  let strict = false
  let command: string | undefined
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--strict') strict = true
    else if (arg === '--root' || arg === '--sarif' || arg === '--format') {
      const value = args[++i]
      if (!value || value.startsWith('--'))
        throw new Error(`${arg} requires a value`)
      if (arg === '--root') root = value
      else if (arg === '--sarif') output = value
      else format = value
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: workspace-check [release-tags] [--root <dir>] [--sarif <file>] [--format text|sarif] [--strict]',
      )
      return
    } else if (arg === '--version' || arg === '-V') {
      const metadata = JSON.parse(
        await fs.readFile(path.join(__dirname, '../package.json'), 'utf8'),
      ) as { version: string }
      console.log(metadata.version)
      return
    } else if (arg === 'release-tags' && !command) command = arg
    else throw new Error(`Unknown argument: ${arg ?? ''}`)
  }
  if (format !== 'text' && format !== 'sarif')
    throw new Error('--format must be text or sarif')
  const log = await runWorkspaceCheck({
    root,
    strict,
    checks: command ? ['release-tags'] : undefined,
  })
  const json = `${JSON.stringify(log, null, 2)}\n`
  if (output) await fs.writeFile(output, json)
  const rendered = format === 'sarif' ? json.trimEnd() : formatText(log)
  if (rendered) console.log(rendered)
  if (
    log.runs.some((run) =>
      run.results?.some((result) => result.level === 'error'),
    )
  )
    process.exitCode = 1
}

main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
