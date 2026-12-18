import { afterAll, describe, expect, it } from 'vitest'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { execFileSync } from 'node:child_process'
import { Extractor, ExtractorConfig } from '@microsoft/api-extractor'
import { runWorkspaceCheck } from '../src/index'

const roots: string[] = []
afterAll(async () => {
  await Promise.all(
    roots.map((root) => fs.rm(root, { recursive: true, force: true })),
  )
})

async function fixture(
  source: string,
  entry: string,
  bundled = false,
): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'workspace-check-'))
  roots.push(root)
  await fs.writeFile(
    path.join(root, 'pnpm-workspace.yaml'),
    'packages:\n  - packages/*\n',
  )
  for (const name of ['a', 'b']) {
    const dir = path.join(root, 'packages', name)
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(
      path.join(dir, 'package.json'),
      JSON.stringify({
        name: `fixture-${name}`,
        version: '1.0.0',
        types: 'index.d.ts',
      }),
    )
    await fs.writeFile(
      path.join(dir, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          skipLibCheck: true,
          moduleResolution: 'node',
          target: 'es2022',
        },
        files: ['index.d.ts'],
      }),
    )
    await fs.writeFile(
      path.join(dir, 'index.d.ts'),
      name === 'a' ? entry : source,
    )
    await fs.writeFile(
      path.join(dir, 'api-extractor.json'),
      JSON.stringify({
        projectFolder: dir,
        mainEntryPointFilePath: '<projectFolder>/index.d.ts',
        bundledPackages: name === 'a' && bundled ? ['fixture-b'] : [],
        compiler: { tsconfigFilePath: '<projectFolder>/tsconfig.json' },
        apiReport: { enabled: false },
        docModel: {
          enabled: true,
          apiJsonFilePath: '<projectFolder>/model.api.json',
        },
        dtsRollup: {
          enabled: true,
          untrimmedFilePath: '<projectFolder>/rollup.d.ts',
        },
        tsdocMetadata: { enabled: false },
        messages: {
          extractorMessageReporting: { default: { logLevel: 'none' } },
        },
      }),
    )
  }
  const modules = path.join(root, 'packages/a/node_modules')
  await fs.mkdir(modules)
  await fs.symlink(
    path.join(root, 'packages/b'),
    path.join(modules, 'fixture-b'),
    'dir',
  )
  for (const name of ['b', 'a']) {
    const config = ExtractorConfig.loadFileAndPrepare(
      path.join(root, 'packages', name, 'api-extractor.json'),
    )
    const result = Extractor.invoke(config, {
      localBuild: true,
      showVerboseMessages: false,
      messageCallback: (message) => {
        message.handled = true
      },
    })
    if (!result.succeeded)
      throw new Error(`Fixture extraction failed for ${name}`)
  }
  return root
}

describe('workspace release tags', () => {
  it.each(['beta', 'alpha'])('flags public references to %s', async (tag) => {
    const root = await fixture(
      `/** @${tag} */\nexport interface Target { value: string }`,
      `import type { Target } from 'fixture-b';\n/** @public */\nexport interface Consumer { value: Target }`,
    )
    const log = await runWorkspaceCheck({ root })
    expect(log.version).toBe('2.1.0')
    expect(log.runs[0]?.results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ruleId: 'release-tags/incompatible-cross-package',
          level: 'warning',
        }),
      ]),
    )
  })
  it('accepts equally mature references', async () => {
    const root = await fixture(
      '/** @public */\nexport interface Target { value: string }',
      `import type { Target } from 'fixture-b';\n/** @public */\nexport interface Consumer { value: Target }`,
    )
    const log = await runWorkspaceCheck({ root })
    expect(log.runs[0]?.results).toEqual([])
  })
  it('reports a missing model', async () => {
    const root = await fixture(
      '/** @public */\nexport interface Target {}',
      '/** @public */\nexport interface Consumer {}',
    )
    await fs.unlink(path.join(root, 'packages/b/model.api.json'))
    const log = await runWorkspaceCheck({ root })
    expect(log.runs[0]?.results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ruleId: 'workspace/unexamined',
        }),
      ]),
    )
  })
  it('allows bundled aliases', async () => {
    const root = await fixture(
      '/** @beta */\nexport interface Target { value: string }',
      `import type { Target } from 'fixture-b';\n/** @public */\nexport type Alias = Target`,
      true,
    )
    const log = await runWorkspaceCheck({ root })
    expect(
      log.runs[0]?.results?.filter(
        (result) => result.ruleId === 'release-tags/incompatible-cross-package',
      ),
    ).toEqual([])
  })
  it('flags a bundled re-export', async () => {
    const root = await fixture(
      '/** @beta */\nexport interface Target { value: string }',
      `export { Target } from 'fixture-b'`,
      true,
    )
    const log = await runWorkspaceCheck({ root, strict: true })
    expect(log.runs[0]?.results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ruleId: 'release-tags/incompatible-cross-package',
          level: 'error',
        }),
      ]),
    )
  })
  it.each([
    [
      'class',
      '/** @public */\nexport declare class Target { private secret; }',
    ],
    [
      'unique symbol',
      '/** @public */\nexport declare const Target: unique symbol;',
    ],
  ])('flags a bundled %s', async (_kind, source) => {
    const root = await fixture(
      source,
      `export { Target } from 'fixture-b'`,
      true,
    )
    const log = await runWorkspaceCheck({ root })
    expect(log.runs[0]?.results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ruleId: 'release-tags/split-nominal-identity',
          level: 'error',
        }),
      ]),
    )
  })
  it('renders text from SARIF and writes the same log to disk', async () => {
    const root = await fixture(
      '/** @beta */\nexport interface Target { value: string }',
      `import type { Target } from 'fixture-b';\n/** @public */\nexport interface Consumer { value: Target }`,
    )
    const file = path.join(root, 'results.sarif')
    const text = execFileSync(
      process.execPath,
      [
        path.resolve(__dirname, '../dist/cli.js'),
        '--root',
        root,
        '--sarif',
        file,
      ],
      { encoding: 'utf8' },
    )
    const log = JSON.parse(await fs.readFile(file, 'utf8')) as {
      version: string
      runs: {
        tool: { driver: { name: string } }
        results: { ruleId: string; message: { text: string } }[]
      }[]
    }
    expect(log.version).toBe('2.1.0')
    expect(log.runs[0]?.tool.driver.name).toBe('workspace-check')
    for (const result of log.runs[0]?.results ?? []) {
      expect(text).toContain(result.ruleId)
      expect(text).toContain(result.message.text)
    }
  })
})
