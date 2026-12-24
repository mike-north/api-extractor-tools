import { availableParallelism } from 'node:os'

/**
 * Measure a package against its own Vitest suite. Running from each package
 * preserves its aliases, environment and workspace dependency resolution.
 */
export default {
  testRunner: 'vitest',
  plugins: ['@stryker-mutator/vitest-runner'],
  packageManager: 'pnpm',
  mutate: [
    'src/**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs}',
    '!src/**/*.d.{ts,mts,cts}',
    '!src/**/{__tests__,fixtures,__fixtures__,generated}/**',
    '!src/**/*.{spec,test,generated}.*',
    '!src/version.ts', // Build-injected package metadata.
  ],
  // Keep the same depth as tools/<package> for workspace-relative fixtures.
  tempDirName: '../../.stryker-tmp',
  tsconfigFile: '../../tsconfig.json',
  cleanTempDir: 'always',
  ignorePatterns: [
    'coverage',
    'reports',
    '.scratch',
    // Instrumentation changes elapsed time and heap use in the DSL benchmarks.
    'tests/dsl/integration/performance.test.ts',
  ],
  disableTypeChecks: false, // Vitest transpiles the instrumented sources.
  coverageAnalysis: 'perTest',
  // Bound simultaneous TypeScript/compiler and jsdom instances on larger hosts.
  concurrency: Math.min(8, availableParallelism()),
  incremental: true,
  incrementalFile: 'reports/mutation/incremental.json',
  reporters: ['progress', 'clear-text', 'json'],
  // Keep the console score table readable. The JSON retains each replacement.
  clearTextReporter: { reportTests: false, reportMutants: false },
  jsonReporter: { fileName: 'reports/mutation/mutation.json' },
}
