/* eslint-disable tsdoc/syntax -- JSDoc type annotations in this script are not TSDoc */
import * as ts from 'typescript'
import {
  analyzeChanges,
  createASTComparisonReport,
  formatASTReportAsMarkdown,
} from '../../dist/esm/index.js'

const scenario = globalThis.process.argv[2] ?? 'backticks'
const names = {
  backticks: 'a' + '`x'.repeat(1_600_000) + '&',
  entities: 'a' + '&amp;'.repeat(1_100_000) + '&',
  lines: 'a' + 'x\n'.repeat(200_000) + '&',
}
if (!(scenario in names)) throw new Error(`Unknown scenario: ${scenario}`)
const name = names[/** @type {keyof typeof names} */ (scenario)]
/** @param {string} member */
const declaration = (member) =>
  `export declare namespace API { class C { ${member} } export { C as ${JSON.stringify(name)} }; }`
const analysis = analyzeChanges(
  declaration('run(): void;'),
  declaration(''),
  ts,
)
const report = createASTComparisonReport(analysis.results)
const markdown = formatASTReportAsMarkdown(report, { flattenNested: true })

globalThis.console.log(JSON.stringify({ length: markdown.length }))
