import * as ts from 'typescript'
import {
  analyzeChanges,
  createASTComparisonReport,
  formatASTReportAsMarkdown,
} from '../../dist/esm/index.js'

const scenario = process.argv[2] ?? 'backticks'
const names = {
  backticks: 'a' + '`x'.repeat(1_600_000) + '&',
  entities: 'a' + '&amp;'.repeat(1_100_000) + '&',
  lines: 'a' + 'x\n'.repeat(200_000) + '&',
}
const name = names[scenario as keyof typeof names]
if (name === undefined) throw new Error(`Unknown scenario: ${scenario}`)
const declaration = (member: string) =>
  `export declare namespace API { class C { ${member} } export { C as ${JSON.stringify(name)} }; }`
const analysis = analyzeChanges(
  declaration('run(): void;'),
  declaration(''),
  ts,
)
const report = createASTComparisonReport(analysis.results)
const markdown = formatASTReportAsMarkdown(report, { flattenNested: true })

console.log(JSON.stringify({ length: markdown.length }))
