/**
 * ESLint rules for API Extractor.
 * @internal
 */

import type { TSESLint } from '@typescript-eslint/utils'
import type {
  MissingReleaseTagRuleOptions,
  OverrideKeywordRuleOptions,
  PackageDocumentationRuleOptions,
  ValidEnumTypeRuleOptions,
} from '../types'
import { missingReleaseTag } from './missing-release-tag'
import { overrideKeyword } from './override-keyword'
import { packageDocumentation } from './package-documentation'
import { forgottenExport } from './forgotten-export'
import type { ForgottenExportRuleOptions } from './forgotten-export'
import { incompatibleReleaseTags } from './incompatible-release-tags'
import type { IncompatibleReleaseTagsRuleOptions } from './incompatible-release-tags'
import { extraReleaseTag } from './extra-release-tag'
import type { ExtraReleaseTagRuleOptions } from './extra-release-tag'
import { publicOnPrivateMember } from './public-on-private-member'
import type { PublicOnPrivateMemberRuleOptions } from './public-on-private-member'
import { publicOnNonExported } from './public-on-non-exported'
import type { PublicOnNonExportedRuleOptions } from './public-on-non-exported'
import { validEnumType } from './valid-enum-type'

/**
 * All available ESLint rules.
 *
 * @remarks
 * The type is spelled out through the public `TSESLint` namespace. Left to inference, TypeScript prints the rule type through
 * `@typescript-eslint/utils/dist/ts-eslint`, a path that package's exports map
 * does not expose, and the declarations then fail to resolve for consumers.
 *
 * @alpha
 */
export const rules: {
  readonly 'missing-release-tag': TSESLint.RuleModule<
    'missingReleaseTag',
    [MissingReleaseTagRuleOptions]
  >
  readonly 'override-keyword': TSESLint.RuleModule<
    'missingOverrideKeyword',
    [OverrideKeywordRuleOptions]
  >
  readonly 'package-documentation': TSESLint.RuleModule<
    'missingPackageDocumentation' | 'unexpectedPackageDocumentation',
    [PackageDocumentationRuleOptions]
  >
  readonly 'forgotten-export': TSESLint.RuleModule<
    'forgottenExport',
    [ForgottenExportRuleOptions]
  >
  readonly 'incompatible-release-tags': TSESLint.RuleModule<
    'incompatibleReleaseTags',
    [IncompatibleReleaseTagsRuleOptions]
  >
  readonly 'extra-release-tag': TSESLint.RuleModule<
    'extraReleaseTag',
    [ExtraReleaseTagRuleOptions]
  >
  readonly 'public-on-private-member': TSESLint.RuleModule<
    'publicOnPrivateMember',
    [PublicOnPrivateMemberRuleOptions]
  >
  readonly 'public-on-non-exported': TSESLint.RuleModule<
    'publicOnNonExported',
    [PublicOnNonExportedRuleOptions]
  >
  readonly 'valid-enum-type': TSESLint.RuleModule<
    | 'missingValue'
    | 'invalidValue'
    | 'multipleEnumTypes'
    | 'invalidConstruct'
    | 'missingEnumType',
    [ValidEnumTypeRuleOptions]
  >
} = {
  'missing-release-tag': missingReleaseTag,
  'override-keyword': overrideKeyword,
  'package-documentation': packageDocumentation,
  'forgotten-export': forgottenExport,
  'incompatible-release-tags': incompatibleReleaseTags,
  'extra-release-tag': extraReleaseTag,
  'public-on-private-member': publicOnPrivateMember,
  'public-on-non-exported': publicOnNonExported,
  'valid-enum-type': validEnumType,
}
