import { execFileSync } from 'node:child_process'
import {
  cpSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, expect, it } from 'vitest'

const packageDir = fileURLToPath(new URL('../', import.meta.url))
const manifest = JSON.parse(
  readFileSync(join(packageDir, 'package.json'), 'utf8'),
) as {
  name: string
  dependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
}

let root: string

/**
 * Installs the built package into a scratch project, with only its declared
 * dependencies and peers visible, the way a consumer's install would see it.
 */
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'eslint-plugin-declarations-'))
  const installed = join(root, 'node_modules', manifest.name)
  cpSync(join(packageDir, 'dist'), join(installed, 'dist'), {
    recursive: true,
  })
  copyFileSync(
    join(packageDir, 'package.json'),
    join(installed, 'package.json'),
  )
  for (const dependency of Object.keys({
    ...manifest.dependencies,
    ...manifest.peerDependencies,
  })) {
    const link = join(root, 'node_modules', dependency)
    mkdirSync(dirname(link), { recursive: true })
    symlinkSync(join(packageDir, 'node_modules', dependency), link, 'junction')
  }
})

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
})

const consumer = `
import type { ESLint, Linter, Rule } from 'eslint'
import plugin, {
  configs,
  type ApiExtractorEslintPlugin,
  type PluginConfigs,
} from '${manifest.name}'
import { resolveEntryPoints } from '${manifest.name}/node'

export const asPlugin: ESLint.Plugin = plugin
export const name: string = plugin.meta.name
export const typed: ApiExtractorEslintPlugin = plugin
export const rule: Rule.RuleModule = plugin.rules['missing-release-tag']
// @ts-expect-error Rule implementations are objects, so their types must reject numeric assignments.
export const severity: number = plugin.rules['missing-release-tag']
export const recommended = plugin.configs.recommended
export const legacy: string[] = plugin.configs['recommended-legacy'].plugins
export const named: PluginConfigs = configs
export const flat: Linter.Config[] = [plugin.configs.recommended]
export const withPlugin: Linter.Config = {
  plugins: { '@api-extractor-tools': plugin },
}
export const entry = resolveEntryPoints
`

it('declares no imports through unexported dependency paths', () => {
  const declarations = readdirSync(join(packageDir, 'dist'), {
    recursive: true,
    encoding: 'utf8',
  }).filter((file) => file.endsWith('.d.ts'))
  expect(declarations).toContain('eslint-plugin-public.d.ts')
  for (const file of declarations) {
    const text = readFileSync(join(packageDir, 'dist', file), 'utf8')
    expect(text, file).not.toMatch(/['"]@typescript-eslint\/[^'"]+\/dist\//)
  }
})

it.each([
  ['an ES module', 'consumer.mts'],
  ['a CommonJS module', 'consumer.cts'],
])(
  'type-checks as %s under NodeNext resolution with library checks on',
  (_kind, file) => {
    writeFileSync(join(root, file), consumer)
    writeFileSync(
      join(root, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          noEmit: true,
          strict: true,
          skipLibCheck: false,
          module: 'nodenext',
          moduleResolution: 'nodenext',
          types: [],
        },
        // The public rollup trims @alpha declarations, so check the alpha
        // rollup and the compiler's own declarations directly too.
        files: [
          file,
          `node_modules/${manifest.name}/dist/eslint-plugin-alpha.d.ts`,
          `node_modules/${manifest.name}/dist/index.d.ts`,
        ],
      }),
    )
    const tsc = createRequire(join(packageDir, 'package.json')).resolve(
      'typescript/bin/tsc',
    )
    let output = ''
    try {
      execFileSync(process.execPath, [tsc, '-p', join(root, 'tsconfig.json')], {
        cwd: root,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (error) {
      output = String((error as { stdout?: unknown }).stdout)
    }
    expect(output).toBe('')
  },
)
