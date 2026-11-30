import { createRequire } from 'node:module'
import {
  analyzeChanges,
  createASTComparisonReport,
} from '../../../change-detector-core/dist/esm/index.js'
import * as ts from '../../../change-detector-core/node_modules/typescript/lib/typescript.js'

const require = createRequire(import.meta.url)
const { formatAPIChangesAsMarkdown } =
  require('../../dist/notes-generator.js') as typeof import('../../src/notes-generator.js')

const name = 'a' + '`x'.repeat(1_600_000) + '&'
const declaration = (member: string) =>
  `export declare namespace API { class C { ${member} } export { C as ${JSON.stringify(name)} }; }`
const analysis = analyzeChanges(
  declaration('run(): void;'),
  declaration(''),
  ts,
)
const report = createASTComparisonReport(analysis.results)
const markdown = formatAPIChangesAsMarkdown(report)

console.log(JSON.stringify({ length: markdown.length }))
