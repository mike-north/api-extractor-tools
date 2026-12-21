import { afterAll, describe, expect, it } from 'vitest'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { spawnSync } from 'node:child_process'
import type * as sarif from 'sarif'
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
  bundled: boolean | string[] = false,
  extra: {
    aFiles?: Record<string, string>
    bFiles?: Record<string, string>
    cEntry?: string
  } = {},
): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'workspace-check-'))
  roots.push(root)
  await fs.writeFile(
    path.join(root, 'pnpm-workspace.yaml'),
    'packages:\n  - packages/*\n',
  )
  for (const name of extra.cEntry ? ['a', 'b', 'c'] : ['a', 'b']) {
    const dir = path.join(root, 'packages', name)
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(
      path.join(dir, 'package.json'),
      JSON.stringify({
        name: `fixture-${name}`,
        version: '1.0.0',
        types: 'index.d.ts',
        dependencies:
          name === 'a'
            ? {
                'fixture-b': '1.0.0',
                ...(extra.cEntry ? { 'fixture-c': '1.0.0' } : {}),
              }
            : name === 'b' && extra.cEntry
              ? { 'fixture-c': '1.0.0' }
              : {},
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
      name === 'a' ? entry : name === 'b' ? source : (extra.cEntry ?? ''),
    )
    for (const [file, contents] of Object.entries(
      name === 'a'
        ? (extra.aFiles ?? {})
        : name === 'b'
          ? (extra.bFiles ?? {})
          : {},
    )) {
      await fs.writeFile(path.join(dir, file), contents)
    }
    await fs.writeFile(
      path.join(dir, 'api-extractor.json'),
      JSON.stringify({
        projectFolder: dir,
        mainEntryPointFilePath: '<projectFolder>/index.d.ts',
        bundledPackages:
          name === 'a' && bundled
            ? Array.isArray(bundled)
              ? bundled
              : ['fixture-b']
            : [],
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
  if (extra.cEntry) {
    await fs.symlink(
      path.join(root, 'packages/c'),
      path.join(modules, 'fixture-c'),
      'dir',
    )
    await fs.mkdir(path.join(root, 'packages/b/node_modules'))
    await fs.symlink(
      path.join(root, 'packages/c'),
      path.join(root, 'packages/b/node_modules/fixture-c'),
      'dir',
    )
  }
  for (const name of extra.cEntry ? ['c', 'b', 'a'] : ['b', 'a']) {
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
    expect(log.runs[0]?.results).toEqual([])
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
  it('renders the expected warning and summary from a complete SARIF log', async () => {
    const root = await fixture(
      '/** @beta */\nexport interface Target { value: string }',
      "import type { Target } from 'fixture-b';\n/** @public */\nexport type Consumer = Target",
    )
    const file = path.join(root, 'results.sarif')
    const cli = path.resolve(__dirname, '../dist/cli.js')
    const text = spawnSync(
      process.execPath,
      [cli, '--root', root, '--sarif', file],
      { encoding: 'utf8' },
    )
    expect(text.status).toBe(0)
    const log = JSON.parse(await fs.readFile(file, 'utf8')) as sarif.Log
    expect(log.version).toBe('2.1.0')
    expect(log.$schema).toBe('https://json.schemastore.org/sarif-2.1.0.json')
    expect(log.runs).toHaveLength(1)
    expect(log.runs[0]?.tool.driver.name).toBe('workspace-check')
    const metadata = JSON.parse(
      await fs.readFile(path.resolve(__dirname, '../package.json'), 'utf8'),
    ) as { version: string }
    expect(log.runs[0]?.tool.driver.version).toBe(metadata.version)
    expect(log.runs[0]?.tool.driver.rules?.map((rule) => rule.id)).toEqual([
      'release-tags/incompatible-cross-package',
      'release-tags/split-nominal-identity',
      'workspace/unexamined',
    ])
    for (const rule of log.runs[0]?.tool.driver.rules ?? []) {
      expect(rule.shortDescription?.text).toBeTruthy()
      expect(rule.helpUri).toBe(
        'https://github.com/mike-north/api-extractor-tools/tree/main/tools/workspace-check#readme',
      )
    }
    expect(log.runs[0]?.properties?.examinedPackages).toBe(2)
    expect(log.runs[0]?.properties?.unexaminedPackages).toEqual([])
    expect(log.runs[0]?.results).toHaveLength(1)
    const result = log.runs[0]?.results?.[0]
    expect(result?.ruleId).toBe('release-tags/incompatible-cross-package')
    expect(result?.level).toBe('warning')
    expect(
      result?.locations?.[0]?.physicalLocation?.artifactLocation?.uri,
    ).toBe('packages/a/index.d.ts')
    expect(result?.partialFingerprints?.['workspace-check/v1']).toBe(
      'fixture-a|fixture-a!Consumer:type|fixture-b!Target:interface|release-tags/incompatible-cross-package',
    )
    expect(result?.message.text).toContain('fixture-b!Target:interface')
    expect(text.stdout).toBe(
      `packages/a/index.d.ts: warning release-tags/incompatible-cross-package: ${result?.message.text ?? ''}\nExamined 2 package(s); 0 unexamined.\n`,
    )
    const json = spawnSync(
      process.execPath,
      [cli, '--root', root, '--format', 'sarif'],
      { encoding: 'utf8' },
    )
    expect(json.status).toBe(0)
    expect(JSON.parse(json.stdout) as sarif.Log).toEqual(log)
    const strict = spawnSync(
      process.execPath,
      [cli, '--root', root, '--strict', '--format', 'sarif'],
      { encoding: 'utf8' },
    )
    expect(strict.status).toBe(1)
    const strictLog = JSON.parse(strict.stdout) as sarif.Log
    expect(strictLog.runs[0]?.results?.[0]?.level).toBe('error')
  }, 15000)
  it('reports renamed bundled nominal declarations', async () => {
    const root = await fixture(
      '/** @public */\nexport declare class Target { private secret: void }',
      "export { Target as Other } from 'fixture-b'",
      true,
    )
    const results = (await runWorkspaceCheck({ root })).runs[0]?.results ?? []
    expect(results).toHaveLength(1)
    expect(results[0]?.ruleId).toBe('release-tags/split-nominal-identity')
    expect(results[0]?.level).toBe('error')
    expect(results[0]?.message.text).toContain('Target')
    expect(
      results[0]?.locations?.[0]?.physicalLocation?.artifactLocation?.uri,
    ).toBe('packages/a/index.d.ts')
  })
  it('does not confuse unrelated nominal declarations', async () => {
    const root = await fixture(
      '/** @public */\nexport declare class Target { private b: void }',
      '/** @public */\nexport declare class Target { private a: void }',
      true,
    )
    expect((await runWorkspaceCheck({ root })).runs[0]?.results).toEqual([])
  })
  it('does not include default exports in a star export', async () => {
    const root = await fixture(
      '/** @beta */\nexport default interface Target {}',
      "export * from 'fixture-b'",
      true,
    )
    expect((await runWorkspaceCheck({ root })).runs[0]?.results).toEqual([])
  })
  it('provides stable fingerprints for unexamined models', async () => {
    const root = await fixture(
      '/** @public */\nexport interface Target {}',
      '/** @public */\nexport interface Consumer {}',
    )
    await fs.unlink(path.join(root, 'packages/b/model.api.json'))
    const result = (await runWorkspaceCheck({ root })).runs[0]?.results?.[0]
    expect(result?.ruleId).toBe('workspace/unexamined')
    expect(result?.level).toBe('error')
    expect(
      result?.locations?.[0]?.physicalLocation?.artifactLocation?.uri,
    ).toBe('packages/b/api-extractor.json')
    expect(result?.partialFingerprints?.['workspace-check/v1']).toContain(
      'fixture-b',
    )
  })
  it('does not let callers mutate subsequent rule descriptors', async () => {
    const root = await fixture(
      '/** @beta */\nexport interface Target {}',
      "import type { Target } from 'fixture-b';\n/** @public */\nexport type Consumer = Target",
    )
    const first = await runWorkspaceCheck({ root })
    first.runs[0]?.tool.driver.rules?.splice(0)
    const second = await runWorkspaceCheck({ root })
    expect(second.runs[0]?.tool.driver.rules?.map((rule) => rule.id)).toEqual([
      'release-tags/incompatible-cross-package',
      'release-tags/split-nominal-identity',
      'workspace/unexamined',
    ])
    expect(second.runs[0]?.results?.[0]?.ruleId).toBe(
      'release-tags/incompatible-cross-package',
    )
  })
  it('reports an empty workspace as unexamined', async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), 'workspace-check-empty-'),
    )
    roots.push(root)
    await fs.writeFile(path.join(root, 'pnpm-workspace.yaml'), 'packages: []\n')
    const log = await runWorkspaceCheck({ root })
    expect(log.runs[0]?.results?.[0]?.ruleId).toBe('workspace/unexamined')
    expect(log.runs[0]?.results?.[0]?.level).toBe('error')
    expect(log.runs[0]?.properties?.examinedPackages).toBe(0)
  })
  it('encodes reserved characters in unexamined artifact URIs', async () => {
    const root = await fixture(
      '/** @public */\nexport interface Target {}',
      '/** @public */\nexport interface Consumer {}',
    )
    const oldDir = path.join(root, 'packages/b')
    const newDir = path.join(root, 'packages/b #1%')
    await fs.rename(oldDir, newDir)
    const configPath = path.join(newDir, 'api-extractor.json')
    const config = JSON.parse(await fs.readFile(configPath, 'utf8')) as {
      projectFolder: string
    }
    config.projectFolder = newDir
    await fs.writeFile(configPath, JSON.stringify(config))
    await fs.unlink(path.join(newDir, 'model.api.json'))
    const result = (await runWorkspaceCheck({ root })).runs[0]?.results?.[0]
    expect(result?.ruleId).toBe('workspace/unexamined')
    expect(result?.level).toBe('error')
    expect(
      result?.locations?.[0]?.physicalLocation?.artifactLocation?.uri,
    ).toBe('packages/b%20%231%25/api-extractor.json')
  })
  it('includes the workspace root in package discovery', async () => {
    const root = await fixture(
      '/** @public */\nexport interface Target {}',
      '/** @public */\nexport interface Consumer {}',
    )
    for (const file of [
      'package.json',
      'tsconfig.json',
      'index.d.ts',
      'api-extractor.json',
      'model.api.json',
      'rollup.d.ts',
    ]) {
      await fs.copyFile(
        path.join(root, 'packages/b', file),
        path.join(root, file),
      )
    }
    const configPath = path.join(root, 'api-extractor.json')
    const config = JSON.parse(await fs.readFile(configPath, 'utf8')) as {
      projectFolder: string
    }
    config.projectFolder = root
    await fs.writeFile(configPath, JSON.stringify(config))
    await fs.rm(path.join(root, 'packages/b'), { recursive: true, force: true })
    const log = await runWorkspaceCheck({ root })
    expect(log.runs[0]?.results).toEqual([])
    expect(log.runs[0]?.properties?.examinedPackages).toBe(2)
  })
  it('defines a coverage target with tests as inputs', async () => {
    const manifest = JSON.parse(
      await fs.readFile(path.resolve(__dirname, '../package.json'), 'utf8'),
    ) as {
      scripts: Record<string, string>
      nx: { targets: Record<string, { inputs: string[] }> }
    }
    expect(manifest.scripts['test:coverage']).toBe('vitest run --coverage')
    expect(manifest.nx.targets['test:coverage']?.inputs).toContain(
      '{projectRoot}/tests/**/*',
    )
  })
  it('expands dependency wildcard bundle patterns', async () => {
    const root = await fixture(
      '/** @public */\nexport declare class Target { private secret: void }',
      "export { Target } from 'fixture-b'",
      ['fixture-*'],
    )
    const findings = (await runWorkspaceCheck({ root })).runs[0]?.results ?? []
    expect(findings).toHaveLength(1)
    expect(findings[0]?.ruleId).toBe('release-tags/split-nominal-identity')
    expect(findings[0]?.level).toBe('error')
    expect(findings[0]?.message.text).toContain('Target')
    expect(
      findings[0]?.locations?.[0]?.physicalLocation?.artifactLocation?.uri,
    ).toBe('packages/a/index.d.ts')
  })
  it('guides a cold workspace to build its missing artifacts', async () => {
    const root = await fixture(
      '/** @public */\nexport interface Target {}',
      '/** @public */\nexport interface Consumer {}',
    )
    await fs.unlink(path.join(root, 'packages/b/model.api.json'))
    await fs.unlink(path.join(root, 'packages/b/index.d.ts'))
    const result = (await runWorkspaceCheck({ root })).runs[0]?.results?.find(
      (item) => item.ruleId === 'workspace/unexamined',
    )
    expect(result?.level).toBe('error')
    expect(result?.message.text).toContain('build:api-artifacts')
    expect(
      result?.locations?.[0]?.physicalLocation?.artifactLocation?.uri,
    ).toBe('packages/b/api-extractor.json')
  })
  it('reports a referenced sibling without an extractor config', async () => {
    const root = await fixture(
      '/** @beta */\nexport interface Target {}',
      "import type { Target } from 'fixture-b';\n/** @public */\nexport type Consumer = Target",
    )
    await fs.unlink(path.join(root, 'packages/b/api-extractor.json'))
    const log = await runWorkspaceCheck({ root })
    const results = log.runs[0]?.results ?? []
    const issues = log.runs[0]?.properties?.unexaminedPackages as {
      package: string
    }[]
    expect(issues.map((issue) => issue.package).sort()).toEqual([
      'fixture-a',
      'fixture-b',
    ])
    expect(results).toHaveLength(1)
    expect(results[0]?.ruleId).toBe('workspace/unexamined')
    expect(results[0]?.level).toBe('error')
    expect(results[0]?.message.text).toContain('fixture-b')
    expect(results[0]?.message.text).toContain('Consumer')
    expect(
      results[0]?.locations?.[0]?.physicalLocation?.artifactLocation?.uri,
    ).toBe('packages/a/index.d.ts')
  })
  it('reports an API model with a mismatched package name', async () => {
    const root = await fixture(
      '/** @public */\nexport interface Target {}',
      '/** @public */\nexport interface Consumer {}',
    )
    const file = path.join(root, 'packages/b/model.api.json')
    const model = JSON.parse(await fs.readFile(file, 'utf8')) as {
      name: string
    }
    model.name = 'wrong-package'
    await fs.writeFile(file, JSON.stringify(model))
    const result = (await runWorkspaceCheck({ root })).runs[0]?.results?.[0]
    expect(result?.ruleId).toBe('workspace/unexamined')
    expect(result?.level).toBe('error')
    expect(result?.message.text).toContain('fixture-b')
    expect(
      result?.locations?.[0]?.physicalLocation?.artifactLocation?.uri,
    ).toBe('packages/b/api-extractor.json')
  })
  it('reports disabled doc-model generation', async () => {
    const root = await fixture(
      '/** @public */\nexport interface Target {}',
      '/** @public */\nexport interface Consumer {}',
    )
    const file = path.join(root, 'packages/b/api-extractor.json')
    const config = JSON.parse(await fs.readFile(file, 'utf8')) as {
      docModel: { enabled: boolean }
    }
    config.docModel.enabled = false
    await fs.writeFile(file, JSON.stringify(config))
    const result = (await runWorkspaceCheck({ root })).runs[0]?.results?.[0]
    expect(result?.ruleId).toBe('workspace/unexamined')
    expect(result?.level).toBe('error')
    expect(result?.message.text).toContain('disabled')
    expect(
      result?.locations?.[0]?.physicalLocation?.artifactLocation?.uri,
    ).toBe('packages/b/api-extractor.json')
  })
  it('reports malformed entry declarations', async () => {
    const root = await fixture(
      '/** @public */\nexport interface Target {}',
      '/** @public */\nexport interface Consumer {}',
    )
    await fs.writeFile(path.join(root, 'packages/a/index.d.ts'), 'export { ;')
    const log = await runWorkspaceCheck({ root })
    const result = log.runs[0]?.results?.find(
      (item) => item.ruleId === 'workspace/unexamined',
    )
    expect(log.runs[0]?.properties?.examinedPackages).toBe(1)
    expect(log.runs[0]?.properties?.unexaminedPackages).toHaveLength(1)
    expect(result?.level).toBe('error')
    expect(result?.message.text).toContain('fixture-a')
    expect(
      result?.locations?.[0]?.physicalLocation?.artifactLocation?.uri,
    ).toBe('packages/a/index.d.ts')
  })
  it('finds less mature dependencies reachable through an inlined alias', async () => {
    const root = await fixture(
      "import type { Leaf } from 'fixture-c';\n/** @beta */\nexport interface Target { leaf: Leaf }",
      "import type { Target } from 'fixture-b';\n/** @public */\nexport type Consumer = Target",
      true,
      { cEntry: '/** @beta */\nexport interface Leaf {}' },
    )
    const results = (await runWorkspaceCheck({ root })).runs[0]?.results ?? []
    expect(results).toHaveLength(1)
    expect(results[0]?.ruleId).toBe('release-tags/incompatible-cross-package')
    expect(results[0]?.level).toBe('warning')
    expect(results[0]?.message.text).toContain('Leaf')
    expect(
      results[0]?.locations?.[0]?.physicalLocation?.artifactLocation?.uri,
    ).toBe('packages/a/index.d.ts')
  })
  it('checks all overloads of a referenced function', async () => {
    const root = await fixture(
      '/** @public */\nexport declare function target(x: string): string;\n/** @beta */\nexport declare function target(x: number): number;',
      "import { target } from 'fixture-b';\n/** @public */\nexport type Consumer = typeof target",
    )
    const results = (await runWorkspaceCheck({ root })).runs[0]?.results ?? []
    expect(results).toHaveLength(1)
    expect(results[0]?.ruleId).toBe('release-tags/incompatible-cross-package')
    expect(results[0]?.level).toBe('warning')
    expect(results[0]?.message.text).toContain('target')
    expect(
      results[0]?.locations?.[0]?.physicalLocation?.artifactLocation?.uri,
    ).toBe('packages/a/index.d.ts')
  })
  it('resolves a referenced declaration exported under another name', async () => {
    const root = await fixture(
      "export { Original as Target } from './target'",
      "import type { Target } from 'fixture-b';\n/** @public */\nexport type Consumer = Target",
      false,
      {
        bFiles: { 'target.d.ts': '/** @beta */\nexport interface Original {}' },
      },
    )
    const results = (await runWorkspaceCheck({ root })).runs[0]?.results ?? []
    expect(results).toHaveLength(1)
    expect(results[0]?.ruleId).toBe('release-tags/incompatible-cross-package')
    expect(results[0]?.level).toBe('warning')
    expect(results[0]?.message.text).toContain('Target')
    expect(
      results[0]?.locations?.[0]?.physicalLocation?.artifactLocation?.uri,
    ).toBe('packages/a/index.d.ts')
  })
  it('checks a renamed default re-export', async () => {
    const root = await fixture(
      '/** @beta */\nexport default interface Target {}',
      "export { default as Alias } from 'fixture-b'",
      true,
    )
    const results = (await runWorkspaceCheck({ root })).runs[0]?.results ?? []
    expect(results).toHaveLength(1)
    expect(results[0]?.ruleId).toBe('release-tags/incompatible-cross-package')
    expect(results[0]?.level).toBe('warning')
    expect(results[0]?.message.text).toContain('Target')
    expect(
      results[0]?.locations?.[0]?.physicalLocation?.artifactLocation?.uri,
    ).toBe('packages/a/index.d.ts')
  })
  it('reports an internal declaration omitted from the API model', async () => {
    const root = await fixture(
      '/** @internal */\nexport interface _Target {}',
      "import type { _Target } from 'fixture-b';\n/** @public */\nexport type Consumer = _Target",
    )
    const results = (await runWorkspaceCheck({ root })).runs[0]?.results ?? []
    expect(results).toHaveLength(1)
    expect(results[0]?.ruleId).toBe('release-tags/incompatible-cross-package')
    expect(results[0]?.level).toBe('warning')
    expect(results[0]?.message.text).toContain('_Target')
    expect(
      results[0]?.locations?.[0]?.physicalLocation?.artifactLocation?.uri,
    ).toBe('packages/a/index.d.ts')
  })
  it('checks a bundled re-export through a local barrel', async () => {
    const root = await fixture(
      '/** @beta */\nexport interface Target {}',
      "export * from './barrel'",
      true,
      { aFiles: { 'barrel.d.ts': "export { Target } from 'fixture-b'" } },
    )
    const results = (await runWorkspaceCheck({ root })).runs[0]?.results ?? []
    expect(results).toHaveLength(1)
    expect(results[0]?.ruleId).toBe('release-tags/incompatible-cross-package')
    expect(results[0]?.level).toBe('warning')
    expect(results[0]?.message.text).toContain('Target')
    expect(
      results[0]?.locations?.[0]?.physicalLocation?.artifactLocation?.uri,
    ).toBe('packages/a/barrel.d.ts')
  })
  it('preserves the re-export alias in the finding fingerprint', async () => {
    const root = await fixture(
      '/** @beta */\nexport interface Target {}',
      "export { Target as Renamed } from 'fixture-b'",
      true,
    )
    const result = (await runWorkspaceCheck({ root })).runs[0]?.results?.[0]
    expect(result?.ruleId).toBe('release-tags/incompatible-cross-package')
    expect(result?.level).toBe('warning')
    expect(result?.partialFingerprints?.['workspace-check/v1']).toContain(
      'fixture-a!Renamed:interface',
    )
    expect(
      result?.locations?.[0]?.physicalLocation?.artifactLocation?.uri,
    ).toBe('packages/a/index.d.ts')
  })
  it('checks nominal types hidden behind a public alias', async () => {
    const root = await fixture(
      '/** @public */\nexport declare class Target { private secret: void }',
      "import type { Target } from 'fixture-b';\n/** @public */\nexport type Consumer = Target",
      true,
    )
    const results = (await runWorkspaceCheck({ root })).runs[0]?.results ?? []
    expect(results).toHaveLength(1)
    expect(results[0]?.ruleId).toBe('release-tags/split-nominal-identity')
    expect(results[0]?.level).toBe('error')
    expect(results[0]?.message.text).toContain('Target')
    expect(
      results[0]?.locations?.[0]?.physicalLocation?.artifactLocation?.uri,
    ).toBe('packages/a/index.d.ts')
  })
  it('checks nominal declarations inside a bundled namespace', async () => {
    const root = await fixture(
      '/** @public */\nexport declare namespace N { /** @public */ class Target { private secret: void }; /** @public */ const Key: unique symbol }',
      "export { N } from 'fixture-b'",
      true,
    )
    const results = (await runWorkspaceCheck({ root })).runs[0]?.results ?? []
    expect(results.map((result) => result.ruleId)).toEqual([
      'release-tags/split-nominal-identity',
      'release-tags/split-nominal-identity',
    ])
    expect(results.map((result) => result.level)).toEqual(['error', 'error'])
    expect(results.map((result) => result.message.text).join(' ')).toContain(
      'Target',
    )
    expect(results.map((result) => result.message.text).join(' ')).toContain(
      'Key',
    )
    expect(
      results[0]?.locations?.[0]?.physicalLocation?.artifactLocation?.uri,
    ).toBe('packages/a/index.d.ts')
  })
  it('checks unique symbols on bundled classes', async () => {
    const root = await fixture(
      '/** @public */\nexport declare class Target { static readonly key: unique symbol }',
      "export { Target } from 'fixture-b'",
      true,
    )
    const results = (await runWorkspaceCheck({ root })).runs[0]?.results ?? []
    expect(results).toHaveLength(1)
    expect(results[0]?.ruleId).toBe('release-tags/split-nominal-identity')
    expect(results[0]?.level).toBe('error')
    expect(results[0]?.message.text).toContain('key')
    expect(
      results[0]?.locations?.[0]?.physicalLocation?.artifactLocation?.uri,
    ).toBe('packages/a/index.d.ts')
  })
  it('checks each re-exported overload with its own fingerprint', async () => {
    const root = await fixture(
      '/** @beta */\nexport declare function target(x: string): string;\n/** @alpha */\nexport declare function target(x: number): number;',
      "export { target as other } from 'fixture-b'",
      true,
    )
    const results = (await runWorkspaceCheck({ root })).runs[0]?.results ?? []
    expect(results).toHaveLength(2)
    expect(results.map((result) => result.ruleId)).toEqual([
      'release-tags/incompatible-cross-package',
      'release-tags/incompatible-cross-package',
    ])
    expect(results.map((result) => result.level)).toEqual([
      'warning',
      'warning',
    ])
    expect(
      new Set(
        results.map(
          (result) => result.partialFingerprints?.['workspace-check/v1'],
        ),
      ).size,
    ).toBe(2)
    expect(
      results.every(
        (result) =>
          result.locations?.[0]?.physicalLocation?.artifactLocation?.uri ===
          'packages/a/index.d.ts',
      ),
    ).toBe(true)
  })
  it('ignores star exports shadowed by a local declaration', async () => {
    const root = await fixture(
      '/** @beta */\nexport interface Target {}',
      "export * from 'fixture-b';\n/** @public */\nexport interface Target {}",
      true,
    )
    expect((await runWorkspaceCheck({ root })).runs[0]?.results).toEqual([])
  })
  it('reports re-exports from a sibling without an extractor config', async () => {
    const root = await fixture(
      '/** @beta */\nexport interface Target {}',
      "export { Target } from 'fixture-b'",
      true,
    )
    await fs.unlink(path.join(root, 'packages/b/api-extractor.json'))
    const results = (await runWorkspaceCheck({ root })).runs[0]?.results ?? []
    expect(results).toHaveLength(1)
    expect(results[0]?.ruleId).toBe('workspace/unexamined')
    expect(results[0]?.level).toBe('error')
    expect(results[0]?.message.text).toContain('fixture-b')
    expect(results[0]?.message.text).toContain('Target')
    expect(
      results[0]?.locations?.[0]?.physicalLocation?.artifactLocation?.uri,
    ).toBe('packages/a/index.d.ts')
  })
  it('does not discover packages through node_modules links', async () => {
    const root = await fixture(
      '/** @public */\nexport interface Target {}',
      '/** @public */\nexport interface Consumer {}',
    )
    await fs.writeFile(
      path.join(root, 'pnpm-workspace.yaml'),
      'packages:\n  - "**"\n',
    )
    const log = await runWorkspaceCheck({ root })
    expect(log.runs[0]?.results).toEqual([])
    expect(log.runs[0]?.properties?.examinedPackages).toBe(2)
  })
  it('uses public rollups when untrimmed rollups are disabled', async () => {
    const root = await fixture(
      '/** @public */\nexport declare class Target { private secret: void }',
      "export { Target } from 'fixture-b'",
      true,
    )
    for (const name of ['a', 'b']) {
      const dir = path.join(root, 'packages', name)
      await fs.rename(
        path.join(dir, 'rollup.d.ts'),
        path.join(dir, 'public.d.ts'),
      )
      const file = path.join(dir, 'api-extractor.json')
      const config = JSON.parse(await fs.readFile(file, 'utf8')) as {
        dtsRollup: { untrimmedFilePath: string; publicTrimmedFilePath: string }
      }
      config.dtsRollup.untrimmedFilePath = ''
      config.dtsRollup.publicTrimmedFilePath = '<projectFolder>/public.d.ts'
      await fs.writeFile(file, JSON.stringify(config))
    }
    const results = (await runWorkspaceCheck({ root })).runs[0]?.results ?? []
    expect(results).toHaveLength(1)
    expect(results[0]?.ruleId).toBe('release-tags/split-nominal-identity')
    expect(results[0]?.level).toBe('error')
    expect(results[0]?.message.text).toContain('Target')
    expect(
      results[0]?.locations?.[0]?.physicalLocation?.artifactLocation?.uri,
    ).toBe('packages/a/index.d.ts')
  })
  it('continues checking other bundles after a rollup is unavailable', async () => {
    const root = await fixture(
      '/** @public */\nexport declare class Target { private secret: void }',
      "export { Target } from 'fixture-b'; export { C } from 'fixture-c'",
      ['fixture-b', 'fixture-c'],
      { cEntry: '/** @public */\nexport declare class C { private c: void }' },
    )
    await fs.unlink(path.join(root, 'packages/b/rollup.d.ts'))
    const results = (await runWorkspaceCheck({ root })).runs[0]?.results ?? []
    expect(results.map((item) => item.ruleId)).toEqual([
      'workspace/unexamined',
      'release-tags/split-nominal-identity',
    ])
    expect(results.every((item) => item.level === 'error')).toBe(true)
    expect(results[0]?.message.text).toContain('fixture-b')
    expect(results[1]?.message.text).toContain('C')
    expect(
      results[1]?.locations?.[0]?.physicalLocation?.artifactLocation?.uri,
    ).toBe('packages/a/index.d.ts')
  })
  it('reports an unreadable entry instead of counting it as examined', async () => {
    const root = await fixture(
      '/** @public */\nexport declare class Target { private secret: void }',
      "export { Target } from 'fixture-b'",
      true,
    )
    const entry = path.join(root, 'packages/a/index.d.ts')
    await fs.unlink(entry)
    await fs.mkdir(entry)
    const log = await runWorkspaceCheck({ root })
    const results = log.runs[0]?.results ?? []
    expect(
      results.some(
        (result) =>
          result.ruleId === 'workspace/unexamined' &&
          result.level === 'error' &&
          result.message.text?.includes('fixture-a'),
      ),
    ).toBe(true)
    expect(log.runs[0]?.properties?.examinedPackages).toBe(1)
  })
  it('does not confuse a re-exported function with a same-named member', async () => {
    const root = await fixture(
      '/** @beta */\nexport interface Box { createPolicy(): void }\n/** @public */\nexport declare function createPolicy(): void',
      "export { createPolicy } from 'fixture-b'",
      true,
    )
    const log = await runWorkspaceCheck({ root })
    expect(log.runs[0]?.results).toEqual([])
  })
  it('does not claim a nominal declaration was emitted when a rollup lacks it', async () => {
    const root = await fixture(
      '/** @public */\nexport declare class Target { private secret: void }',
      "export { Target } from 'fixture-b'",
      true,
    )
    await fs.writeFile(path.join(root, 'packages/a/rollup.d.ts'), 'export {}')
    const results = (await runWorkspaceCheck({ root })).runs[0]?.results ?? []
    expect(results).toHaveLength(1)
    expect(results[0]?.ruleId).toBe('workspace/unexamined')
    expect(results[0]?.level).toBe('error')
    expect(results[0]?.message.text).toContain('Target')
  })
  it('reports unresolved workspace re-exports as unexamined', async () => {
    const root = await fixture(
      '/** @public */\nexport interface Target {}',
      "export { Target } from 'fixture-b'",
    )
    await fs.writeFile(
      path.join(root, 'packages/a/index.d.ts'),
      "export { Missing } from 'fixture-b'",
    )
    const results = (await runWorkspaceCheck({ root })).runs[0]?.results ?? []
    expect(
      results.some(
        (result) =>
          result.ruleId === 'workspace/unexamined' &&
          result.level === 'error' &&
          result.message.text?.includes('Missing'),
      ),
    ).toBe(true)
  })
  it('checks the rollup exposed by package types when several rollups exist', async () => {
    const root = await fixture(
      '/** @public */\nexport declare class Target { private secret: void }',
      "export { Target } from 'fixture-b'",
      true,
    )
    for (const name of ['a', 'b']) {
      const dir = path.join(root, 'packages', name)
      await fs.copyFile(
        path.join(dir, 'rollup.d.ts'),
        path.join(dir, 'public.d.ts'),
      )
      await fs.writeFile(path.join(dir, 'rollup.d.ts'), 'export {}')
      const configFile = path.join(dir, 'api-extractor.json')
      const config = JSON.parse(await fs.readFile(configFile, 'utf8')) as {
        dtsRollup: { publicTrimmedFilePath: string }
      }
      config.dtsRollup.publicTrimmedFilePath = '<projectFolder>/public.d.ts'
      await fs.writeFile(configFile, JSON.stringify(config))
      const manifestFile = path.join(dir, 'package.json')
      const manifest = JSON.parse(await fs.readFile(manifestFile, 'utf8')) as {
        types: string
      }
      manifest.types = 'public.d.ts'
      await fs.writeFile(manifestFile, JSON.stringify(manifest))
    }
    const results = (await runWorkspaceCheck({ root })).runs[0]?.results ?? []
    expect(results).toHaveLength(1)
    expect(results[0]?.ruleId).toBe('release-tags/split-nominal-identity')
    expect(results[0]?.level).toBe('error')
    expect(results[0]?.message.text).toContain('Target')
  })
  it('counts packages rather than individual unexamined reasons', async () => {
    const root = await fixture(
      '/** @public */\nexport declare class Target { private secret: void }',
      "export { Target } from 'fixture-b'; export { C } from 'fixture-c'",
      ['fixture-b', 'fixture-c'],
      { cEntry: '/** @public */\nexport declare class C { private c: void }' },
    )
    await fs.unlink(path.join(root, 'packages/b/rollup.d.ts'))
    await fs.unlink(path.join(root, 'packages/c/rollup.d.ts'))
    const log = await runWorkspaceCheck({ root })
    expect(log.runs[0]?.results).toHaveLength(2)
    expect(log.runs[0]?.properties?.examinedPackages).toBe(2)
    expect(log.runs[0]?.properties?.unexaminedPackages).toHaveLength(1)
  })
  it('reports an internal symbol re-export omitted from its model', async () => {
    const root = await fixture(
      '/** @internal */\nexport interface _Target {}',
      "export { _Target } from 'fixture-b'",
      true,
    )
    const results = (await runWorkspaceCheck({ root })).runs[0]?.results ?? []
    expect(results).toHaveLength(1)
    expect(results[0]?.ruleId).toBe('release-tags/incompatible-cross-package')
    expect(results[0]?.level).toBe('warning')
    expect(results[0]?.message.text).toContain('_Target')
    expect(
      results[0]?.locations?.[0]?.physicalLocation?.artifactLocation?.uri,
    ).toBe('packages/a/index.d.ts')
  })
  it('reports an untagged sibling target as unexamined', async () => {
    const root = await fixture(
      'export interface Target {}',
      "import type { Target } from 'fixture-b';\n/** @public */\nexport type Consumer = Target",
    )
    const results = (await runWorkspaceCheck({ root })).runs[0]?.results ?? []
    expect(results).toHaveLength(1)
    expect(results[0]?.ruleId).toBe('workspace/unexamined')
    expect(results[0]?.level).toBe('error')
    expect(results[0]?.message.text).toContain('Target')
    expect(results[0]?.message.text).toContain('Consumer')
  })
  it('reports malformed declarations in a referenced barrel', async () => {
    const root = await fixture(
      '/** @public */\nexport interface Target {}',
      "export * from './barrel'",
      false,
      { aFiles: { 'barrel.d.ts': "export { Target } from 'fixture-b'" } },
    )
    await fs.writeFile(path.join(root, 'packages/a/barrel.d.ts'), 'export { ;')
    const results = (await runWorkspaceCheck({ root })).runs[0]?.results ?? []
    expect(
      results.some(
        (result) =>
          result.ruleId === 'workspace/unexamined' &&
          result.level === 'error' &&
          result.locations?.[0]?.physicalLocation?.artifactLocation?.uri ===
            'packages/a/barrel.d.ts',
      ),
    ).toBe(true)
  })
  it('reports an invalid workspace manifest in SARIF', async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), 'workspace-check-yaml-'),
    )
    roots.push(root)
    await fs.writeFile(path.join(root, 'pnpm-workspace.yaml'), 'packages: [\n')
    const log = await runWorkspaceCheck({ root })
    expect(log.runs[0]?.results?.[0]?.ruleId).toBe('workspace/unexamined')
    expect(log.runs[0]?.results?.[0]?.level).toBe('error')
    expect(
      log.runs[0]?.results?.[0]?.locations?.[0]?.physicalLocation
        ?.artifactLocation?.uri,
    ).toBe('pnpm-workspace.yaml')
  })
  it('checks a reference to the workspace root package', async () => {
    const root = await fixture(
      '/** @beta */\nexport interface Target {}',
      "import type { Target } from 'fixture-b';\n/** @public */\nexport type Consumer = Target",
    )
    for (const file of [
      'package.json',
      'tsconfig.json',
      'index.d.ts',
      'api-extractor.json',
      'model.api.json',
      'rollup.d.ts',
    ])
      await fs.rename(
        path.join(root, 'packages/b', file),
        path.join(root, file),
      )
    const configFile = path.join(root, 'api-extractor.json')
    const config = JSON.parse(await fs.readFile(configFile, 'utf8')) as {
      projectFolder: string
    }
    config.projectFolder = root
    await fs.writeFile(configFile, JSON.stringify(config))
    const link = path.join(root, 'packages/a/node_modules/fixture-b')
    await fs.unlink(link)
    await fs.symlink(root, link, 'dir')
    await fs.rm(path.join(root, 'packages/b'), { recursive: true, force: true })
    const results = (await runWorkspaceCheck({ root })).runs[0]?.results ?? []
    expect(results).toHaveLength(1)
    expect(results[0]?.ruleId).toBe('release-tags/incompatible-cross-package')
    expect(results[0]?.level).toBe('warning')
    expect(results[0]?.message.text).toContain('Target')
    expect(
      results[0]?.locations?.[0]?.physicalLocation?.artifactLocation?.uri,
    ).toBe('packages/a/index.d.ts')
  })
  it('checks re-exports from a workspace package subpath', async () => {
    const root = await fixture(
      "export { Target } from './feature'",
      "export { Target } from 'fixture-b/feature'",
      false,
      {
        bFiles: { 'feature.d.ts': '/** @beta */\nexport interface Target {}' },
      },
    )
    const results = (await runWorkspaceCheck({ root })).runs[0]?.results ?? []
    expect(results).toHaveLength(1)
    expect(results[0]?.ruleId).toBe('release-tags/incompatible-cross-package')
    expect(results[0]?.level).toBe('warning')
    expect(results[0]?.message.text).toContain('Target')
    expect(
      results[0]?.locations?.[0]?.physicalLocation?.artifactLocation?.uri,
    ).toBe('packages/a/index.d.ts')
  })
  it('encodes reserved characters in warning artifact URIs', async () => {
    const root = await fixture(
      '/** @beta */\nexport interface Target {}',
      "import type { Target } from 'fixture-b';\n/** @public */\nexport type Consumer = Target",
    )
    const dir = path.join(root, 'packages/a #1%')
    await fs.rename(path.join(root, 'packages/a'), dir)
    const configFile = path.join(dir, 'api-extractor.json')
    const config = JSON.parse(await fs.readFile(configFile, 'utf8')) as {
      projectFolder: string
    }
    config.projectFolder = dir
    await fs.writeFile(configFile, JSON.stringify(config))
    const results = (await runWorkspaceCheck({ root })).runs[0]?.results ?? []
    expect(results).toHaveLength(1)
    expect(results[0]?.ruleId).toBe('release-tags/incompatible-cross-package')
    expect(results[0]?.level).toBe('warning')
    expect(
      results[0]?.locations?.[0]?.physicalLocation?.artifactLocation?.uri,
    ).toBe('packages/a%20%231%25/index.d.ts')
  })
  it('uses a member release tag for its own references', async () => {
    const root = await fixture(
      '/** @beta */\nexport interface Target {}',
      "import type { Target } from 'fixture-b';\n/** @public */\nexport interface Consumer {\n/** @beta */\nvalue: Target\n}",
    )
    expect((await runWorkspaceCheck({ root })).runs[0]?.results).toEqual([])
  })
  it('carries a member tag through bundled declarations', async () => {
    const root = await fixture(
      "import type { Leaf } from 'fixture-c';\n/** @beta */\nexport interface Target { leaf: Leaf }",
      "import type { Target } from 'fixture-b';\n/** @public */\nexport interface Consumer {\n/** @beta */\nvalue: Target\n}",
      true,
      { cEntry: '/** @beta */\nexport interface Leaf {}' },
    )
    expect((await runWorkspaceCheck({ root })).runs[0]?.results).toEqual([])
  })
  it('reports an untagged dependency reached through a bundled alias', async () => {
    const root = await fixture(
      "import type { Leaf } from 'fixture-c';\n/** @beta */\nexport interface Target { leaf: Leaf }",
      "import type { Target } from 'fixture-b';\n/** @public */\nexport type Consumer = Target",
      true,
      { cEntry: 'export interface Leaf {}' },
    )
    const results = (await runWorkspaceCheck({ root })).runs[0]?.results ?? []
    expect(
      results.some(
        (result) =>
          result.ruleId === 'workspace/unexamined' &&
          result.level === 'error' &&
          result.message.text?.includes('Consumer') &&
          result.message.text.includes('Leaf'),
      ),
    ).toBe(true)
  })
  it('reports an unresolved workspace type in a public declaration', async () => {
    const root = await fixture(
      '/** @public */\nexport interface Target {}',
      "import type { Target } from 'fixture-b';\n/** @public */\nexport type Consumer = Target",
    )
    await fs.writeFile(
      path.join(root, 'packages/a/index.d.ts'),
      "/** @public */\nexport type Consumer = import('fixture-b').Missing",
    )
    const results = (await runWorkspaceCheck({ root })).runs[0]?.results ?? []
    expect(
      results.some(
        (result) =>
          result.ruleId === 'workspace/unexamined' &&
          result.level === 'error' &&
          result.message.text?.includes('Missing'),
      ),
    ).toBe(true)
  })
  it('distinguishes equal nested names in different namespaces', async () => {
    const root = await fixture(
      '/** @public */\nexport declare namespace N {\n/** @public */\ninterface Target {}\n}\n/** @public */\nexport declare namespace M {\n/** @beta */\ninterface Target {}\n}',
      "import type { N } from 'fixture-b';\n/** @public */\nexport type Consumer = N.Target",
    )
    expect((await runWorkspaceCheck({ root })).runs[0]?.results).toEqual([])
  })
  it('handles source-file symbols in referenced module namespaces', async () => {
    const root = await fixture(
      '/** @public */\nexport declare const value: string',
      "import * as B from 'fixture-b';\n/** @public */\nexport type Consumer = typeof B",
    )
    const log = await runWorkspaceCheck({ root })
    expect(log.runs[0]?.results).toEqual([])
    expect(log.runs[0]?.properties?.examinedPackages).toBe(2)
  })
})
