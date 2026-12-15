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
import { rules as ruleImplementations } from './rules'
import { recommendedRules, createFlatRecommendedConfig } from './configs'
import { VERSION } from './version'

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
   * ESLint's `Plugin` type.
   */
  rules: NonNullable<ESLint.Plugin['rules']>
  /** Ready-made configurations. */
  configs: PluginConfigs
}

/* eslint-disable @api-extractor-tools/public-on-non-exported -- `plugin` is the package's default export (`export default plugin` below); the rule does not yet follow a default export of an identifier */
/**
 * The ESLint plugin object.
 * @public
 */
const plugin: ApiExtractorEslintPlugin = {
  meta: {
    name: '@api-extractor-tools/eslint-plugin',
    version: VERSION,
  },
  // typescript-eslint's rule type describes the same objects as ESLint's.
  rules: ruleImplementations as unknown as ApiExtractorEslintPlugin['rules'],
  configs: {
    recommended: null as unknown as Linter.Config,
    'recommended-legacy': {
      plugins: ['@api-extractor-tools'],
      rules: recommendedRules as Linter.RulesRecord,
    },
  },
}
/* eslint-enable @api-extractor-tools/public-on-non-exported */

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

/**
 * The plugin's rules, also available as `plugin.rules`.
 *
 * @remarks
 * Node exposes the CommonJS `module.exports` object as the ES module default
 * import. This declaration gives that object the same ESLint rule type as the
 * plugin object.
 *
 * @public
 */
export const rules: ApiExtractorEslintPlugin['rules'] = plugin.rules

export { recommendedRules }

// Expose the plugin's fields directly on the CommonJS module object used by
// require() and Node's ESM default import. Keep the named rules export read-only.
if (typeof module !== 'undefined') {
  const exportsObj = module.exports as Record<string, unknown>
  for (const key of ['meta', 'configs', 'rules'] as const) {
    Object.defineProperty(exportsObj, key, {
      enumerable: true,
      configurable: true,
      writable: key !== 'rules',
      value: plugin[key],
    })
  }
}
