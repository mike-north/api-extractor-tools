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

const fromCli = createRequire(
  createRequire(import.meta.url).resolve('@changesets/cli/package.json'),
)
const semver = fromCli('semver')

/** Repository-relative path of the owner's approval list. */
const approvalsPath = '.github/major-release-approvals.json'

export const policy = [
  "Major releases (including 0.x to 1.0) need the repository owner's explicit approval.",
  `To approve one, the owner adds { "package": <name>, "version": <exact version> } to ${approvalsPath}.`,
  'Agents and automation must never edit that file; ask the owner instead.',
].join('\n')

/**
 * Reads and validates the approval list.
 * @param {string} root
 * @returns {Promise<Array<{ package: string, version: string }>>}
 */
async function readApprovals(root) {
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
async function planTransitions(root) {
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
 * What npm has for a package, or null if npm has never seen it. Retries
 * network failures and 5xx answers twice; any other failure throws.
 * @param {string} name
 * @returns {Promise<{ latest: string, versions: string[] } | null>}
 */
async function npmLatest(name) {
  const url = `https://registry.npmjs.org/${name.replace('/', '%2f')}`
  for (let attempt = 1; ; attempt++) {
    let response
    try {
      response = await fetch(url, {
        headers: { accept: 'application/vnd.npm.install-v1+json' },
        signal: AbortSignal.timeout(30_000),
      })
    } catch (error) {
      if (attempt < 3) continue
      throw new Error(`${name}: npm registry unreachable: ${error.message}`)
    }
    if (response.status === 404) return null
    if (response.status >= 500 && attempt < 3) continue
    if (!response.ok) {
      throw new Error(`${name}: npm registry answered ${response.status}`)
    }
    return parseRegistryEntry(name, await response.json())
  }
}

/**
 * Reads the `latest` dist-tag and every published version from a registry
 * document.
 * @param {string} name
 * @param {any} body
 * @returns {{ latest: string, versions: string[] }}
 */
export function parseRegistryEntry(name, body) {
  const latest = body?.['dist-tags']?.latest
  const versions = body?.versions
  if (
    typeof latest !== 'string' ||
    versions === null ||
    typeof versions !== 'object'
  ) {
    throw new Error(
      `${name}: npm registry has no "latest" dist-tag or versions`,
    )
  }
  return { latest, versions: Object.keys(versions) }
}

/**
 * Transitions from what npm serves as `latest` to what is on disk. A version
 * npm already has is skipped, because `changeset publish` will not publish it
 * again.
 * @param {string} root
 * @param {(name: string) => Promise<{ latest: string, versions: string[] } | null>} [lookup]
 * @returns {Promise<Transition[]>}
 */
async function publishedTransitions(root, lookup = npmLatest) {
  const packages = await publicPackages(root)
  const transitions = await Promise.all(
    [...packages].map(async ([name, version]) => {
      const entry = await lookup(name)
      if (entry?.versions.includes(version)) return null
      return {
        name,
        from: entry?.latest ?? null,
        to: version,
        source: 'version on disk vs npm latest',
      }
    }),
  )
  return transitions.filter((t) => t !== null)
}

/**
 * Runs the requested checks and returns the unapproved major transitions.
 * @param {string} root
 * @param {Array<'plan' | 'published'>} modes
 * @param {{ lookup?: (name: string) => Promise<{ latest: string, versions: string[] } | null> }} [options]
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
