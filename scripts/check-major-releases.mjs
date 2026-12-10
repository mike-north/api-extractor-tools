/**
 * CLI for the major-release gate; see major-releases.mjs. Usage:
 * `node scripts/check-major-releases.mjs [plan|published]`, both when omitted.
 */
import { check, policy } from './major-releases.mjs'

const arg = process.argv[2]
const modes =
  process.argv.length > 3
    ? null
    : arg === undefined
      ? ['plan', 'published']
      : arg === 'plan' || arg === 'published'
        ? [arg]
        : null
if (modes === null) {
  console.error(
    `Unexpected arguments ${JSON.stringify(process.argv.slice(2))}; use "plan", "published" or nothing for both.`,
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
