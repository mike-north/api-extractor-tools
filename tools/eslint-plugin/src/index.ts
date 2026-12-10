/**
 * ESLint plugin providing authoring-time feedback for API Extractor.
 *
 * @example
 * Using with flat config (eslint.config.js):
 * ```js
 * import apiExtractorPlugin from '@api-extractor-tools/eslint-plugin';
 *
 * export default [
 *   apiExtractorPlugin.configs.recommended,
 * ];
 * ```
 *
 * @example
 * Using with legacy config (.eslintrc.js):
 * ```js
 * module.exports = {
 *   plugins: ['@api-extractor-tools'],
 *   extends: ['plugin:@api-extractor-tools/recommended-legacy'],
 * };
 * ```
 *
 * @packageDocumentation
 */

import type { ESLint, Linter } from 'eslint'
import { rules } from './rules'
import { recommendedRules, createFlatRecommendedConfig } from './configs'

// Re-export types
export type {
  ApiExtractorConfig,
  ApiExtractorLogLevel,
  ApiExtractorMessagesConfig,
  MessageConfig,
  ReleaseTag,
  MissingReleaseTagRuleOptions,
  OverrideKeywordRuleOptions,
  PackageDocumentationRuleOptions,
  ResolvedEntryPoints,
  ValidEnumTypeRuleOptions,
} from './types'
export type { ForgottenExportRuleOptions } from './rules/forgotten-export'
export type { IncompatibleReleaseTagsRuleOptions } from './rules/incompatible-release-tags'
export type { ExtraReleaseTagRuleOptions } from './rules/extra-release-tag'
export type { PublicOnPrivateMemberRuleOptions } from './rules/public-on-private-member'
export type { PublicOnNonExportedRuleOptions } from './rules/public-on-non-exported'

export { RELEASE_TAGS } from './types'

// Re-export TSDoc utilities (browser-safe)
export {
  parseTSDocComment,
  extractReleaseTag,
  hasOverrideTag,
  hasPackageDocumentation,
  getLeadingTSDocComment,
  findAllTSDocComments,
  extractEnumType,
  type EnumTypeValue,
  type EnumTypeExtraction,
} from './utils/tsdoc-parser'

/**
 * Plugin configuration type.
 *
 * @remarks
 * A type alias rather than an interface, so that it is assignable to the
 * record of configs in ESLint's own `Plugin` type.
 *
 * @public
 */
export type PluginConfigs = {
  /** The recommended rules as a flat config, for `eslint.config.js`. */
  recommended: Linter.Config
  /** The recommended rules for a legacy `.eslintrc` config. */
  'recommended-legacy': {
    plugins: string[]
    rules: Linter.RulesRecord
  }
}

/**
 * The ESLint plugin type.
 * @public
 */
export interface ApiExtractorEslintPlugin {
  /** The plugin's name and version. */
  meta: {
    name: string
    version: string
  }
  /**
   * The rules, keyed by rule name without the plugin prefix.
   *
   * @remarks
   * Typed with ESLint's own rule type, so that the plugin is assignable to
   * ESLint's `Plugin` type. The named `rules` export keeps each rule's
   * options and message IDs.
   */
  rules: NonNullable<ESLint.Plugin['rules']>
  /** Ready-made configurations. */
  configs: PluginConfigs
}

/**
 * The ESLint plugin object.
 * @public
 */
const plugin: ApiExtractorEslintPlugin = {
  meta: {
    name: '@api-extractor-tools/eslint-plugin',
    version: '0.0.1',
  },
  // typescript-eslint's rule type describes the same objects as ESLint's.
  rules: rules as unknown as NonNullable<ESLint.Plugin['rules']>,
  configs: {
    recommended: null as unknown as Linter.Config,
    'recommended-legacy': {
      plugins: ['@api-extractor-tools'],
      rules: recommendedRules as Linter.RulesRecord,
    },
  },
}

// Add flat config after plugin is defined (needed for self-reference)
// typescript-eslint's config type describes the same object as ESLint's.
plugin.configs.recommended = createFlatRecommendedConfig(
  plugin as unknown as Record<string, unknown>,
) as Linter.Config

export default plugin

/**
 * The plugin's ready-made configurations, also available as `plugin.configs`.
 *
 * @remarks
 * Exported by name so that an ES module's default import of this CommonJS
 * package, which is the whole module, is typed with the plugin's members.
 *
 * @public
 */
export const configs: PluginConfigs = plugin.configs

/**
 * The plugin's name and version, also available as `plugin.meta`.
 * @public
 */
export const meta: ApiExtractorEslintPlugin['meta'] = plugin.meta

// Named exports for CommonJS compatibility
export { rules }
export { recommendedRules }

// CJS→ESM interop: define the plugin's public `meta`, `configs`, and `rules`
// properties directly on `module.exports` so that ESM consumers using Node's CJS
// interop see `plugin.configs` on the default import rather than needing
// `plugin.default.configs` (the "double-default" problem).
// When TypeScript compiles `export default plugin` it sets `exports.default = plugin`,
// but ESM interop wraps the whole module.exports object as the namespace — meaning
// `import p from '...'` gives `module.exports`, not `module.exports.default`.
// Defining these plugin properties on `module.exports` fixes this for ESM consumers
// while leaving named CJS consumers unaffected.
//
// We use Object.defineProperty to redefine properties because TypeScript's CJS emit
// defines named exports with getter-only descriptors, making direct assignment throw.
if (typeof module !== 'undefined') {
  const exportsObj = module.exports as Record<string, unknown>
  for (const key of ['meta', 'configs', 'rules'] as const) {
    Object.defineProperty(exportsObj, key, {
      enumerable: true,
      configurable: true,
      value: plugin[key],
    })
  }
}
