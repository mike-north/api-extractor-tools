/**
 * Blocks any release that would raise a public package's major version (0.x to
 * 1.0, or N.x to N+1.0) unless the repository owner has approved that exact
 * version in `.github/major-release-approvals.json`.
 *
 * Two checks run, and the script runs both when no mode is given:
 *
 * - `plan` asks Changesets for the release plan of the pending changesets and
 *   compares each release's new version with its current one. It catches a
 *   `major` changeset (and a dependency-driven major bump) before a version
 *   pull request is opened or merged.
 * - `published` compares each package's version on disk with the version npm
 *   tags `latest`. It catches a version that was already applied, whether by
 *   `changeset version` or by hand, before `changeset publish` ships it. A
 *   package that was never published must start below 1.0.0.
 *
 * Moving down (for example from 1.0.1 to 0.2.0) is never blocked. Every
 * malformed input fails closed.
 */
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const fromCli = createRequire(
  createRequire(import.meta.url).resolve('@changesets/cli/package.json'),
)
const semver = fromCli('semver')

/** Repository-relative path of the owner's approval list. */
export const approvalsPath = '.github/major-release-approvals.json'

const policy = [
  "Major releases (including 0.x to 1.0) need the repository owner's explicit approval.",
  `To approve one, the owner adds { "package": <name>, "version": <exact version> } to ${approvalsPath}.`,
  'Agents and automation must never edit that file; ask the owner instead.',
].join('\n')

/**
 * Reads and validates the approval list.
 * @param {string} root
 * @returns {Promise<Array<{ package: string, version: string }>>}
 */
export async function readApprovals(root) {
  const text = await readFile(join(root, approvalsPath), 'utf8')
  const data = JSON.parse(text)
  if (
    data === null ||
    typeof data !== 'object' ||
    !Array.isArray(data.approvals)
  ) {
    throw new Error(
      `${approvalsPath}: expected an object with an "approvals" array`,
    )
  }
  for (const entry of data.approvals) {
    if (
      entry === null ||
      typeof entry !== 'object' ||
      typeof entry.package !== 'string' ||
      typeof entry.version !== 'string' ||
      !semver.valid(entry.version) ||
      semver.clean(entry.version) !== entry.version
    ) {
      throw new Error(
        `${approvalsPath}: every approval needs a "package" name and an exact "version"; got ${JSON.stringify(entry)}`,
      )
    }
  }
  return data.approvals
}

/**
 * Returns the major of a version, failing closed on anything that is not
 * exact SemVer.
 * @param {unknown} version
 * @param {string} identity
 */
function majorOf(version, identity) {
  if (
    typeof version !== 'string' ||
    !semver.valid(version) ||
    semver.clean(version) !== version
  ) {
    throw new Error(`${identity}: invalid version ${JSON.stringify(version)}`)
  }
  return semver.major(version)
}

/**
 * A transition is one package moving from a baseline version (or none, for a
 * package npm has never seen) to a target version.
 * @typedef {{ name: string, from: string | null, to: string, source: string }} Transition
 */

/**
 * Lists the transitions that raise a major version and are not approved.
 * @param {Transition[]} transitions
 * @param {Array<{ package: string, version: string }>} approvals
 * @returns {Transition[]}
 */
export function unapprovedMajors(transitions, approvals) {
  return transitions.filter(({ name, from, to }) => {
    const target = majorOf(to, name)
    const baseline = from === null ? 0 : majorOf(from, name)
    if (target <= baseline) return false
    return !approvals.some((a) => a.package === name && a.version === to)
  })
}

/**
 * Public workspace packages, keyed by name.
 * @param {string} root
 * @returns {Promise<Map<string, string>>}
 */
async function publicPackages(root) {
  const { getPackages } = fromCli('@manypkg/get-packages')
  const { packages } = await getPackages(root)
  const result = new Map()
  for (const { packageJson } of packages) {
    if (packageJson.private === true) continue
    result.set(packageJson.name, packageJson.version)
  }
  return result
}

/**
 * Transitions from the pending changesets' release plan.
 * @param {string} root
 * @returns {Promise<Transition[]>}
 */
export async function planTransitions(root) {
  const getReleasePlan = fromCli('@changesets/get-release-plan')
  const plan = await (getReleasePlan.default ?? getReleasePlan)(root)
  const published = await publicPackages(root)
  return plan.releases
    .filter((release) => published.has(release.name) && release.type !== 'none')
    .map((release) => ({
      name: release.name,
      from: release.oldVersion,
      to: release.newVersion,
      source: 'pending changesets',
    }))
}

/**
 * The version npm tags `latest` for a package, or null if npm has never seen
 * it. Any other registry failure throws.
 * @param {string} name
 * @returns {Promise<string | null>}
 */
async function npmLatest(name) {
  const registry = 'https://registry.npmjs.org/'
  const response = await fetch(`${registry}${name.replace('/', '%2f')}`, {
    headers: { accept: 'application/vnd.npm.install-v1+json' },
  })
  if (response.status === 404) return null
  if (!response.ok) {
    throw new Error(`${name}: npm registry answered ${response.status}`)
  }
  const body = await response.json()
  const latest = body?.['dist-tags']?.latest
  if (typeof latest !== 'string') {
    throw new Error(`${name}: npm registry has no "latest" dist-tag`)
  }
  return latest
}

/**
 * Transitions from what npm serves as `latest` to what is on disk.
 * @param {string} root
 * @param {(name: string) => Promise<string | null>} [lookup]
 * @returns {Promise<Transition[]>}
 */
export async function publishedTransitions(root, lookup = npmLatest) {
  const packages = await publicPackages(root)
  return Promise.all(
    [...packages].map(async ([name, version]) => ({
      name,
      from: await lookup(name),
      to: version,
      source: 'version on disk vs npm latest',
    })),
  )
}

/**
 * Runs the requested checks and returns the unapproved major transitions.
 * @param {string} root
 * @param {Array<'plan' | 'published'>} modes
 * @param {{ lookup?: (name: string) => Promise<string | null> }} [options]
 */
export async function check(root, modes, options = {}) {
  const approvals = await readApprovals(root)
  const transitions = []
  if (modes.includes('plan')) transitions.push(...(await planTransitions(root)))
  if (modes.includes('published')) {
    transitions.push(...(await publishedTransitions(root, options.lookup)))
  }
  return unapprovedMajors(transitions, approvals)
}

async function main() {
  const arg = process.argv[2]
  const modes =
    arg === undefined
      ? ['plan', 'published']
      : arg === 'plan' || arg === 'published'
        ? [arg]
        : null
  if (modes === null) {
    console.error(
      `Unknown mode ${JSON.stringify(arg)}; use "plan", "published" or nothing for both.`,
    )
    process.exit(2)
  }
  let violations
  try {
    violations = await check(process.cwd(), modes)
  } catch (error) {
    console.error(
      `Major release check could not prove this release safe: ${error.message}`,
    )
    console.error(policy)
    process.exit(1)
  }
  if (violations.length > 0) {
    console.error('Unapproved major release:')
    for (const v of violations) {
      console.error(
        `  ${v.name}: ${v.from ?? '(never published)'} -> ${v.to} (${v.source})`,
      )
    }
    console.error(policy)
    process.exit(1)
  }
  console.log(`No unapproved major releases (${modes.join(', ')}).`)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await main()
}
