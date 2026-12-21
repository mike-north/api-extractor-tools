import { afterAll, describe, expect, it } from 'vitest'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import * as os from 'node:os'
import { Extractor, ExtractorConfig } from '@microsoft/api-extractor'
import { runWorkspaceCheck } from '../src/index'
import type * as sarif from 'sarif'

interface PackageFixture {
  entry: string
  files?: Record<string, string>
  deps?: string[]
  bundled?: string[]
  dir?: string
  manifest?: Record<string, unknown>
  noConfig?: boolean
}

const roots: string[] = []
afterAll(async () => {
  await Promise.all(
    roots.map((root) => fs.rm(root, { recursive: true, force: true })),
  )
})

async function workspace(
  specs: Record<string, PackageFixture>,
  patterns = 'packages:\n  - packages/*\n',
): Promise<string> {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), 'workspace-check-regression-'),
  )
  roots.push(root)
  await fs.writeFile(path.join(root, 'pnpm-workspace.yaml'), patterns)
  const dirFor = (key: string): string =>
    path.join(root, specs[key]?.dir ?? `packages/${key}`)
  for (const [key, spec] of Object.entries(specs)) {
    const dir = dirFor(key)
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(
      path.join(dir, 'package.json'),
      JSON.stringify({
        name: `fixture-${key}`,
        version: '1.0.0',
        types: 'index.d.ts',
        dependencies: Object.fromEntries(
          (spec.deps ?? []).map((dep) => [`fixture-${dep}`, '1.0.0']),
        ),
        ...spec.manifest,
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
    await fs.writeFile(path.join(dir, 'index.d.ts'), spec.entry)
    for (const [name, text] of Object.entries(spec.files ?? {})) {
      await fs.mkdir(path.dirname(path.join(dir, name)), { recursive: true })
      await fs.writeFile(path.join(dir, name), text)
    }
    await fs.writeFile(
      path.join(dir, 'api-extractor.json'),
      JSON.stringify({
        projectFolder: dir,
        mainEntryPointFilePath: '<projectFolder>/index.d.ts',
        bundledPackages: spec.bundled ?? [],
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
  for (const [key, spec] of Object.entries(specs)) {
    for (const dep of spec.deps ?? []) {
      const link = path.join(dirFor(key), 'node_modules', `fixture-${dep}`)
      await fs.mkdir(path.dirname(link), { recursive: true })
      await fs.symlink(dirFor(dep), link, 'dir')
    }
  }
  for (const [key, spec] of Object.entries(specs)) {
    const configPath = path.join(dirFor(key), 'api-extractor.json')
    const result = Extractor.invoke(
      ExtractorConfig.loadFileAndPrepare(configPath),
      {
        localBuild: true,
        messageCallback: (message) => {
          message.handled = true
        },
      },
    )
    if (!result.succeeded) throw new Error(`Could not extract fixture ${key}`)
    if (spec.noConfig) await fs.unlink(configPath)
  }
  return root
}

const pub = '/** @public */\nexport interface Target { value: string }'
const beta = '/** @beta */\nexport interface Target { value: string }'
const nominal =
  '/** @public */\nexport declare class Target { private secret: void }'
const alias =
  "import type { Target } from 'fixture-b';\n/** @public */\nexport type Alias = Target"

async function findings(root: string): Promise<sarif.Result[]> {
  return (await runWorkspaceCheck({ root })).runs[0]?.results ?? []
}

function hasFinding(results: sarif.Result[], name: string): boolean {
  return results.some(
    (result) =>
      ((result.ruleId === 'workspace/unexamined' && result.level === 'error') ||
        (result.ruleId === 'release-tags/incompatible-cross-package' &&
          result.level === 'warning')) &&
      (result.message.text?.includes(name) ?? false),
  )
}

describe('consumer declarations and origin evidence', () => {
  it('ignores require declarations: only the ESM surface is checked', async () => {
    const root = await workspace({
      b: { entry: pub, files: { 'import.d.mts': pub, 'require.d.cts': beta } },
      a: { entry: alias, deps: ['b'] },
    })
    const manifest = path.join(root, 'packages/b/package.json')
    const data = JSON.parse(await fs.readFile(manifest, 'utf8')) as Record<
      string,
      unknown
    >
    data.exports = {
      '.': {
        import: { types: './import.d.mts' },
        require: { types: './require.d.cts' },
      },
    }
    await fs.writeFile(manifest, JSON.stringify(data))
    expect(await findings(root)).toEqual([])
  })
  it('checks the manifest types entry beyond the extractor entry', async () => {
    const root = await workspace({
      b: { entry: beta },
      a: {
        entry: '/** @public */\nexport interface Safe {}',
        deps: ['b'],
        files: { 'published.d.ts': alias },
        manifest: { types: 'published.d.ts' },
      },
    })
    expect(hasFinding(await findings(root), 'Alias')).toBe(true)
  })
  it('checks a distinct published nominal rollup', async () => {
    const root = await workspace({
      b: { entry: nominal },
      a: {
        entry: '/** @public */\nexport interface Safe {}',
        deps: ['b'],
        bundled: ['fixture-b'],
        files: { 'published.d.ts': nominal },
        manifest: { types: 'published.d.ts' },
      },
    })
    const results = await findings(root)
    expect(
      results.some(
        (result) =>
          result.level === 'error' &&
          (result.ruleId === 'release-tags/split-nominal-identity' ||
            result.ruleId === 'workspace/unexamined') &&
          (result.message.text?.includes('published.d.ts') ?? false),
      ),
    ).toBe(true)
  })
  it('uses the actual declaration tag for a same-named subpath export', async () => {
    const root = await workspace({
      b: { entry: pub, files: { 'feature.d.ts': beta } },
      a: { entry: "export { Target } from 'fixture-b/feature'", deps: ['b'] },
    })
    expect(hasFinding(await findings(root), 'Target')).toBe(true)
  })
  it('does not borrow a beta tag for an unrelated public subpath', async () => {
    const root = await workspace({
      b: { entry: beta, files: { 'feature.d.ts': pub } },
      a: { entry: "export { Target } from 'fixture-b/feature'", deps: ['b'] },
    })
    expect(await findings(root)).toEqual([])
  })
  it('tracks a public default carrier through bundled declarations', async () => {
    const root = await workspace({
      c: { entry: '/** @beta */\nexport interface Leaf {}' },
      b: {
        entry:
          "import type { Leaf } from 'fixture-c';\n/** @beta */\nexport interface Wrapped { leaf: Leaf }",
        deps: ['c'],
      },
      a: {
        entry:
          "import type { Wrapped } from 'fixture-b';\n/** @public */\nexport default function make(): Wrapped",
        deps: ['b'],
        bundled: ['fixture-b'],
      },
    })
    expect(hasFinding(await findings(root), 'make')).toBe(true)
  })
  it('tracks the public overload through bundled declarations', async () => {
    const root = await workspace({
      c: { entry: '/** @beta */\nexport interface Leaf {}' },
      b: {
        entry:
          "import type { Leaf } from 'fixture-c';\n/** @beta */\nexport interface Wrapped { leaf: Leaf }",
        deps: ['c'],
      },
      a: {
        entry:
          "import type { Wrapped } from 'fixture-b';\n/** @beta */\nexport declare function f(x: number): Wrapped;\n/** @public */\nexport declare function f(x: string): Wrapped",
        deps: ['b'],
        bundled: ['fixture-b'],
      },
    })
    expect(hasFinding(await findings(root), 'f')).toBe(true)
  })
  it('attributes nested bundled references to the public signature', async () => {
    const root = await workspace({
      c: { entry: '/** @beta */\nexport interface Leaf {}' },
      b: {
        entry:
          "import type { Leaf } from 'fixture-c';\n/** @beta */\nexport interface Wrapped { leaf: Leaf }",
        deps: ['c'],
      },
      a: {
        entry:
          "import type { Wrapped } from 'fixture-b';\n/** @public */\nexport declare namespace API {\n/** @public */\nexport namespace A {\n/** @beta */\nexport function read(x: number): Wrapped }\n/** @public */\nexport namespace Z {\n/** @public */\nexport function read(x: string): Wrapped }\n}",
        deps: ['b'],
        bundled: ['fixture-b'],
      },
    })
    const warnings = (await findings(root)).filter(
      (result) => result.ruleId === 'release-tags/incompatible-cross-package',
    )
    expect(warnings).toHaveLength(1)
    expect(warnings[0]?.message.text).toContain(
      'fixture-a!API.Z.read:function(1)',
    )
    expect(warnings[0]?.message.text).toContain('fixture-c!Leaf:interface')
  })
  it('reports a bundled sibling without a model', async () => {
    const root = await workspace({
      b: { entry: nominal, noConfig: true },
      a: { entry: alias, deps: ['b'], bundled: ['fixture-b'] },
    })
    const results = await findings(root)
    expect(
      results.some(
        (result) =>
          result.ruleId === 'workspace/unexamined' &&
          result.level === 'error' &&
          (result.message.text?.includes('fixture-b') ?? false) &&
          (result.message.text?.includes('Alias') ?? false),
      ),
    ).toBe(true)
  })
  it('includes descendants not matched by a pnpm exclusion', async () => {
    const root = await workspace(
      {
        b: { entry: beta, dir: 'packages/excluded/b' },
        a: { entry: alias, deps: ['b'] },
      },
      'packages:\n  - "packages/**"\n  - "!packages/excluded"\n',
    )
    expect(hasFinding(await findings(root), 'Target')).toBe(true)
  })
  it('defaults to the workspace root when packages is omitted', async () => {
    const root = await workspace(
      {
        b: { entry: pub, dir: '.' },
        c: { entry: beta },
        a: { entry: "export { Target } from 'fixture-c'", deps: ['c'] },
      },
      'onlyBuiltDependencies: [esbuild]\n',
    )
    const log = await runWorkspaceCheck({ root })
    expect(log.runs[0]?.results).toEqual([])
    expect(log.runs[0]?.properties?.examinedPackages).toBe(1)
  })
  it('reports an unresolved relative star export', async () => {
    const root = await workspace({
      b: { entry: pub },
      a: {
        entry: "export * from './barrel'",
        files: { 'barrel.d.ts': pub },
        deps: ['b'],
      },
    })
    await fs.unlink(path.join(root, 'packages/a/barrel.d.ts'))
    const results = await findings(root)
    expect(
      results.some(
        (result) =>
          result.ruleId === 'workspace/unexamined' &&
          result.level === 'error' &&
          (result.message.text?.includes('barrel') ?? false),
      ),
    ).toBe(true)
  })
  it('reports a missing symbol through a local barrel', async () => {
    const root = await workspace({
      b: { entry: pub },
      a: {
        entry: "export * from './barrel'",
        files: { 'barrel.d.ts': alias },
        deps: ['b'],
      },
    })
    await fs.writeFile(
      path.join(root, 'packages/a/barrel.d.ts'),
      alias.replaceAll('Target', 'NotThere'),
    )
    const results = await findings(root)
    expect(
      results.some(
        (result) =>
          result.ruleId === 'workspace/unexamined' &&
          result.level === 'error' &&
          (result.message.text?.includes('NotThere') ?? false),
      ),
    ).toBe(true)
  })
  it('checks namespace re-exports through local barrels', async () => {
    const root = await workspace({
      b: { entry: beta },
      a: {
        entry: "export * as outer from './nested'",
        files: { 'nested.d.ts': "export { Target } from 'fixture-b'" },
        deps: ['b'],
      },
    })
    expect(hasFinding(await findings(root), 'Target')).toBe(true)
  })
  it('does not claim an indirect unbundled type was duplicated', async () => {
    const root = await workspace({
      b: { entry: nominal },
      c: {
        entry:
          "import type { Target } from 'fixture-b';\n/** @public */\nexport interface Wrapper { value: Target }",
        deps: ['b'],
      },
      a: {
        entry:
          "import type { Wrapper } from 'fixture-c';\n/** @public */\nexport declare class Target { private own: void }\n/** @public */\nexport type Alias = Wrapper",
        deps: ['b', 'c'],
        bundled: ['fixture-b'],
      },
    })
    expect(
      (await findings(root)).filter(
        (result) => result.ruleId === 'release-tags/split-nominal-identity',
      ),
    ).toEqual([])
  })
  it('rejects a re-export with an inferred rather than explicit tag', async () => {
    const root = await workspace({
      b: { entry: 'export interface Target {}' },
      a: { entry: "export { Target } from 'fixture-b'", deps: ['b'] },
    })
    const results = await findings(root)
    expect(
      results.some(
        (result) =>
          result.ruleId === 'workspace/unexamined' &&
          result.level === 'error' &&
          (result.message.text?.includes('Target') ?? false),
      ),
    ).toBe(true)
  })
  it('retains distinct origins for equally named nominal declarations', async () => {
    const root = await workspace({
      b: {
        entry:
          '/** @public */\nexport declare namespace X { /** @public */ class Target { private x: void } }\n/** @public */\nexport declare namespace Y { /** @public */ class Target { private y: void } }',
      },
      a: {
        entry:
          "import type { X, Y } from 'fixture-b';\n/** @public */\nexport type Pair = [X.Target, Y.Target]",
        deps: ['b'],
        bundled: ['fixture-b'],
      },
    })
    const results = (await findings(root)).filter(
      (result) =>
        result.ruleId === 'release-tags/split-nominal-identity' ||
        result.ruleId === 'workspace/unexamined',
    )
    expect(results).toHaveLength(2)
    expect(
      new Set(
        results.map(
          (result) => result.partialFingerprints?.['workspace-check/v1'],
        ),
      ).size,
    ).toBe(2)
  })
  it('identifies a nested unique symbol instead of a same-named function', async () => {
    const root = await workspace({
      b: {
        entry:
          '/** @public */\nexport declare namespace N {\n/** @public */\nexport const Key: unique symbol\n}\n/** @public */\nexport declare function Key(): void',
      },
      a: {
        entry: "export { N } from 'fixture-b'",
        deps: ['b'],
        bundled: ['fixture-b'],
      },
    })
    const result = (await findings(root)).find(
      (item) => item.ruleId === 'release-tags/split-nominal-identity',
    )
    expect(result?.level).toBe('error')
    expect(result?.partialFingerprints?.['workspace-check/v1']).toContain(
      'fixture-b!N.Key:var',
    )
    expect(result?.partialFingerprints?.['workspace-check/v1']).not.toContain(
      'fixture-b!Key:function',
    )
  })
  it('declares the normalizer build dependency and cache input', async () => {
    const manifest = JSON.parse(
      await fs.readFile(path.resolve(__dirname, '../package.json'), 'utf8'),
    ) as {
      scripts: Record<string, string>
      nx: { targets: Record<string, { inputs: string[] }> }
    }
    expect(manifest.scripts.build).toBe(
      'tsc && node ../declaration-file-normalizer/dist/cli.js dist/index.d.ts',
    )
    expect(manifest.nx.targets.build?.inputs).toContain('declarationNormalizer')
  })

  it('flags a beta member inside a re-exported public namespace', async () => {
    const root = await workspace({
      b: {
        entry:
          '/** @public */\nexport declare namespace NS {\n/** @beta */\nexport interface Inner { value: string }\n}',
      },
      a: {
        entry:
          "import { NS } from 'fixture-b';\n/** @public */\nexport declare function use(x: NS.Inner): void",
        deps: ['b'],
      },
    })
    expect(hasFinding(await findings(root), 'Inner')).toBe(true)
  })

  it('flags a beta overload hidden behind a public one', async () => {
    const root = await workspace({
      b: {
        entry:
          '/** @public */\nexport declare function read(x: string): string\n/** @beta */\nexport declare function read(x: number): number',
      },
      a: {
        entry: "export { read } from 'fixture-b';",
        deps: ['b'],
      },
    })
    expect(hasFinding(await findings(root), 'read')).toBe(true)
  })

  it('reports an unresolved workspace type as unexamined, never clean', async () => {
    const root = await workspace({
      b: { entry: pub },
      a: {
        entry:
          "import type { Missing } from 'fixture-b';\n/** @public */\nexport declare function use(x: Missing): void",
        deps: ['b'],
      },
    })
    const results = await findings(root)
    expect(
      results.some(
        (result) =>
          result.ruleId === 'workspace/unexamined' && result.level === 'error',
      ),
    ).toBe(true)
  })
})
