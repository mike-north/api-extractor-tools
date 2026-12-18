// ESLint reads a package's bulk suppressions (eslint-suppressions.json) relative to its working
// directory, so staged files inside a package are linted from that package's directory.
import { relative, sep } from 'node:path'

/** Group staged files by workspace package and lint each group from its package. */
function eslintByPackage(files) {
  const groups = new Map()
  for (const file of files) {
    const [top, name] = relative(process.cwd(), file).split(sep)
    const dir =
      (top === 'libs' || top === 'apps') && name ? `${top}/${name}` : '.'
    groups.set(dir, [...(groups.get(dir) ?? []), file])
  }
  return Array.from(
    groups,
    ([dir, group]) =>
      `pnpm --dir ${dir} exec eslint --fix --cache ${group.map((file) => JSON.stringify(file)).join(' ')}`,
  )
}

export default {
  '*.{ts,mts,cts}': eslintByPackage,
  '*.{js,ts,json,md,mts,cts,mjs,cjs}': ['prettier --write'],
  '*.md': ['markdownlint-cli2 --fix'],
}
