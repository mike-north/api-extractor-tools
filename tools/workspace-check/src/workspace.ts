/** Discovers pnpm workspace manifests without traversing installed package links. */
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { glob } from 'fast-glob'
import * as yaml from 'yaml'

/** A workspace member and its built declaration entry. @internal */
interface WorkspaceMember {
  name: string
  directory: string
  entry: string
  configPath: string
  hasConfig: boolean
}

/** A discovery failure and its source file. @internal */
interface DiscoveryIssue {
  file: string
  message: string
}

/** Resolves workspace membership from manifests, including the root package. @internal */
export async function discoverWorkspace(
  root: string,
): Promise<{ members: WorkspaceMember[]; issues: DiscoveryIssue[] }> {
  const workspacePath = path.join(root, 'pnpm-workspace.yaml')
  const issues: DiscoveryIssue[] = []
  let patterns: string[]
  try {
    const workspace = yaml.parse(await fs.readFile(workspacePath, 'utf8')) as {
      packages?: unknown
    } | null
    if (
      workspace?.packages !== undefined &&
      (!Array.isArray(workspace.packages) ||
        !workspace.packages.every(
          (pattern: unknown) => typeof pattern === 'string',
        ))
    )
      throw new Error('packages must be an array of strings')
    patterns = workspace?.packages ?? ['**']
  } catch (error) {
    return {
      members: [],
      issues: [
        {
          file: workspacePath,
          message: `Could not read workspace membership: ${String(error)}`,
        },
      ],
    }
  }
  const include = patterns
    .filter((pattern) => !pattern.startsWith('!'))
    .map((pattern) => `${pattern}/package.json`)
  const exclude = patterns
    .filter((pattern) => pattern.startsWith('!'))
    .flatMap((pattern) => [
      `${pattern}/package.json`,
      `${pattern}/**/package.json`,
    ])
  const manifests = await glob([...include, ...exclude], {
    cwd: root,
    absolute: true,
    followSymbolicLinks: false,
    ignore: ['**/node_modules/**'],
  })
  try {
    await fs.access(path.join(root, 'package.json'))
    manifests.push(path.join(root, 'package.json'))
  } catch {
    /* Root package is optional. */
  }
  const members: WorkspaceMember[] = []
  for (const manifestPath of [...new Set(manifests)].sort()) {
    const directory = path.dirname(manifestPath)
    try {
      const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8')) as {
        name?: string
        types?: string
        typings?: string
      }
      if (!manifest.name) continue
      const configPath = path.join(directory, 'api-extractor.json')
      let hasConfig = true
      try {
        await fs.access(configPath)
      } catch {
        hasConfig = false
      }
      members.push({
        name: manifest.name,
        directory,
        entry: path.resolve(
          directory,
          manifest.types ?? manifest.typings ?? 'index.d.ts',
        ),
        configPath,
        hasConfig,
      })
    } catch (error) {
      issues.push({
        file: manifestPath,
        message: `Could not read workspace manifest: ${String(error)}`,
      })
    }
  }
  return { members, issues }
}
