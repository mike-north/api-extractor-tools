/** Builds independent SARIF logs and renders text exclusively from their results. */
import * as path from 'node:path'
import type * as sarif from 'sarif'

const helpUri =
  'https://github.com/mike-north/api-extractor-tools/tree/main/tools/workspace-check#readme'

/** Encodes a root-relative artifact path as a SARIF URI. @internal */
export function artifactUri(root: string, filename: string): string {
  return path
    .relative(root, filename)
    .split(path.sep)
    .map(encodeURIComponent)
    .join('/')
}

/** Creates a SARIF log whose metadata is owned by that log. @internal */
export function makeLog(
  version: string,
  results: sarif.Result[],
  examinedPackages: number,
  unexaminedPackages: { package: string; reason: string }[],
): sarif.Log {
  const rules: sarif.ReportingDescriptor[] = [
    {
      id: 'release-tags/incompatible-cross-package',
      shortDescription: { text: 'Incompatible release tags across packages' },
      helpUri,
    },
    {
      id: 'release-tags/split-nominal-identity',
      shortDescription: {
        text: 'Nominal identity emitted into multiple packages',
      },
      helpUri,
    },
    {
      id: 'workspace/unexamined',
      shortDescription: { text: 'Package could not be examined' },
      helpUri,
    },
  ]
  const grouped = new Map<string, string[]>()
  for (const issue of unexaminedPackages) {
    const reasons = grouped.get(issue.package) ?? []
    if (!reasons.includes(issue.reason)) reasons.push(issue.reason)
    grouped.set(issue.package, reasons)
  }
  const unexamined = [...grouped].map(([name, reasons]) => ({
    package: name,
    reasons,
  }))
  return {
    version: '2.1.0',
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    runs: [
      {
        tool: { driver: { name: 'workspace-check', version, rules } },
        results,
        properties: { examinedPackages, unexaminedPackages: unexamined },
      },
    ],
  }
}

/** Renders results and examination counts stored in a SARIF log. @internal */
export function formatText(log: sarif.Log): string {
  const run = log.runs[0]
  const lines = (run?.results ?? []).map((result) => {
    const location =
      result.locations?.[0]?.physicalLocation?.artifactLocation?.uri ?? ''
    return `${location}: ${result.level ?? 'warning'} ${result.ruleId ?? ''}: ${result.message.text ?? ''}`
  })
  const properties = run?.properties as Record<string, unknown> | undefined
  const examined = properties?.examinedPackages
  const unexamined = properties?.unexaminedPackages
  if (typeof examined === 'number' && Array.isArray(unexamined))
    lines.push(
      `Examined ${String(examined)} package(s); ${String(unexamined.length)} unexamined.`,
    )
  return lines.join('\n')
}
