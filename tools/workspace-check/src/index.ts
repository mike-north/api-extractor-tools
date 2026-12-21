/** Public workspace-check API wiring. */
/** Options for examining a workspace. @public */
export interface WorkspaceCheckOptions {
  /** Workspace root directory. */
  root: string
  /** Treat incompatible release tags as errors. */
  strict?: boolean
  /** Checks to run; omitted runs all checks. */
  checks?: readonly 'release-tags'[]
}

export { runWorkspaceCheck } from './checker'
