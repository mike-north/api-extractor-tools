/**
 * Cross-package checks for API Extractor models.
 *
 * @packageDocumentation
 */
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { ExtractorConfig } from '@microsoft/api-extractor'
import {
  ApiDeclaredItem,
  ApiItemKind,
  ExcerptTokenKind,
  ApiModel,
  ApiReleaseTagMixin,
  ReleaseTag,
} from '@microsoft/api-extractor-model'
import type { ApiItem, ApiPackage } from '@microsoft/api-extractor-model'
import { glob } from 'fast-glob'
import * as ts from 'typescript'
import * as yaml from 'yaml'
import type * as sarif from 'sarif'

/** Options for examining a workspace. @public */
export interface WorkspaceCheckOptions {
  /** Workspace root directory. */
  root: string
  /** Treat incompatible release tags as errors. */
  strict?: boolean
  /** Checks to run; omitted runs all checks. */
  checks?: readonly 'release-tags'[]
}

interface WorkspacePackage {
  name: string
  config: ExtractorConfig
  configPath: string
  model: ApiPackage
}

const helpUri =
  'https://github.com/mike-north/api-extractor-tools/tree/main/tools/workspace-check#readme'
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

function* walk(item: ApiItem): Generator<ApiItem> {
  yield item
  for (const child of item.members) yield* walk(child)
}

function sourceLocation(
  root: string,
  pkg: WorkspacePackage,
  item?: ApiItem,
): string {
  if (item instanceof ApiDeclaredItem && item.fileUrlPath) {
    return path
      .relative(root, path.resolve(pkg.config.projectFolder, item.fileUrlPath))
      .split(path.sep)
      .join('/')
  }
  return path.relative(root, pkg.configPath).split(path.sep).join('/')
}

function nominalDeclarations(source: string, filename: string): Set<string> {
  const found = new Set<string>()
  const file = ts.createSourceFile(
    filename,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  )
  for (const node of file.statements) {
    if (
      ts.isClassDeclaration(node) &&
      node.name &&
      node.members.some(
        (member) =>
          (member.name !== undefined && ts.isPrivateIdentifier(member.name)) ||
          (ts.canHaveModifiers(member) &&
            ts
              .getModifiers(member)
              ?.some(
                (modifier) =>
                  modifier.kind === ts.SyntaxKind.PrivateKeyword ||
                  modifier.kind === ts.SyntaxKind.ProtectedKeyword,
              )),
      )
    ) {
      found.add(node.name.text)
    }
    if (ts.isVariableStatement(node)) {
      for (const declaration of node.declarationList.declarations) {
        if (
          ts.isIdentifier(declaration.name) &&
          declaration.type &&
          ts.isTypeOperatorNode(declaration.type) &&
          declaration.type.operator === ts.SyntaxKind.UniqueKeyword
        )
          found.add(declaration.name.text)
      }
    }
  }
  return found
}

/** Examines a workspace and returns its findings as SARIF. @public */
export async function runWorkspaceCheck(
  options: WorkspaceCheckOptions,
): Promise<sarif.Log> {
  const root = path.resolve(options.root)
  const results: sarif.Result[] = []
  const seen = new Set<string>()
  const add = (
    ruleId: string,
    level: sarif.Result['level'],
    pkg: WorkspacePackage,
    item: ApiItem,
    target: ApiItem,
    message: string,
  ): void => {
    const fingerprint = `${pkg.name}|${item.canonicalReference.toString()}|${target.canonicalReference.toString()}|${ruleId}`
    if (seen.has(fingerprint)) return
    seen.add(fingerprint)
    results.push({
      ruleId,
      level,
      message: { text: message },
      locations: [
        {
          physicalLocation: {
            artifactLocation: { uri: sourceLocation(root, pkg, item) },
          },
        },
      ],
      partialFingerprints: { 'workspace-check/v1': fingerprint },
    })
  }
  const unexamined = (configPath: string, message: string): void => {
    results.push({
      ruleId: 'workspace/unexamined',
      level: 'error',
      message: { text: message },
      locations: [
        {
          physicalLocation: {
            artifactLocation: {
              uri: path.relative(root, configPath).split(path.sep).join('/'),
            },
          },
        },
      ],
    })
  }
  const metadata = JSON.parse(
    await fs.readFile(path.join(__dirname, '../package.json'), 'utf8'),
  ) as { version: string }
  if (options.checks && !options.checks.includes('release-tags')) {
    return {
      version: '2.1.0',
      $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
      runs: [
        {
          tool: {
            driver: {
              name: 'workspace-check',
              version: metadata.version,
              rules,
            },
          },
          results,
        },
      ],
    }
  }
  const workspace = yaml.parse(
    await fs.readFile(path.join(root, 'pnpm-workspace.yaml'), 'utf8'),
  ) as { packages?: string[] }
  const paths = await glob(
    (workspace.packages ?? []).map(
      (pattern) => `${pattern}/api-extractor.json`,
    ),
    { cwd: root, absolute: true },
  )
  const model = new ApiModel()
  const packages: WorkspacePackage[] = []
  for (const configPath of paths.sort()) {
    try {
      const config = ExtractorConfig.prepare({
        configObject: ExtractorConfig.loadFile(configPath),
        configObjectFullPath: configPath,
        packageJsonFullPath: path.join(
          path.dirname(configPath),
          'package.json',
        ),
      })
      try {
        await fs.access(config.apiJsonFilePath)
      } catch {
        unexamined(
          configPath,
          `Missing ${path.relative(root, config.apiJsonFilePath)}; run the build first (build:api-artifacts).`,
        )
        continue
      }
      const pkg = model.loadPackage(config.apiJsonFilePath)
      packages.push({ name: pkg.name, config, configPath, model: pkg })
    } catch (error) {
      unexamined(
        configPath,
        `Could not examine ${path.relative(root, configPath)}: ${String(error)}`,
      )
    }
  }
  for (const pkg of packages) {
    for (const item of walk(pkg.model)) {
      if (
        !(item instanceof ApiDeclaredItem) ||
        !ApiReleaseTagMixin.isBaseClassOf(item) ||
        item.releaseTag === ReleaseTag.None
      )
        continue
      for (const token of item.excerpt.spannedTokens) {
        if (
          token.kind !== ExcerptTokenKind.Reference ||
          !token.canonicalReference
        )
          continue
        const target = model.resolveDeclarationReference(
          token.canonicalReference,
          item,
        ).resolvedApiItem
        const targetPackage = target?.getAssociatedPackage()
        if (!target) {
          const reference = token.canonicalReference.toString()
          const sibling = packages.find(
            (candidate) =>
              candidate.name !== pkg.name &&
              reference.startsWith(`${candidate.name}!`),
          )
          if (sibling) {
            const key = `${pkg.name}|${reference}|unresolved`
            if (!seen.has(key)) {
              seen.add(key)
              unexamined(
                pkg.configPath,
                `Could not resolve workspace reference ${reference} from ${pkg.name}.`,
              )
            }
          }
        }
        if (
          !target ||
          !targetPackage ||
          targetPackage.name === pkg.name ||
          pkg.config.bundledPackages.includes(targetPackage.name) ||
          !ApiReleaseTagMixin.isBaseClassOf(target)
        )
          continue
        if (
          target.releaseTag === ReleaseTag.None ||
          target.releaseTag >= item.releaseTag
        )
          continue
        add(
          'release-tags/incompatible-cross-package',
          options.strict ? 'error' : 'warning',
          pkg,
          item,
          target,
          `${item.canonicalReference.toString()} (${ReleaseTag.getTagName(item.releaseTag)}) references ${target.canonicalReference.toString()} (${ReleaseTag.getTagName(target.releaseTag)}).`,
        )
      }
    }
    try {
      const entryText = await fs.readFile(
        pkg.config.mainEntryPointFilePath,
        'utf8',
      )
      const entry = ts.createSourceFile(
        pkg.config.mainEntryPointFilePath,
        entryText,
        ts.ScriptTarget.Latest,
        true,
      )
      for (const statement of entry.statements) {
        if (
          !ts.isExportDeclaration(statement) ||
          !statement.moduleSpecifier ||
          !ts.isStringLiteral(statement.moduleSpecifier)
        )
          continue
        const targetPackage = packages.find(
          (candidate) =>
            candidate.name ===
            (statement.moduleSpecifier as ts.StringLiteral).text,
        )
        if (!targetPackage) continue
        const names =
          statement.exportClause && ts.isNamedExports(statement.exportClause)
            ? new Set(
                statement.exportClause.elements.map(
                  (element) => (element.propertyName ?? element.name).text,
                ),
              )
            : undefined
        for (const target of walk(targetPackage.model)) {
          if (
            target.parent?.kind !== ApiItemKind.EntryPoint ||
            (names && !names.has(target.displayName)) ||
            !ApiReleaseTagMixin.isBaseClassOf(target) ||
            target.releaseTag === ReleaseTag.None ||
            target.releaseTag === ReleaseTag.Public
          )
            continue
          const item =
            [...walk(pkg.model)].find(
              (candidate) =>
                candidate.displayName === target.displayName &&
                candidate.parent?.kind === ApiItemKind.EntryPoint,
            ) ?? pkg.model
          add(
            'release-tags/incompatible-cross-package',
            options.strict ? 'error' : 'warning',
            pkg,
            item,
            target,
            `${pkg.name} re-exports ${target.canonicalReference.toString()} (${ReleaseTag.getTagName(target.releaseTag)}).`,
          )
        }
      }
      if (pkg.config.bundledPackages.length) {
        const ownRollup = nominalDeclarations(
          await fs.readFile(pkg.config.untrimmedFilePath, 'utf8'),
          pkg.config.untrimmedFilePath,
        )
        for (const bundledName of pkg.config.bundledPackages) {
          const bundled = packages.find(
            (candidate) => candidate.name === bundledName,
          )
          if (!bundled) continue
          const theirs = nominalDeclarations(
            await fs.readFile(bundled.config.untrimmedFilePath, 'utf8'),
            bundled.config.untrimmedFilePath,
          )
          for (const name of theirs) {
            if (!ownRollup.has(name)) continue
            const target = [...walk(bundled.model)].find(
              (item) => item.displayName === name,
            )
            const item = [...walk(pkg.model)].find(
              (candidate) => candidate.displayName === name,
            )
            if (!target || !item) continue
            add(
              'release-tags/split-nominal-identity',
              'error',
              pkg,
              item,
              target,
              `${name} is emitted by both ${pkg.name} and ${bundled.name}; values can fail with '${name} is not assignable to ${name}'. Move the symbol into a small never-bundled package consumed by both.`,
            )
          }
        }
      }
    } catch (error) {
      unexamined(
        pkg.configPath,
        `Could not examine declarations for ${pkg.name}: ${String(error)}`,
      )
    }
  }
  return {
    version: '2.1.0',
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    runs: [
      {
        tool: {
          driver: { name: 'workspace-check', version: metadata.version, rules },
        },
        results,
      },
    ],
  }
}
