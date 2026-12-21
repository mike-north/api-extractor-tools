import { afterAll, describe, expect, it } from 'vitest'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { classifyPackage } from '../src/package-shape'

const dirs: string[] = []
afterAll(async () => {
  await Promise.all(
    dirs.map((dir) => fs.rm(dir, { recursive: true, force: true })),
  )
})

async function pkg(
  manifest: Record<string, unknown>,
  files: string[] = ['index.d.ts', 'index.d.mts', 'index.d.cts'],
): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'package-shape-'))
  dirs.push(dir)
  await fs.writeFile(path.join(dir, 'package.json'), JSON.stringify(manifest))
  for (const file of files) await fs.writeFile(path.join(dir, file), '')
  return dir
}

async function reasons(manifest: Record<string, unknown>): Promise<string[]> {
  const shape = await classifyPackage(await pkg(manifest))
  return shape.kind === 'unsupported' ? shape.reasons : []
}

describe('package shape allow-list', () => {
  it('supports a flat types field', async () => {
    const shape = await classifyPackage(await pkg({ types: 'index.d.ts' }))
    expect(shape.kind).toBe('supported')
  })

  it('supports import and default conditions and ignores require', async () => {
    const shape = await classifyPackage(
      await pkg({
        exports: {
          '.': {
            import: { types: './index.d.mts' },
            require: { types: './index.d.cts' },
          },
        },
      }),
    )
    expect(shape).toMatchObject({
      kind: 'supported',
      entries: [{ subpath: '.' }],
    })
    if (shape.kind === 'supported')
      expect(path.basename(shape.entries[0]?.file ?? '')).toBe('index.d.mts')
  })

  it('supports exports written as conditions only', async () => {
    const shape = await classifyPackage(
      await pkg({ exports: { types: './index.d.ts', default: './index.js' } }),
    )
    expect(shape.kind).toBe('supported')
  })

  it('reports a package with only require declarations', async () => {
    expect(
      (
        await reasons({
          exports: { '.': { require: { types: './index.d.cts' } } },
        })
      ).join(' '),
    ).toContain('no ESM declarations')
  })

  it.each([
    [
      'typesVersions without exports',
      { typesVersions: { '*': {} } },
      'typesVersions',
    ],
    ['no types field', { main: 'index.js' }, 'no types'],
    [
      'wildcard subpath',
      { exports: { '.': './index.d.ts', './*': './*.d.ts' } },
      'wildcard',
    ],
    [
      'other condition',
      { exports: { '.': { node: './index.d.ts' } } },
      'condition node',
    ],
    [
      'string exports',
      { exports: './index.d.ts' },
      'exports must be an object',
    ],
    [
      'array exports',
      { exports: ['./index.d.ts'] },
      'exports must be an object',
    ],
    ['no dot entry', { exports: { './x': './index.d.ts' } }, 'no "." entry'],
    ['missing file', { types: 'missing.d.ts' }, 'missing declaration'],
  ])('reports %s by name', async (_name, manifest, expected) => {
    expect((await reasons(manifest)).join(' ')).toContain(expected)
  })
})
