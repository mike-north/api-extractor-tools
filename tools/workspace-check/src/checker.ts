/** Coordinates workspace discovery and checks over declaration artifacts. */
import * as fs from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import * as path from 'node:path'
import { ExtractorConfig } from '@microsoft/api-extractor'
import {
  ApiDeclaredItem,
  ApiItemKind,
  ExcerptTokenKind,
  ApiModel,
  ApiReleaseTagMixin,
  ApiParameterListMixin,
  ReleaseTag,
} from '@microsoft/api-extractor-model'
import type { ApiItem, ApiPackage } from '@microsoft/api-extractor-model'
import { minimatch } from 'minimatch'
import * as ts from 'typescript'
import { DeclarationGraph, isNominal } from './declaration-graph'
import { artifactUri, makeLog } from './sarif'
import {
  importsPackage,
  nominalDeclarations,
  nominalNames,
  nominalShape,
  publishedRollup,
} from './nominal-emission'
import { discoverWorkspace } from './workspace'
import { consumerEntries, equivalentDeclarationTrees } from './consumer-entries'
import type { Resolution, ConsumerEntry } from './consumer-entries'
import type * as sarif from 'sarif'

import type { WorkspaceCheckOptions } from './index'

interface WorkspacePackage {
  name: string
  config: ExtractorConfig
  configPath: string
  model: ApiPackage
  bundledNames: Set<string>
}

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
    return artifactUri(
      root,
      path.resolve(pkg.config.projectFolder, item.fileUrlPath),
    )
  }
  return artifactUri(root, pkg.configPath)
}

/** Examines a workspace and returns its findings as SARIF. @public */
export async function runWorkspaceCheck(
  options: WorkspaceCheckOptions,
): Promise<sarif.Log> {
  const root = path.resolve(options.root)
  const results: sarif.Result[] = []
  const seen = new Set<string>()
  const missingModelEdges = new Set<string>()
  const manifestNames = new Map<string, string>()
  const unexaminedPackages: { package: string; reason: string }[] = []
  const add = (
    ruleId: string,
    level: sarif.Result['level'],
    pkg: WorkspacePackage,
    item: ApiItem | string,
    target: ApiItem | string,
    message: string,
    sourceFile?: string,
  ): void => {
    const targetReference =
      typeof target === 'string' ? target : target.canonicalReference.toString()
    const itemReference =
      typeof item === 'string' ? item : item.canonicalReference.toString()
    const fingerprint = `${pkg.name}|${itemReference}|${targetReference}|${ruleId}`
    if (seen.has(fingerprint)) return
    seen.add(fingerprint)
    results.push({
      ruleId,
      level,
      message: { text: message },
      locations: [
        {
          physicalLocation: {
            artifactLocation: {
              uri: sourceFile
                ? artifactUri(root, sourceFile)
                : sourceLocation(
                    root,
                    pkg,
                    typeof item === 'string' ? undefined : item,
                  ),
            },
          },
        },
      ],
      partialFingerprints: { 'workspace-check/v1': fingerprint },
    })
  }
  const unexamined = (
    configPath: string,
    message: string,
    sourceFile?: string,
    affectedPackage?: string,
  ): void => {
    const name =
      manifestNames.get(configPath) ?? path.relative(root, configPath)
    if (configPath !== path.join(root, 'pnpm-workspace.yaml'))
      unexaminedPackages.push({ package: name, reason: message })
    if (affectedPackage && affectedPackage !== name)
      unexaminedPackages.push({ package: affectedPackage, reason: message })
    results.push({
      partialFingerprints: {
        'workspace-check/v1': `${name}|${path.relative(root, configPath)}|${message.split(root).join('<root>')}|workspace/unexamined`,
      },
      ruleId: 'workspace/unexamined',
      level: 'error',
      message: { text: message },
      locations: [
        {
          physicalLocation: {
            artifactLocation: {
              uri: artifactUri(root, sourceFile ?? configPath),
            },
          },
        },
      ],
    })
  }
  const unknownTag = (
    pkg: WorkspacePackage,
    item: ApiItem,
    targetReference: string,
  ): void => {
    const key = `${pkg.name}|${item.canonicalReference.toString()}|${targetReference}|unknown-tag`
    if (seen.has(key)) return
    seen.add(key)
    unexamined(
      pkg.configPath,
      `Could not establish an explicit release tag for ${item.canonicalReference.toString()} referencing ${targetReference}.`,
      item instanceof ApiDeclaredItem && item.fileUrlPath
        ? path.resolve(pkg.config.projectFolder, item.fileUrlPath)
        : undefined,
    )
  }
  const metadata = JSON.parse(
    await fs.readFile(path.join(__dirname, '../package.json'), 'utf8'),
  ) as { version: string }
  if (options.checks && !options.checks.includes('release-tags')) {
    return makeLog(metadata.version, results, 0, unexaminedPackages)
  }
  const discovery = await discoverWorkspace(root)
  for (const issue of discovery.issues) unexamined(issue.file, issue.message)
  const workspacePackages = discovery.members
  const paths = workspacePackages
    .filter((member) => member.hasConfig)
    .map((member) => member.configPath)
  for (const member of workspacePackages)
    manifestNames.set(member.configPath, member.name)
  if (paths.length === 0)
    unexamined(
      path.join(root, 'pnpm-workspace.yaml'),
      'No packages with API Extractor configurations were found.',
    )
  const model = new ApiModel()
  const packages: WorkspacePackage[] = []
  for (const configPath of paths.sort()) {
    try {
      const config = ExtractorConfig.prepare({
        configObject: ExtractorConfig.loadFile(configPath),
        configObjectFullPath: configPath,
        ignoreMissingEntryPoint: true,
        packageJsonFullPath: path.join(
          path.dirname(configPath),
          'package.json',
        ),
      })
      if (!config.docModelGenerationOptions || !config.apiJsonFilePath) {
        unexamined(
          configPath,
          `API doc model generation is disabled for ${manifestNames.get(configPath) ?? configPath}.`,
        )
        continue
      }
      try {
        await fs.access(config.apiJsonFilePath)
      } catch {
        unexamined(
          configPath,
          `Missing ${path.relative(root, config.apiJsonFilePath)}; run the build first (build:api-artifacts).`,
        )
        continue
      }
      const modelMetadata = JSON.parse(
        await fs.readFile(config.apiJsonFilePath, 'utf8'),
      ) as { name?: string }
      const expectedName = manifestNames.get(configPath)
      if (expectedName && modelMetadata.name !== expectedName) {
        unexamined(
          configPath,
          `API model package ${modelMetadata.name ?? '(missing name)'} does not match manifest ${expectedName}.`,
        )
        continue
      }
      if (!/\.d\.[cm]?ts$/i.test(config.mainEntryPointFilePath)) {
        unexamined(
          configPath,
          `Entry for ${expectedName ?? configPath} is not a declaration file.`,
        )
        continue
      }
      const pkg = model.loadPackage(config.apiJsonFilePath)
      const manifest = config.packageJson
      const dependencies = new Set(
        Object.keys({
          ...manifest?.dependencies,
          ...manifest?.devDependencies,
          ...manifest?.peerDependencies,
          ...manifest?.optionalDependencies,
        }),
      )
      const bundledNames = new Set<string>()
      for (const pattern of config.bundledPackages) {
        if (
          !['*', '?', '[', ']', '{', '}', '!', '(', ')'].some((character) =>
            pattern.includes(character),
          )
        )
          bundledNames.add(pattern)
        else
          for (const dependency of dependencies)
            if (minimatch(dependency, pattern)) bundledNames.add(dependency)
      }
      packages.push({
        name: pkg.name,
        config,
        configPath,
        model: pkg,
        bundledNames,
      })
    } catch (error) {
      unexamined(
        configPath,
        `Could not examine ${path.relative(root, configPath)}: ${String(error)}`,
      )
    }
  }
  const entryOutcomes = new Map<string, Resolution<ConsumerEntry>[]>()
  for (const pkg of packages) {
    const outcomes = await consumerEntries(pkg.config.projectFolder)
    entryOutcomes.set(pkg.name, outcomes)
    for (const outcome of outcomes) {
      if (outcome.kind === 'unexamined')
        unexamined(
          pkg.configPath,
          `Could not examine ${pkg.name} ${outcome.item}: ${outcome.reason}`,
        )
    }
  }
  const extraEntries = [...entryOutcomes.values()]
    .flat()
    .flatMap((outcome) =>
      outcome.kind === 'resolved' ? [outcome.value.file] : [],
    )
  const graph = new DeclarationGraph(
    workspacePackages
      .map((member) => {
        const loaded = packages.find((pkg) => pkg.name === member.name)
        return {
          name: member.name,
          directory: member.directory,
          entry: loaded?.config.mainEntryPointFilePath ?? member.entry,
        }
      })
      .filter((member) => /\.d\.[cm]?ts$/i.test(member.entry)),
    extraEntries,
  )
  const exportGraphs = new Map(
    packages.map((pkg) => [
      pkg.name,
      graph.exports(pkg.config.mainEntryPointFilePath),
    ]),
  )
  const namesForSymbol = (
    symbol: ts.Symbol,
    owner: WorkspacePackage,
  ): Set<string> => {
    const names = new Set([symbol.name])
    for (const declaration of symbol.declarations ?? []) {
      const name = ts.getNameOfDeclaration(declaration)
      if (name && (ts.isIdentifier(name) || ts.isStringLiteral(name)))
        names.add(name.text)
    }
    for (const binding of exportGraphs.get(owner.name) ?? []) {
      if (binding.origin === symbol) names.add(binding.name)
    }
    return names
  }
  const declaredTag = (symbol: ts.Symbol): ReleaseTag => {
    for (const declaration of symbol.declarations ?? []) {
      let node: ts.Node = declaration
      while (!ts.isSourceFile(node)) {
        for (const tag of ts.getJSDocTags(node)) {
          if (tag.tagName.text === 'internal') return ReleaseTag.Internal
          if (tag.tagName.text === 'alpha') return ReleaseTag.Alpha
          if (tag.tagName.text === 'beta') return ReleaseTag.Beta
          if (tag.tagName.text === 'public') return ReleaseTag.Public
        }
        node = node.parent
      }
    }
    return ReleaseTag.None
  }
  const targetsForSymbol = (
    symbol: ts.Symbol,
    owner: WorkspacePackage,
  ): ApiItem[] => {
    const names = namesForSymbol(symbol, owner)
    const declarationFiles = new Set<string>()
    for (const declaration of symbol.declarations ?? []) {
      const filename = path.resolve(declaration.getSourceFile().fileName)
      declarationFiles.add(filename)
      try {
        const map = JSON.parse(readFileSync(`${filename}.map`, 'utf8')) as {
          sources?: string[]
          sourceRoot?: string
        }
        for (const source of map.sources ?? [])
          declarationFiles.add(
            path.resolve(path.dirname(filename), map.sourceRoot ?? '', source),
          )
      } catch {
        /* A declaration map is optional; the declaration path remains evidence. */
      }
    }
    const exported = (exportGraphs.get(owner.name) ?? []).some(
      (binding) => binding.origin === symbol,
    )
    const containers = (symbol.declarations ?? []).map((declaration) => {
      const parts: string[] = []
      let parent: ts.Node | undefined = ts.isSourceFile(declaration)
        ? undefined
        : declaration.parent
      while (parent !== undefined && !ts.isSourceFile(parent)) {
        if (
          ts.isModuleDeclaration(parent) ||
          ts.isClassDeclaration(parent) ||
          ts.isInterfaceDeclaration(parent) ||
          ts.isEnumDeclaration(parent)
        ) {
          const name = parent.name
          if (name && (ts.isIdentifier(name) || ts.isStringLiteral(name)))
            parts.unshift(name.text)
        }
        parent = parent.parent
      }
      return parts.join('.')
    })
    return [...walk(owner.model)].filter(
      (item) =>
        names.has(item.displayName) &&
        ApiReleaseTagMixin.isBaseClassOf(item) &&
        (symbol.declarations ?? []).some((declaration) => {
          switch (item.kind) {
            case ApiItemKind.Class:
              return ts.isClassDeclaration(declaration)
            case ApiItemKind.Interface:
              return ts.isInterfaceDeclaration(declaration)
            case ApiItemKind.TypeAlias:
              return ts.isTypeAliasDeclaration(declaration)
            case ApiItemKind.Function:
              return ts.isFunctionDeclaration(declaration)
            case ApiItemKind.Variable:
              return ts.isVariableDeclaration(declaration)
            case ApiItemKind.Enum:
              return ts.isEnumDeclaration(declaration)
            case ApiItemKind.Namespace:
              return ts.isModuleDeclaration(declaration)
            case ApiItemKind.Method:
              return ts.isMethodDeclaration(declaration)
            case ApiItemKind.MethodSignature:
              return ts.isMethodSignature(declaration)
            case ApiItemKind.Property:
              return (
                ts.isPropertyDeclaration(declaration) ||
                ts.isGetAccessorDeclaration(declaration) ||
                ts.isSetAccessorDeclaration(declaration)
              )
            case ApiItemKind.PropertySignature:
              return ts.isPropertySignature(declaration)
            default:
              return true
          }
        }) &&
        (() => {
          let current: ApiItem | undefined = item
          while (
            current &&
            !(current instanceof ApiDeclaredItem && current.fileUrlPath)
          )
            current = current.parent
          return (
            current instanceof ApiDeclaredItem &&
            current.fileUrlPath !== undefined &&
            declarationFiles.has(
              path.resolve(owner.config.projectFolder, current.fileUrlPath),
            )
          )
        })() &&
        (!exported || item.parent?.kind === ApiItemKind.EntryPoint) &&
        (exported ||
          (() => {
            const parts: string[] = []
            let parent = item.parent
            while (parent && parent.kind !== ApiItemKind.EntryPoint) {
              parts.unshift(parent.displayName)
              parent = parent.parent
            }
            return containers.includes(parts.join('.'))
          })()),
    )
  }
  for (const pkg of packages) {
    const entries = (entryOutcomes.get(pkg.name) ?? []).flatMap((outcome) =>
      outcome.kind === 'resolved' ? [outcome.value] : [],
    )
    for (const entry of entries.filter(
      (entry) => entry.condition === 'require',
    )) {
      const other = entries.find(
        (candidate) =>
          candidate.subpath === entry.subpath &&
          candidate.condition === 'import',
      )
      if (!other) continue
      const comparison = await equivalentDeclarationTrees(
        other.file,
        entry.file,
      )
      if (comparison.kind === 'unexamined' || !comparison.value) {
        const names =
          graph
            .exports(entry.file)
            .map((binding) => binding.name)
            .join(', ') || '(unresolved exports)'
        const reason =
          comparison.kind === 'unexamined'
            ? comparison.reason
            : 'Declaration branches differ'
        unexamined(
          pkg.configPath,
          `Could not establish ${pkg.name} ${entry.subpath} require declarations (${names}): ${reason}`,
          entry.file,
        )
      }
    }
    const primary = exportGraphs.get(pkg.name) ?? []
    for (const entry of entries) {
      if (
        path.resolve(entry.file) ===
        path.resolve(pkg.config.mainEntryPointFilePath)
      )
        continue
      const source = await fs.readFile(entry.file, 'utf8')
      const consumerExports = graph.exports(entry.file)
      for (const binding of consumerExports) {
        const previous = primary.find(
          (candidate) => candidate.name === binding.name,
        )
        const external = graph
          .exposedReferences(binding, pkg.name, pkg.bundledNames)
          .filter(({ symbol }) =>
            symbol.declarations?.some((declaration) => {
              const name = graph.owner(declaration)
              return (
                name !== undefined &&
                name !== pkg.name &&
                !pkg.bundledNames.has(name)
              )
            }),
          )
        if (external.some(({ symbol }) => !previous?.reachable.has(symbol))) {
          unexamined(
            pkg.configPath,
            `Could not establish ${pkg.name}!${binding.name} from consumer declaration ${path.relative(root, entry.file)}.`,
            entry.file,
          )
        }
      }
      if (pkg.bundledNames.size > 0) {
        const names = nominalNames(entry.file, source)
        for (const name of names) {
          if (
            !primary.some(
              (binding) =>
                binding.name === name ||
                [...binding.reachable].some(
                  (symbol) =>
                    symbol.name === name &&
                    symbol.declarations?.some(
                      (declaration) => graph.owner(declaration) !== pkg.name,
                    ),
                ),
            )
          ) {
            unexamined(
              pkg.configPath,
              `Could not establish origin of ${pkg.name}!${name} in consumer declaration ${path.relative(root, entry.file)}.`,
              entry.file,
            )
          }
        }
      }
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
          const referenceText = token.canonicalReference.toString()
          const member = workspacePackages.find(
            (candidate) =>
              candidate.name !== pkg.name &&
              referenceText.startsWith(`${candidate.name}!`),
          )
          if (
            member &&
            !packages.some((candidate) => candidate.name === member.name)
          ) {
            missingModelEdges.add(
              `${pkg.name}|${item.displayName}|${member.name}`,
            )
            const key = `${pkg.name}|${item.canonicalReference.toString()}|${member.name}|unexamined`
            if (!seen.has(key)) {
              seen.add(key)
              unexamined(
                pkg.configPath,
                `${item.canonicalReference.toString()} references ${member.name}, which could not be examined.`,
                item.fileUrlPath
                  ? path.resolve(pkg.config.projectFolder, item.fileUrlPath)
                  : undefined,
                member.name,
              )
            }
          }
          const reference = token.canonicalReference.toString()
          const sourceBinding = (exportGraphs.get(pkg.name) ?? []).find(
            (binding) => binding.name === item.displayName,
          )
          const match = [...(sourceBinding?.reachable ?? [])].some((symbol) => {
            const ownerName = symbol.declarations
              ?.map((declaration) => graph.owner(declaration))
              .find((name) => name !== undefined)
            const owner = packages.find(
              (candidate) => candidate.name === ownerName,
            )
            const component = reference.split('!')[1]?.split(':')[0]
            return (
              owner !== undefined &&
              reference.startsWith(`${owner.name}!`) &&
              component !== undefined &&
              namesForSymbol(symbol, owner).has(component) &&
              (targetsForSymbol(symbol, owner).length > 0 ||
                declaredTag(symbol) !== ReleaseTag.None)
            )
          })
          if (match) continue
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
          pkg.bundledNames.has(targetPackage.name) ||
          !ApiReleaseTagMixin.isBaseClassOf(target)
        )
          continue
        const sourceBinding = (exportGraphs.get(pkg.name) ?? []).find(
          (binding) => binding.name === item.displayName,
        )
        const owner = packages.find(
          (candidate) => candidate.name === targetPackage.name,
        )
        const sourceSymbol =
          owner &&
          [...(sourceBinding?.reachable ?? [])].find((symbol) =>
            targetsForSymbol(symbol, owner).includes(target),
          )
        if (
          target.releaseTag === ReleaseTag.Public &&
          sourceSymbol &&
          declaredTag(sourceSymbol) === ReleaseTag.None
        ) {
          unknownTag(pkg, item, target.canonicalReference.toString())
          continue
        }
        if (target.releaseTag === ReleaseTag.None) {
          unexamined(
            pkg.configPath,
            `Could not establish release tag for ${item.canonicalReference.toString()} referencing ${target.canonicalReference.toString()}.`,
            item.fileUrlPath
              ? path.resolve(pkg.config.projectFolder, item.fileUrlPath)
              : undefined,
          )
          continue
        }
        if (target.releaseTag >= item.releaseTag) continue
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
      try {
        await fs.readFile(pkg.config.mainEntryPointFilePath, 'utf8')
      } catch (error) {
        const items = [...walk(pkg.model)]
          .filter((item) => item instanceof ApiDeclaredItem)
          .map((item) => item.canonicalReference.toString())
          .join(', ')
        unexamined(
          pkg.configPath,
          `Could not read entry declaration for ${pkg.name} (${items}): ${String(error)}; run the build first (build:api-artifacts).`,
        )
      }
      const diagnostics = graph.diagnostics(pkg.name)
      for (const diagnostic of diagnostics) {
        unexamined(
          pkg.configPath,
          `Malformed declaration for ${pkg.name}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')}`,
          diagnostic.file?.fileName ?? pkg.config.mainEntryPointFilePath,
        )
      }
      for (const diagnostic of graph.semanticDiagnostics(pkg.name)) {
        if (![2305, 2307, 2694, 2724].includes(diagnostic.code)) continue
        const message = ts.flattenDiagnosticMessageText(
          diagnostic.messageText,
          ' ',
        )
        if (
          !/['"]\.\.?\//.test(message) &&
          !workspacePackages.some(
            (member) =>
              member.name !== pkg.name &&
              (message.includes(member.name) ||
                message.includes(member.directory)),
          )
        )
          continue
        unexamined(
          pkg.configPath,
          `Could not resolve a workspace declaration for ${pkg.name}: ${message}`,
          diagnostic.file?.fileName ?? pkg.config.mainEntryPointFilePath,
        )
      }
      const exports = exportGraphs.get(pkg.name) ?? []
      for (const binding of exports) {
        if (!binding.origin.declarations?.length) {
          unexamined(
            pkg.configPath,
            `Could not resolve exported declaration ${pkg.name}!${binding.name}.`,
            binding.declaration?.getSourceFile().fileName,
          )
          continue
        }
        const declaration = binding.origin.declarations.find(
          (candidate) => graph.owner(candidate) !== undefined,
        )
        const originName = declaration && graph.owner(declaration)
        const original = packages.find(
          (candidate) => candidate.name === originName,
        )
        const item =
          [...walk(pkg.model)].find(
            (candidate) => candidate.displayName === binding.name,
          ) ?? `${pkg.name}!${binding.name}:export`
        if (originName && originName !== pkg.name && !original) {
          unexamined(
            pkg.configPath,
            `${pkg.name}!${binding.name} re-exports ${originName}, which could not be examined.`,
            binding.declaration?.getSourceFile().fileName,
            originName,
          )
        }
        if (original && original !== pkg) {
          const targets = targetsForSymbol(binding.origin, original)
          if (
            targets.length &&
            targets.every(
              (target) =>
                ApiReleaseTagMixin.isBaseClassOf(target) &&
                target.releaseTag === ReleaseTag.Public,
            ) &&
            declaredTag(binding.origin) === ReleaseTag.None
          ) {
            unexamined(
              pkg.configPath,
              `Could not establish an explicit release tag for ${pkg.name}!${binding.name} re-exporting ${original.name}!${binding.origin.name}.`,
              binding.declaration?.getSourceFile().fileName,
            )
            continue
          }
          if (!targets.length) {
            const tag = declaredTag(binding.origin)
            const targetReference = `${original.name}!${binding.origin.name}:declaration`
            if (tag === ReleaseTag.None)
              unexamined(
                pkg.configPath,
                `Could not establish release tag for ${pkg.name}!${binding.name} re-exporting ${targetReference}.`,
                binding.declaration?.getSourceFile().fileName,
              )
            else if (tag !== ReleaseTag.Public)
              add(
                'release-tags/incompatible-cross-package',
                options.strict ? 'error' : 'warning',
                pkg,
                item,
                targetReference,
                `${pkg.name} re-exports ${targetReference} (${ReleaseTag.getTagName(tag)}).`,
                binding.declaration?.getSourceFile().fileName,
              )
          }
          for (const target of targets) {
            if (
              !ApiReleaseTagMixin.isBaseClassOf(target) ||
              target.releaseTag === ReleaseTag.None ||
              target.releaseTag === ReleaseTag.Public
            )
              continue
            const matchingItem =
              [...walk(pkg.model)].find(
                (candidate) =>
                  candidate.displayName === binding.name &&
                  (!ApiParameterListMixin.isBaseClassOf(target) ||
                    (ApiParameterListMixin.isBaseClassOf(candidate) &&
                      candidate.overloadIndex === target.overloadIndex)),
              ) ?? item
            add(
              'release-tags/incompatible-cross-package',
              options.strict ? 'error' : 'warning',
              pkg,
              matchingItem,
              target,
              `${pkg.name} re-exports ${target.canonicalReference.toString()} (${ReleaseTag.getTagName(target.releaseTag)}).`,
              binding.declaration?.getSourceFile().fileName,
            )
          }
        }
      }
      for (const binding of exports) {
        for (const reference of graph.exposedReferences(
          binding,
          pkg.name,
          pkg.bundledNames,
        )) {
          const { symbol, source } = reference
          if (
            symbol === binding.origin &&
            source.declarations?.some(
              (declaration) => graph.owner(declaration) !== pkg.name,
            )
          )
            continue
          if (symbol.declarations?.some(ts.isSourceFile)) continue
          const ownerName = symbol.declarations
            ?.map((declaration) => graph.owner(declaration))
            .find((name) => name !== undefined)
          const owner = packages.find(
            (candidate) => candidate.name === ownerName,
          )
          if (
            !owner &&
            ownerName &&
            workspacePackages.some((member) => member.name === ownerName)
          ) {
            if (
              missingModelEdges.has(`${pkg.name}|${binding.name}|${ownerName}`)
            )
              continue
            unexamined(
              pkg.configPath,
              `${pkg.name}!${binding.name} reaches ${ownerName}!${symbol.name}, whose artifacts could not be examined.`,
              binding.declaration?.getSourceFile().fileName,
              ownerName,
            )
            continue
          }
          if (!owner || owner === pkg || pkg.bundledNames.has(owner.name))
            continue
          let sourceItems = targetsForSymbol(source, pkg).filter(
            ApiReleaseTagMixin.isBaseClassOf,
          )
          // Parameters and members omitted from an API model inherit their
          // containing declaration's tag. Follow their actual syntax parents.
          if (!sourceItems.length) {
            for (const declaration of source.declarations ?? []) {
              if (
                !ts.isParameter(declaration) &&
                !ts.isMethodDeclaration(declaration) &&
                !ts.isMethodSignature(declaration) &&
                !ts.isPropertyDeclaration(declaration) &&
                !ts.isPropertySignature(declaration)
              )
                continue
              let parent: ts.Node = declaration.parent
              while (!ts.isSourceFile(parent)) {
                const name = ts.getNameOfDeclaration(parent as ts.Declaration)
                const parentSymbol =
                  name && graph.checker.getSymbolAtLocation(name)
                if (parentSymbol) {
                  const candidates = targetsForSymbol(parentSymbol, pkg).filter(
                    ApiReleaseTagMixin.isBaseClassOf,
                  )
                  const tag = declaredTag(source)
                  sourceItems = candidates.filter(
                    (candidate) =>
                      tag === ReleaseTag.None || candidate.releaseTag === tag,
                  )
                  if (sourceItems.length) break
                }
                parent = parent.parent
              }
              if (sourceItems.length) break
            }
          }
          if (!sourceItems.length) {
            unexamined(
              pkg.configPath,
              `Could not identify source declaration ${pkg.name}!${binding.name}.${source.name} referencing ${owner.name}!${symbol.name}.`,
              binding.declaration?.getSourceFile().fileName,
            )
            continue
          }
          const targets = targetsForSymbol(symbol, owner)
          const tag = declaredTag(symbol)
          for (const sourceItem of sourceItems) {
            if (sourceItem.releaseTag === ReleaseTag.None) {
              unknownTag(
                pkg,
                sourceItem,
                `${owner.name}!${symbol.name}:declaration`,
              )
              continue
            }
            if (targets.length === 0 && tag === ReleaseTag.None) {
              unknownTag(
                pkg,
                sourceItem,
                `${owner.name}!${symbol.name}:declaration`,
              )
              continue
            }
            if (targets.length === 0 && tag < sourceItem.releaseTag) {
              const targetReference = `${owner.name}!${symbol.name}:declaration`
              add(
                'release-tags/incompatible-cross-package',
                options.strict ? 'error' : 'warning',
                pkg,
                sourceItem,
                targetReference,
                `${sourceItem.canonicalReference.toString()} (${ReleaseTag.getTagName(sourceItem.releaseTag)}) references ${targetReference} (${ReleaseTag.getTagName(tag)}).`,
              )
            }
            for (const target of targets) {
              if (
                ApiReleaseTagMixin.isBaseClassOf(target) &&
                (target.releaseTag === ReleaseTag.None ||
                  (target.releaseTag === ReleaseTag.Public &&
                    tag === ReleaseTag.None))
              ) {
                unknownTag(
                  pkg,
                  sourceItem,
                  target.canonicalReference.toString(),
                )
                continue
              }
              if (
                !ApiReleaseTagMixin.isBaseClassOf(target) ||
                target.releaseTag >= sourceItem.releaseTag
              )
                continue
              add(
                'release-tags/incompatible-cross-package',
                options.strict ? 'error' : 'warning',
                pkg,
                sourceItem,
                target,
                `${sourceItem.canonicalReference.toString()} (${ReleaseTag.getTagName(sourceItem.releaseTag)}) references ${target.canonicalReference.toString()} (${ReleaseTag.getTagName(target.releaseTag)}).`,
              )
            }
          }
        }
      }
      const ownRollup = publishedRollup(pkg.config)
      for (const bundledName of pkg.bundledNames) {
        const bundled = packages.find(
          (candidate) => candidate.name === bundledName,
        )
        if (!bundled) continue
        const bundledRollup = publishedRollup(bundled.config)
        let ownNames: ReadonlySet<string>
        let ownRollupText: string
        let bundledNames: ReadonlySet<string>
        let ownDeclarations: ReturnType<typeof nominalDeclarations>
        let bundledDeclarations: ReturnType<typeof nominalDeclarations>
        try {
          if (!ownRollup || !bundledRollup)
            throw new Error(
              `Missing declaration rollup for ${!ownRollup ? pkg.name : bundled.name}`,
            )
          ownRollupText = await fs.readFile(ownRollup, 'utf8')
          ownNames = nominalNames(ownRollup, ownRollupText)
          const bundledText = await fs.readFile(bundledRollup, 'utf8')
          bundledNames = nominalNames(bundledRollup, bundledText)
          ownDeclarations = nominalDeclarations(ownRollup, ownRollupText)
          bundledDeclarations = nominalDeclarations(bundledRollup, bundledText)
        } catch (error) {
          unexamined(
            pkg.configPath,
            `Could not examine bundled declarations for ${pkg.name} and ${bundled.name}: ${String(error)}`,
          )
          continue
        }
        for (const binding of exports) {
          const item =
            [...walk(pkg.model)].find(
              (candidate) => candidate.displayName === binding.name,
            ) ?? pkg.model
          for (const { symbol } of graph.exposedReferences(
            binding,
            pkg.name,
            pkg.bundledNames,
          )) {
            const declaration = symbol.declarations?.find(
              (candidate) =>
                graph.owner(candidate) === bundled.name && isNominal(candidate),
            )
            if (!declaration) continue
            const namespace: string[] = []
            let parent: ts.Node = declaration.parent
            while (!ts.isSourceFile(parent)) {
              if (
                (ts.isModuleDeclaration(parent) ||
                  ts.isClassDeclaration(parent)) &&
                parent.name &&
                ts.isIdentifier(parent.name)
              )
                namespace.unshift(parent.name.text)
              parent = parent.parent
            }
            const qualified = [...namespace, symbol.name].join('.')
            const target =
              targetsForSymbol(symbol, bundled)[0] ??
              `${bundled.name}!${qualified}:${ts.SyntaxKind[declaration.kind]}@${path.relative(bundled.config.projectFolder, declaration.getSourceFile().fileName)}`
            const name = symbol.name
            if (importsPackage(ownRollup, ownRollupText, bundled.name)) {
              unexamined(
                pkg.configPath,
                `Could not establish whether ${pkg.name}!${binding.name} emits ${bundled.name}!${name}; the rollup still imports that package.`,
                binding.declaration?.getSourceFile().fileName,
              )
              continue
            }
            const originalNames = namesForSymbol(symbol, bundled)
            const presentInOriginal = [...originalNames].some((candidate) =>
              bundledNames.has(candidate),
            )
            const presentInConsumer = [...originalNames, binding.name].some(
              (candidate) => ownNames.has(candidate),
            )
            const shape = nominalShape(declaration)
            let originalMatches = bundledDeclarations.filter(
              (candidate) =>
                originalNames.has(candidate.name) && candidate.shape === shape,
            )
            let consumerMatches = ownDeclarations.filter(
              (candidate) =>
                (originalNames.has(candidate.name) ||
                  candidate.name === binding.name) &&
                candidate.shape === shape,
            )
            if (originalMatches.length > 1)
              originalMatches = originalMatches.filter(
                (candidate) => candidate.qualified === qualified,
              )
            if (consumerMatches.length > 1)
              consumerMatches = consumerMatches.filter(
                (candidate) => candidate.qualified === qualified,
              )
            if (
              !presentInOriginal ||
              !presentInConsumer ||
              originalMatches.length !== 1 ||
              consumerMatches.length !== 1
            ) {
              unexamined(
                pkg.configPath,
                `Could not establish emitted nominal declaration ${pkg.name}!${binding.name} from ${bundled.name}!${name} in both rollups.`,
                binding.declaration?.getSourceFile().fileName,
              )
              continue
            }
            add(
              'release-tags/split-nominal-identity',
              'error',
              pkg,
              item,
              target,
              `${name} is emitted by both ${pkg.name} and ${bundled.name}; values can fail with '${name} is not assignable to ${name}'. Move the symbol into a small never-bundled package consumed by both.`,
              binding.declaration?.getSourceFile().fileName,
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
  const examined = packages.filter(
    (pkg) => !unexaminedPackages.some((issue) => issue.package === pkg.name),
  ).length
  return makeLog(metadata.version, results, examined, unexaminedPackages)
}
