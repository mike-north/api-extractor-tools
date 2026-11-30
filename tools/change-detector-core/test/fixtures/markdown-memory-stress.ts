import * as ts from 'typescript'
import {
  analyzeChanges,
  createASTComparisonReport,
  formatASTReportAsMarkdown,
} from '../../dist/esm/index.js'

const name = 'a' + '`x'.repeat(1_600_000) + '&'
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
