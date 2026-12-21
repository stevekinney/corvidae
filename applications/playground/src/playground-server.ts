/**
 * Cinder component playground dev server.
 *
 * Velveteen serves the document routes, APIs and assets. This host owns the
 * watcher, prepared metadata, preview fixture compilation and Bun HTTP lifecycle.
 */

import { existsSync, type FSWatcher } from 'node:fs';
import { basename, dirname, join, relative, sep } from 'node:path';

import {
  exampleCodeFromSource,
  readExecutableExamples,
} from '@lostgradient/component-tooling/scripts/lib/component-example-code.ts';
import {
  extractExampleMetadataFromSource,
  readExampleMetadata,
  requireExampleMetadata,
} from '@lostgradient/component-tooling/scripts/lib/example-metadata.ts';
import { analyzeSharedComponent } from '@lostgradient/component-tooling/scripts/lib/shared-component-analysis.ts';
import { stripExampleHarness } from '@lostgradient/component-tooling/scripts/lib/strip-example-harness.ts';
import {
  fixtureRenderMode,
  resolveFixtureFilePath,
  resolveFixtureHostPath,
} from '@lostgradient/testing';
import {
  isJsonValue,
  validateComponentDocumentationPayload,
} from './component-documentation-reference.ts';
import type { ComponentDocumentationPayload, JsonValue } from './component-documentation-types.ts';
import {
  ComponentDocumentationError,
  buildComponentDocumentation,
  loadPackageManifestForDocumentation,
} from './component-documentation.ts';
import { componentMatrix } from './component-matrix-axes.ts';
import {
  CINDER_COMPONENT_SOURCE,
  documentationComponentStylesheetUrl,
  documentationExampleStylesheetUrls,
  examplePath,
  setComponentManifestOverride,
} from './component-sources.ts';
import {
  COMPOSE_ONLY_COMPONENTS,
  discoverComponentDefinition,
  discoverComponentDefinitions,
  discoverComponents,
  discoverExampleOwner,
  discoverExamples,
  discoverSidebarComponents,
  invalidateDiscoveryCache,
  scanComponentDefinitions,
  type DiscoveredComponent,
} from './discover.ts';
import {
  resetPlaygroundStylesheetBuilds,
  stagePlaygroundStylesheets,
} from './documentation-styles.ts';
import { readEnvironmentConfiguration } from './environment-configuration.ts';
import {
  hasPendingRebuild,
  invalidateCachesForChange,
  isDecisionsSource,
  isGuidanceSource,
  isTokenSource,
  seedTypeSourceSnapshots,
  setViewRefresher,
  startWatcher,
  waitForPendingRebuild,
} from './file-watcher.ts';
import { buildFixtureBundle, findFixtureArtifact } from './fixture-bundle.ts';
import { findFixture, loadFixtureFile } from './fixture-loader.ts';
import { notFound } from './http-responses.ts';
import {
  componentManifestCache,
  liveGeneratedFiles,
  manifestCache,
  manifestPromise,
  setManifestCache,
  setManifestPromise,
} from './manifest-cache.ts';
import {
  documentHead,
  type ComponentDocumentData,
  type DocumentServices,
} from './native-document-data.ts';
import { createNativeDocuments } from './native-documents.ts';
import { PLAYGROUND_ROOT, REPOSITORY_ROOT } from './playground-paths.ts';
import { createHttpServerOnAvailablePort, resolvePreferredPort } from './port-scanner.ts';
import {
  affectedVariableOwners,
  classifyComponentChanges,
  componentDependencyIndex,
  jsonTypeSurface,
  readPreparedComponentFacts,
  tokenTypeInputs,
} from './prepared-component-facts.ts';
import { getRebuildGeneration } from './rebuild-generation.ts';
import { FAVICON_HREF, PRE_PAINT_THEME_SCRIPT, escapeHtml } from './render-shell.ts';
import { humanizeComponentName } from './shell-app/humanize.ts';
import {
  isSnapshotMode,
  snapshotModeHtmlAttribute,
  snapshotModeStyleTag,
} from './snapshot-mode.ts';
import { newestSourceMtimeMs } from './source-fingerprint.ts';
import {
  advertiseLiveReload,
  handleEventsRoute,
  isLiveReloadAdvertised,
  sseClients,
} from './sse-broadcast.ts';
import {
  handleComponentsStyleRoute,
  handlePackageComponentStyleRoute,
  handlePlaygroundStylesRoute,
  handleStylesEntryRoute,
  handleStylesRoute,
} from './static-assets.ts';
import {
  isThemeBuilderEntryName,
  themeBuilderArtifact,
  themeBuilderEntryCode,
} from './theme-builder-bundle.ts';
import type { ComponentManifest } from './types.ts';

export const PORT = resolvePreferredPort();
let startupReady = true;
const liveSchemas = new Map<string, JsonValue>();
const liveVariables = new Map<string, JsonValue>();
const liveExamples = new Map<string, JsonValue>();
const liveExampleSources = new Map<string, string>();
const liveManifests = new Map<string, ComponentManifest>();
let livePackageManifest:
  Awaited<ReturnType<typeof loadPackageManifestForDocumentation>> | undefined;
let liveShippedThemeValues: Record<string, Record<string, string>> | undefined;
const liveExampleMetadata = new Map<
  string,
  Awaited<ReturnType<typeof loadExampleMetadataUncached>>
>();
let dependencyIndex: Map<string, Set<string>> | null = null;
let tokenTypeSurfaces = new Map<string, string>();
let refreshQueue: Promise<void> = Promise.resolve();
let viewEpoch = 0;

function tokenVariablesByOwner(registry: unknown): Map<string, string> {
  const owners = new Map<string, Set<string>>();
  if (
    typeof registry !== 'object' ||
    registry === null ||
    !('entries' in registry) ||
    !Array.isArray(registry.entries)
  )
    throw new Error('Invalid token registry');
  for (const entry of registry.entries) {
    if (
      typeof entry !== 'object' ||
      entry === null ||
      !('component' in entry) ||
      !('cssProperty' in entry) ||
      !('public' in entry)
    )
      continue;
    if (
      typeof entry.component !== 'string' ||
      typeof entry.cssProperty !== 'string' ||
      entry.public !== true
    )
      continue;
    const values = owners.get(entry.component) ?? new Set<string>();
    values.add(entry.cssProperty);
    owners.set(entry.component, values);
  }
  return new Map(
    [...owners].map(([name, values]) => [name, JSON.stringify([...values].toSorted())]),
  );
}

function refreshChangedViews(
  change: { paths: ReadonlySet<string>; unknown: boolean },
  generation: number,
  requiresDocumentBuild: boolean,
) {
  const epoch = viewEpoch;
  const refresh = refreshQueue.then(() =>
    performRefreshChangedViews(change, generation, epoch, requiresDocumentBuild),
  );
  refreshQueue = refresh.then(
    () => undefined,
    () => undefined,
  );
  return refresh;
}

async function changedTokenSurfaces(
  paths: ReadonlySet<string>,
  index: ReadonlyMap<string, ReadonlySet<string>>,
) {
  const next = new Map(tokenTypeSurfaces);
  for (const path of paths) {
    if (!index.has(path)) continue;
    const file = Bun.file(path);
    if (await file.exists()) next.set(path, jsonTypeSurface(await file.json()));
    else next.delete(path);
  }
  return { next, changed: tokenTypeInputs(paths, index, tokenTypeSurfaces, next) };
}

function hasStructuralChange(
  paths: ReadonlySet<string>,
  index: ReadonlyMap<string, ReadonlySet<string>>,
  roots: readonly string[],
): boolean {
  return [...paths].some(
    (path) =>
      path.endsWith('.meta.json') ||
      path.endsWith('/package.json') ||
      (path.endsWith('.svelte') &&
        (!index.has(path) || !existsSync(path)) &&
        roots.some((root) => {
          const parts = relative(root, path).split(sep);
          return parts.length === 2 && parts[0] !== '..' && basename(path) === `${parts[0]}.svelte`;
        })),
  );
}

async function validateChangedSources(paths: ReadonlySet<string>): Promise<void> {
  if ([...paths].some(isGuidanceSource)) {
    const { buildGuidance } =
      await import('@lostgradient/component-tooling/scripts/generate-guidance.ts');
    buildGuidance(CINDER_COMPONENT_SOURCE.packageRoot);
  }
  if ([...paths].some(isDecisionsSource)) {
    const { readDecisionsLedger } =
      await import('@lostgradient/component-tooling/scripts/lib/decisions-ledger.ts');
    readDecisionsLedger(REPOSITORY_ROOT);
  }
  const syntaxChecker = new Bun.Transpiler({ loader: 'ts' });
  for (const path of paths) {
    if (!path.endsWith('.ts')) continue;
    const file = Bun.file(path);
    if (await file.exists()) syntaxChecker.transformSync(await file.text());
  }
}

async function prepareTokenCandidate(tokenChanged: boolean, generation: number) {
  let generated = new Map(liveGeneratedFiles);
  let shippedThemeValues = liveShippedThemeValues;
  const registryPath = join(
    REPOSITORY_ROOT,
    'components/tokens/src/tokens/registry.generated.json',
  );
  const liveRegistry = generated.get(registryPath);
  let registryOverride: unknown = liveRegistry === undefined ? undefined : JSON.parse(liveRegistry);
  const changedTokenOwners = new Set<string>();
  if (tokenChanged) {
    const { buildAllGeneratedOutputs } = (await import(
      Bun.resolveSync(
        '@lostgradient/tokens/tooling/generate-artifacts',
        CINDER_COMPONENT_SOURCE.packageRoot,
      )
    )) as { buildAllGeneratedOutputs: () => Promise<Map<string, string>> };
    generated = await buildAllGeneratedOutputs();
    const { evaluateShippedTokenValues } = (await import(
      Bun.resolveSync(
        '@lostgradient/tokens/tooling/load-corpus',
        CINDER_COMPONENT_SOURCE.packageRoot,
      )
    )) as {
      evaluateShippedTokenValues: (
        revision?: number | string,
      ) => Promise<Record<string, Record<string, string>>>;
    };
    shippedThemeValues = await evaluateShippedTokenValues(generation);
    const nextRegistry = generated.get(registryPath);
    if (nextRegistry === undefined) throw new Error('Token generator did not produce its registry');
    registryOverride = JSON.parse(nextRegistry);
    const oldText = liveGeneratedFiles.get(registryPath) ?? (await Bun.file(registryPath).text());
    const previous = tokenVariablesByOwner(JSON.parse(oldText));
    const next = tokenVariablesByOwner(registryOverride);
    for (const owner of new Set([...previous.keys(), ...next.keys()])) {
      if (previous.get(owner) !== next.get(owner)) changedTokenOwners.add(owner);
    }
  }
  return { generated, shippedThemeValues, registryOverride, changedTokenOwners };
}

async function performRefreshChangedViews(
  change: { paths: ReadonlySet<string>; unknown: boolean },
  generation: number,
  epoch: number,
  requiresDocumentBuild: boolean,
) {
  let definitions = await discoverComponentDefinitions();
  dependencyIndex ??= await componentDependencyIndex(definitions, REPOSITORY_ROOT);
  const sources = [...new Set(definitions.map((definition) => definition.source))];
  const roots = [...new Set(sources.flatMap((source) => source.exampleRoots()))];
  const tokenChanged = [...change.paths].some(isTokenSource);
  const tokenPaths = new Set([...change.paths].filter(isTokenSource));
  const { next: nextTokenSurfaces, changed: changedTokenTypes } = await changedTokenSurfaces(
    tokenPaths,
    dependencyIndex,
  );
  const analysisPaths = new Set(
    [...change.paths].filter(
      (path) =>
        !isGuidanceSource(path) &&
        !isDecisionsSource(path) &&
        (!isTokenSource(path) || changedTokenTypes.has(path)),
    ),
  );
  const affected = classifyComponentChanges(analysisPaths, change.unknown, dependencyIndex, roots);
  await validateChangedSources(change.paths);
  const { generated, shippedThemeValues, registryOverride, changedTokenOwners } =
    await prepareTokenCandidate(tokenChanged, generation);
  let packageManifest = livePackageManifest;
  const componentRoots = [...new Set(sources.flatMap((source) => source.componentRoots()))];
  const structural = hasStructuralChange(change.paths, dependencyIndex, componentRoots);
  if (structural) definitions = await scanComponentDefinitions();
  if (structural) {
    const { buildManifest } =
      await import('@lostgradient/component-tooling/scripts/generate-manifest.ts');
    packageManifest = await loadPackageManifestForDocumentation(
      CINDER_COMPONENT_SOURCE,
      await buildManifest(CINDER_COMPONENT_SOURCE.packageRoot),
    );
  }
  if (affected.unknown)
    process.stdout.write('[playground] Unknown change; refreshing all component facts.\n');
  const names = affected.unknown
    ? definitions.map((definition) => definition.name)
    : [
        ...new Set([
          ...affected.owners,
          ...definitions
            .filter(
              (definition) =>
                !manifestCache?.some((manifest) => manifest.kebabName === definition.name),
            )
            .map((definition) => definition.name),
        ]),
      ];
  const schemas = new Map(liveSchemas);
  let matrixChanged = false;
  const variables = new Map(liveVariables);
  const variableOwners = affectedVariableOwners(definitions, change.paths);
  for (const owner of changedTokenOwners) variableOwners.add(owner);
  const examples = new Map(liveExamples);
  const exampleSources = new Map(liveExampleSources);
  const exampleMetadata = new Map(liveExampleMetadata);
  if ([...affected.other].some((path) => path.endsWith('.css'))) exampleMetadata.clear();
  const updated = new Map<string, ComponentManifest>();
  const nextIndex = new Map([...dependencyIndex].map(([path, owners]) => [path, new Set(owners)]));
  if (structural) {
    const active = new Set(definitions.map((definition) => definition.name));
    for (const [path, owners] of nextIndex) {
      for (const owner of owners) if (!active.has(owner)) owners.delete(owner);
      if (owners.size === 0) nextIndex.delete(path);
    }
    for (const name of schemas.keys()) if (!active.has(name)) schemas.delete(name);
    for (const name of variables.keys()) if (!active.has(name)) variables.delete(name);
    for (const name of examples.keys()) if (!active.has(name)) examples.delete(name);
    for (const name of exampleMetadata.keys()) if (!active.has(name)) exampleMetadata.delete(name);
    for (const key of exampleSources.keys())
      if (!active.has(key.split('/')[0]!)) exampleSources.delete(key);
  }
  for (const name of names) {
    const definition = definitions.find((entry) => entry.name === name);
    if (!definition) continue;
    const analysis = await analyzeSharedComponent({
      filePath: definition.filePath,
      repositoryRoot: REPOSITORY_ROOT,
      importPath: definition.importPath,
    });
    if (!isJsonValue(analysis.schema)) throw new Error(`Invalid schema for ${name}`);
    const schemaFile = Bun.file(join(dirname(definition.source.manifestPath), name, 'schema.json'));
    const previousSchema =
      liveSchemas.get(name) ?? ((await schemaFile.exists()) ? await schemaFile.json() : null);
    if (
      JSON.stringify(componentMatrix(name, previousSchema)) !==
      JSON.stringify(componentMatrix(name, analysis.schema))
    )
      matrixChanged = true;
    schemas.set(name, analysis.schema);
    if (!manifestCache?.some((manifest) => manifest.kebabName === name)) {
      variableOwners.add(name);
    }
    updated.set(name, analysis.playground);
    for (const owners of nextIndex.values()) owners.delete(name);
    for (const path of analysis.facts.dependencies) {
      const source = join(REPOSITORY_ROOT, path);
      const owners = nextIndex.get(source) ?? new Set<string>();
      owners.add(name);
      nextIndex.set(source, owners);
    }
  }
  if (variableOwners.size > 0) {
    const { generateVariablesForComponent } =
      await import('@lostgradient/component-tooling/scripts/generate-component-variables.ts');
    for (const name of variableOwners) {
      const definition = definitions.find((entry) => entry.name === name);
      if (!definition) continue;
      const result = await generateVariablesForComponent({
        componentDirectory: dirname(definition.filePath),
        componentName: name,
        ...(registryOverride === undefined ? {} : { registry: registryOverride }),
      });
      if (!isJsonValue(result.variables)) throw new Error(`Invalid variables for ${name}`);
      variables.set(name, result.variables);
    }
  }
  for (const [name, scenarios] of affected.examples) {
    const definition = definitions.find((entry) => entry.name === name);
    if (!definition) {
      throw new Error(`Unknown example owner ${name}`);
    }
    for (const scenario of scenarios) {
      const file = Bun.file(examplePath(definition.source, name, scenario));
      const key = `${name}/${scenario}`;
      if (await file.exists()) exampleSources.set(key, await file.text());
      else exampleSources.delete(key);
    }
    const previousMetadata = exampleMetadata.get(name);
    if (previousMetadata) {
      const allScenarios = await discoverExamples(name);
      const entries = new Map(
        previousMetadata.examples.map((example) => [example.scenario, example]),
      );
      for (const scenario of scenarios) {
        if (!allScenarios.includes(scenario)) entries.delete(scenario);
        else
          entries.set(scenario, {
            scenario,
            ...extractExampleMetadataFromSource(exampleSources.get(`${name}/${scenario}`)!),
          });
      }
      const componentStylesheetUrl = documentationComponentStylesheetUrl(definition.source, name);
      const componentStylesheetUrls = [
        ...documentationExampleStylesheetUrls(definition.source, name, allScenarios),
        ...(componentStylesheetUrl === null ? [] : [componentStylesheetUrl]),
      ].filter((url, index, urls) => urls.indexOf(url) === index);
      exampleMetadata.set(name, {
        componentStylesheetUrls,
        examples: allScenarios.map((scenario) => {
          const entry = entries.get(scenario);
          if (!entry) throw new Error(`Missing example metadata for ${name}/${scenario}`);
          return entry;
        }),
      });
    }
    const path = join(dirname(definition.source.manifestPath), name, 'examples.json');
    const stored = Bun.file(path);
    const current = examples.has(name)
      ? examples.get(name)
      : (await stored.exists())
        ? await stored.json()
        : null;
    if (current === null) {
      const value =
        readExecutableExamples(
          dirname(definition.filePath),
          name,
          definition.importPath,
          '../../../../packages/component-tooling/src/schemas/examples.schema.json',
          dirname(examplePath(definition.source, name, [...scenarios][0]!)),
        ) ?? null;
      if (!isJsonValue(value)) throw new Error(`Invalid examples for ${name}`);
      examples.set(name, value);
      continue;
    }
    if (
      !isJsonValue(current) ||
      !current ||
      Array.isArray(current) ||
      typeof current !== 'object' ||
      !Array.isArray(current['examples']) ||
      typeof current['$schema'] !== 'string'
    )
      throw new Error(`Invalid examples for ${name}`);
    const entries = [...current['examples']];
    let scenarioStructureChanged = false;
    for (const scenario of scenarios) {
      const source = exampleSources.get(`${name}/${scenario}`);
      const position = entries.findIndex(
        (entry) =>
          entry && typeof entry === 'object' && !Array.isArray(entry) && entry['id'] === scenario,
      );
      if (position < 0 || source === undefined) {
        scenarioStructureChanged = true;
        break;
      }
      entries[position] = {
        id: scenario,
        ...requireExampleMetadata(source, `${name}/${scenario}`),
        code: exampleCodeFromSource(source, `${name}/${scenario}`),
      };
    }
    const value = scenarioStructureChanged
      ? (readExecutableExamples(
          dirname(definition.filePath),
          name,
          definition.importPath,
          current['$schema'],
          dirname(examplePath(definition.source, name, [...scenarios][0]!)),
        ) ?? null)
      : { ...current, examples: entries };
    if (!isJsonValue(value)) throw new Error(`Invalid examples for ${name}`);
    examples.set(name, value);
  }
  const exportNames = new Map(
    packageManifest?.components.map((entry) => [entry.id, entry.exportName]) ?? [],
  );
  for (const path of nextIndex.keys()) {
    if (!isTokenSource(path) || nextTokenSurfaces.has(path)) continue;
    const file = Bun.file(path);
    if (await file.exists()) nextTokenSurfaces.set(path, jsonTypeSurface(await file.json()));
  }
  const stylesChanged = tokenChanged || [...change.paths].some((path) => path.endsWith('.css'));
  const publishStyles = stylesChanged ? await stagePlaygroundStylesheets(generated) : undefined;
  const staged =
    requiresDocumentBuild || matrixChanged
      ? await nativeDocuments.stage({
          definitions,
          schemas,
          exportNames,
          generatedFiles: generated,
          ...(shippedThemeValues === undefined ? {} : { themeValues: shippedThemeValues }),
        })
      : undefined;
  if (epoch !== viewEpoch || generation !== getRebuildGeneration() || hasPendingRebuild()) {
    await staged?.discard();
    return;
  }
  if (structural || affected.examples.size > 0) invalidateDiscoveryCache();
  dependencyIndex = nextIndex;
  tokenTypeSurfaces = nextTokenSurfaces;
  if (tokenChanged) {
    liveGeneratedFiles.clear();
    for (const [path, contents] of generated) liveGeneratedFiles.set(path, contents);
    liveShippedThemeValues = shippedThemeValues;
  }
  if (publishStyles) publishStyles();
  else if (structural) resetPlaygroundStylesheetBuilds();
  liveSchemas.clear();
  for (const [name, schema] of schemas) liveSchemas.set(name, schema);
  liveVariables.clear();
  for (const [name, value] of variables) liveVariables.set(name, value);
  livePackageManifest = packageManifest;
  if (packageManifest !== undefined)
    setComponentManifestOverride(CINDER_COMPONENT_SOURCE, packageManifest);
  liveExamples.clear();
  for (const [name, value] of examples) liveExamples.set(name, value);
  liveExampleSources.clear();
  for (const [name, value] of exampleSources) liveExampleSources.set(name, value);
  liveExampleMetadata.clear();
  for (const [name, value] of exampleMetadata) liveExampleMetadata.set(name, value);
  if (manifestCache !== null) {
    const active = new Set(definitions.map((definition) => definition.name));
    const manifests = manifestCache
      .filter((manifest) => active.has(manifest.kebabName))
      .map((manifest) => updated.get(manifest.kebabName) ?? manifest);
    const existing = new Set(manifests.map((manifest) => manifest.kebabName));
    for (const [name, manifest] of updated) if (!existing.has(name)) manifests.push(manifest);
    setManifestCache(
      manifests.toSorted((left, right) => left.kebabName.localeCompare(right.kebabName)),
    );
    for (const name of componentManifestCache.keys())
      if (!active.has(name)) componentManifestCache.delete(name);
    for (const name of liveManifests.keys()) if (!active.has(name)) liveManifests.delete(name);
  }
  for (const [name, manifest] of updated) componentManifestCache.set(name, manifest);
  for (const [name, manifest] of updated) liveManifests.set(name, manifest);
  return staged;
}
const SOCIAL_IMAGE_FILE = join(PLAYGROUND_ROOT, 'src', 'assets', 'social.png');
const MEDIA_ROUTE_PATTERN = /^\/media\/([a-z0-9-]+\.(?:mp3|mp4|jpg))$/;

/**
 * `Cache-Control` value for content-hashed bundle artifacts (hashed entry
 * chunks `<name>-<hash>.js` and shared chunks `chunk-<hash>.js`). The hash is
 * part of the filename, so any source change produces a new URL — the old one
 * can be cached forever. `immutable` tells the browser never to revalidate.
 */
const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable';

/**
 * `Cache-Control` value for the bare, unhashed bundle entry URLs the browser
 * requests directly (`/page-bundle/<component>.js` and `/shell-bundle/shell.js`).
 * These point at whatever the latest build produced, so they must never be
 * cached: a watcher rebuild swaps the bytes behind the same URL, and the
 * hot-reload flow depends on the browser refetching.
 */
const NO_STORE_CACHE_CONTROL = 'no-store';
const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/;

/**
 * Return the full manifest array, using the module-level cache in
 * `manifest-cache.ts`. Cleared by `file-watcher.ts`'s
 * `invalidateCachesForChange` on every invalidation tier.
 */
async function getManifests(): Promise<ComponentManifest[]> {
  if (manifestCache !== null) return manifestCache;
  // Captured before awaiting so we can tell, once the analysis resolves,
  // whether an invalidation raced past us — see the publish guard below.
  const generationAtStart = getRebuildGeneration();
  // Reuse the in-flight promise so concurrent callers don't each analyze the
  // same package sources. Discovery has already rejected duplicate route slugs.
  let inFlight = manifestPromise;
  if (inFlight === null) {
    inFlight = discoverComponentDefinitions().then(readComponentDefinitions);
    setManifestPromise(inFlight);
  }
  try {
    const manifests = await inFlight;
    // Only publish if we're not racing a newer invalidation. Without this
    // guard, an analysis that straddles an invalidation would resurrect
    // stale prop metadata into `manifestCache` right after
    // `invalidateCachesForChange` cleared it.
    if (generationAtStart === getRebuildGeneration()) {
      setManifestCache(manifests);
      for (const manifest of manifests) {
        componentManifestCache.set(manifest.kebabName, manifest);
      }
    }
    return manifests;
  } finally {
    // Only clear OUR OWN in-flight reference — see buildPageBundle's
    // identical guard for why an unconditional null-out would risk
    // clobbering a newer call's in-flight promise.
    if (manifestPromise === inFlight) setManifestPromise(null);
  }
}

/**
 * Read the prepared projection for one component.
 */
async function readComponentDefinition(
  definition: DiscoveredComponent,
): Promise<ComponentManifest> {
  const live = liveManifests.get(definition.name);
  if (live !== undefined && isLiveReloadAdvertised()) return live;
  const [manifest] = await readPreparedComponentFacts([definition]);
  if (manifest === undefined) throw new Error(`Missing prepared component ${definition.name}`);
  return manifest;
}

/**
 * Read every definition for the bulk manifest. This is the path a started server
 * warms and every `/api/manifest` route reads, and `getManifests` publishes what it
 * returns into the caches that single-component reads (documentation, pages) hit
 * first, so it must produce the same merged manifests `getComponentManifest` does.
 */
export async function readComponentDefinitions(
  definitions: readonly DiscoveredComponent[],
): Promise<ComponentManifest[]> {
  const prepared = isLiveReloadAdvertised()
    ? definitions.filter((definition) => !liveManifests.has(definition.name))
    : definitions;
  const manifests = await readPreparedComponentFacts(prepared);
  if (isLiveReloadAdvertised()) {
    for (const definition of definitions) {
      const live = liveManifests.get(definition.name);
      if (live) manifests.push(live);
    }
  }
  return manifests.toSorted((left, right) => left.kebabName.localeCompare(right.kebabName));
}

async function getComponentManifest(componentName: string): Promise<ComponentManifest | null> {
  const cached = componentManifestCache.get(componentName);
  if (cached !== undefined) return cached;
  if (manifestCache !== null) {
    return manifestCache.find((manifest) => manifest.kebabName === componentName) ?? null;
  }

  const definition = await discoverComponentDefinition(componentName);
  if (definition === undefined) return null;
  const generationAtStart = getRebuildGeneration();
  const manifest = await readComponentDefinition(definition);
  if (generationAtStart === getRebuildGeneration()) {
    componentManifestCache.set(componentName, manifest);
  }
  return manifest;
}

/**
 * Return only components that have meaningful standalone screenshot pages.
 * Compose-only leaves still belong in the canonical manifest API because
 * direct pages and static export fetch their prop manifests by name.
 */
async function getStandaloneManifests(): Promise<ComponentManifest[]> {
  const manifests = await getManifests();
  return manifests.filter((entry) => !COMPOSE_ONLY_COMPONENTS.has(entry.kebabName));
}

async function loadExampleMetadata(componentName: string) {
  if (!isLiveReloadAdvertised()) return loadExampleMetadataUncached(componentName);
  const cached = liveExampleMetadata.get(componentName);
  if (cached) return cached;
  const generation = getRebuildGeneration();
  const result = await loadExampleMetadataUncached(componentName);
  const definition = await discoverComponentDefinition(componentName);
  const sources =
    definition === undefined
      ? []
      : await Promise.all(
          result.examples.map(
            async ({ scenario }) =>
              [
                scenario,
                await Bun.file(examplePath(definition.source, componentName, scenario)).text(),
              ] as const,
          ),
        );
  if (generation === getRebuildGeneration() && !hasPendingRebuild()) {
    liveExampleMetadata.set(componentName, result);
    for (const [scenario, source] of sources)
      liveExampleSources.set(`${componentName}/${scenario}`, source);
  }
  return result;
}

async function loadExampleMetadataUncached(componentName: string) {
  const componentDefinition = await discoverComponentDefinition(componentName);
  const scenarios = await discoverExamples(componentName);
  const componentStylesheetUrl =
    componentDefinition === undefined
      ? null
      : documentationComponentStylesheetUrl(componentDefinition.source, componentName);
  // Every example lives in the shared playground tree, including extracted
  // Chat and Editor pages, so its Cinder imports need opt-in sidecars too.
  // The documented package's own stylesheet remains additive.
  const componentStylesheetUrls = [
    ...(componentDefinition === undefined
      ? []
      : documentationExampleStylesheetUrls(componentDefinition.source, componentName, scenarios)),
    ...(componentStylesheetUrl === null ? [] : [componentStylesheetUrl]),
  ].filter((stylesheetUrl, index, urls) => urls.indexOf(stylesheetUrl) === index);
  const examples =
    componentDefinition === undefined
      ? []
      : await Promise.all(
          scenarios.map(async (scenario) => {
            const filePath = examplePath(componentDefinition.source, componentName, scenario);
            const meta = await readExampleMetadata(filePath);
            return { scenario, ...meta };
          }),
        );

  return { componentStylesheetUrls, examples };
}

async function loadNativeComponent(
  url: URL,
  componentName: string,
): Promise<ComponentDocumentData | null> {
  if (!isSafeSegment(componentName)) return null;
  const snapshot = isSnapshotMode(url.searchParams);
  const preview = url.searchParams.get('preview') === '1';
  const isDocumentation = !snapshot && !preview;
  if ((await discoverComponentDefinition(componentName)) === undefined) return null;
  // A snapshot of a compound part with no example of its own shows its root's examples, so the
  // page shows the part in use instead of a heading alone.
  const exampleOwner = snapshot ? await discoverExampleOwner(componentName) : componentName;
  const [documentation, { componentStylesheetUrls, examples }, sidebarComponents] =
    await Promise.all([
      isDocumentation ? buildValidatedComponentDocumentation(componentName) : null,
      loadExampleMetadata(exampleOwner),
      isDocumentation ? discoverSidebarComponents() : [],
    ]);
  if (isDocumentation && documentation === null) return null;

  return {
    componentName,
    documentation,
    examples,
    ...(exampleOwner === componentName ? {} : { exampleOwner }),
    sidebarComponents,
    stylesheets: componentStylesheetUrls,
    head: documentHead(
      componentName,
      readEnvironmentConfiguration().playgroundBaseUrl ?? url.origin,
    ),
    liveReload: isLiveReloadAdvertised(),
    snapshot,
    preview,
  };
}

async function buildValidatedComponentDocumentation(
  componentName: string,
): Promise<ComponentDocumentationPayload | null> {
  const manifest = await getComponentManifest(componentName);
  if (manifest === null) return null;

  const componentDefinition = await discoverComponentDefinition(componentName);
  if (componentDefinition === undefined) return null;

  const documentation = await buildComponentDocumentation(
    componentName,
    manifest,
    componentDefinition.source.id === 'cinder' ? livePackageManifest : undefined,
    componentDefinition.source,
    {
      schema: liveSchemas.get(componentName),
      variables: liveVariables.get(componentName),
      examples: liveExamples.get(componentName),
    },
  );
  const validationErrors = validateComponentDocumentationPayload(documentation);
  if (validationErrors.length > 0) {
    throw new Error(
      `Documentation payload for "${componentName}" failed validation:\n` +
        validationErrors.map((validationError) => `  - ${validationError}`).join('\n'),
    );
  }
  return documentation;
}

function renderFixturePageHtml(
  componentName: string,
  fixtureName: string,
  snapshotMode: boolean,
  scriptSource: string,
  componentStylesheetUrl: string | null,
): string {
  const htmlAttribute = snapshotModeHtmlAttribute(snapshotMode);
  const styleTag = snapshotModeStyleTag(snapshotMode);
  const humanName = escapeHtml(humanizeComponentName(componentName));

  return `<!DOCTYPE html>
<html lang="en"${htmlAttribute}>
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${humanName} / ${escapeHtml(fixtureName)} — cinder playground</title>
    <link rel="icon" href="${FAVICON_HREF}" />
    <link rel="stylesheet" href="/styles/all.css" />${
      componentStylesheetUrl === null
        ? ''
        : `\n    <link rel="stylesheet" href="${escapeHtml(componentStylesheetUrl)}" />`
    }
    <script>${PRE_PAINT_THEME_SCRIPT}</script>
    <style>
      *, *::before, *::after { box-sizing: border-box; }
      html, body { margin: 0; padding: 0; min-height: 100%; }
      body {
        background-color: var(--cinder-surface-canvas);
        color: var(--cinder-text-default);
        font-family: var(--cinder-font-sans);
        font-size: var(--cinder-text-base);
        line-height: var(--cinder-leading-normal);
        /* Scale the preview gutter with the viewport: a comfortable space-6
           (24px) on wide screens collapses to a thin space-1 (4px) on phones so
           example components get almost the full width and look realistic. */
        padding: clamp(var(--cinder-space-1), 2.5vw, var(--cinder-space-6));
      }
      @media (prefers-reduced-motion: no-preference) {
        body {
          transition: background 0.1s, color 0.1s;
        }
      }
      #app { display: contents; }
    </style>${styleTag ? `\n    ${styleTag}` : ''}
  </head>
  <body>
    <div id="app"></div>
    <script type="module" src="${scriptSource}"></script>
  </body>
</html>`;
}

async function renderFixturePageResponse(
  componentName: string,
  fixtureName: string,
  snapshotMode: boolean,
  expectedFixtureContentHash: string,
): Promise<Response> {
  const componentDefinition = await discoverComponentDefinition(componentName);
  if (componentDefinition === undefined) {
    return notFound(`Component "${componentName}" not found`);
  }
  const fixturesRoot = dirname(componentDefinition.source.componentDirectory(componentName));
  const fixtureFilePath = resolveFixtureFilePath(componentName, fixturesRoot);
  let fixtureFile;
  try {
    fixtureFile = await loadFixtureFile(fixtureFilePath);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return new Response(`Invalid fixture file for "${componentName}":\n${message}`, {
      status: 500,
      headers: { 'Content-Type': 'text/plain' },
    });
  }

  if (fixtureFile === null) return notFound(`Fixture file for "${componentName}" not found`);
  if (expectedFixtureContentHash !== fixtureFile.contentHash) {
    return new Response(
      `Fixture manifest drift for "${componentName}": expected ${expectedFixtureContentHash}, found ${fixtureFile.contentHash}`,
      { status: 409, headers: { 'Content-Type': 'text/plain' } },
    );
  }

  const fixture = findFixture(fixtureFile, fixtureName);
  if (fixture === undefined) {
    return notFound(`Fixture "${fixtureName}" not found for "${componentName}"`);
  }

  const componentOrHostPath =
    fixtureRenderMode(fixture) === 'host'
      ? resolveFixtureHostPath(fixtureFile, fixture)
      : componentDefinition.filePath;

  const fixtureEntryPath = await buildFixtureBundle(
    componentName,
    fixture,
    fixtureFile.contentHash,
    componentOrHostPath,
  );
  if (fixtureEntryPath === null) {
    return new Response(`Fixture "${componentName}/${fixtureName}" failed to build`, {
      status: 500,
      headers: { 'Content-Type': 'text/plain' },
    });
  }

  const scriptSource = `/fixture-bundle/${fixtureEntryPath}`;
  return new Response(
    renderFixturePageHtml(
      componentName,
      fixtureName,
      snapshotMode,
      scriptSource,
      componentDefinition.source.componentStylesheetUrl(componentName),
    ),
    {
      headers: { 'Content-Type': 'text/html' },
    },
  );
}

/** Verify a path segment is a safe identifier (no path traversal). */
function isSafeSegment(segment: string): boolean {
  return /^[a-z0-9][a-z0-9-]*$/.test(segment);
}

/** Build a plain-text 400 response. */
function badRequest(message: string): Response {
  return new Response(message, { status: 400, headers: { 'Content-Type': 'text/plain' } });
}

/**
 * Build the `/example-src/:name/:scenario` response: strip the doc-page
 * mount-isolation harness so the reader copies clean consumer usage, not the
 * `mountIdPrefix` / `$props.id()` internals.
 *
 * The strip fails closed — it throws on an unrecognized binding shape rather
 * than serve half-stripped, uncopyable code — so a throw becomes a clear 500
 * (with the failing `scenarioKey`) instead of bubbling out as an opaque
 * connection error. Exported for testing both the 200 and 500 paths without a
 * live socket or a filesystem poison fixture.
 */
export function exampleSnippetResponse(source: string, scenarioKey: string): Response {
  let snippet: string;
  try {
    snippet = stripExampleHarness(source, scenarioKey);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    console.error(`stripExampleHarness failed for "${scenarioKey}": ${detail}`);
    return new Response(`Failed to prepare example snippet for "${scenarioKey}": ${detail}`, {
      status: 500,
      headers: { 'Content-Type': 'text/plain' },
    });
  }
  return new Response(snippet, { headers: { 'Content-Type': 'text/plain' } });
}

async function handleApiManifestRoute(url: URL): Promise<Response> {
  const manifests =
    url.searchParams.get('standalone') === '1'
      ? await getStandaloneManifests()
      : await getManifests();
  return new Response(JSON.stringify(manifests), {
    headers: { 'Content-Type': 'application/json' },
  });
}

async function handleApiManifestNameRoute(componentName: string): Promise<Response> {
  if (!isSafeSegment(componentName)) return notFound();
  const manifests = await getManifests();
  const manifest = manifests.find((m) => m.kebabName === componentName);
  if (manifest === undefined) return notFound(`Manifest for "${componentName}" not found`);
  return new Response(JSON.stringify(manifest), {
    headers: { 'Content-Type': 'application/json' },
  });
}

async function handleApiDocumentationRoute(componentName: string): Promise<Response> {
  if (!isSafeSegment(componentName)) return notFound();

  try {
    const documentation = await buildValidatedComponentDocumentation(componentName);
    if (documentation === null) {
      return notFound(`Documentation for "${componentName}" not found`);
    }
    return new Response(JSON.stringify(documentation), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error) {
    if (error instanceof ComponentDocumentationError && error.code === 'unknown-component') {
      return notFound(`Documentation for "${componentName}" not found`);
    }
    const message = error instanceof Error ? error.message : String(error);
    return new Response(`Documentation route failed for "${componentName}":\n${message}`, {
      status: 500,
      headers: { 'Content-Type': 'text/plain' },
    });
  }
}

/**
 * GET /page/:name — standalone component page (iframe content, no shell).
 * Supports ?snapshot=1 to activate snapshot mode: data-snapshot-mode on
 * <html>, motion-freeze CSS, and caret-color: transparent.
 */
async function handleFixturePageRoute(url: URL, componentName: string): Promise<Response> {
  if (!isSafeSegment(componentName)) return notFound();
  const allComponents = await discoverComponents();
  if (!allComponents.includes(componentName))
    return notFound(`Component "${componentName}" not found`);
  const fixtureName = url.searchParams.get('fixture');
  if (fixtureName === null || !isSafeSegment(fixtureName)) return notFound();
  const fixtureContentHash = url.searchParams.get('fixtureContentHash');
  if (fixtureContentHash === null) {
    return badRequest('fixtureContentHash is required for fixture routes');
  }
  if (!SHA256_HEX_PATTERN.test(fixtureContentHash)) {
    return badRequest('fixtureContentHash must be a 64-character lowercase sha256 hash');
  }
  return renderFixturePageResponse(
    componentName,
    fixtureName,
    isSnapshotMode(url.searchParams),
    fixtureContentHash,
  );
}

async function handleExampleSrcRoute(componentName: string, scenario: string): Promise<Response> {
  if (!isSafeSegment(componentName) || !isSafeSegment(scenario)) return notFound();
  const cachedSource = isLiveReloadAdvertised()
    ? liveExampleSources.get(`${componentName}/${scenario}`)
    : undefined;
  if (cachedSource !== undefined)
    return exampleSnippetResponse(cachedSource, `${componentName}/${scenario}`);
  const definition = await discoverComponentDefinition(componentName);
  if (definition === undefined) return notFound(`Example "${componentName}/${scenario}" not found`);
  const exampleFile = Bun.file(examplePath(definition.source, componentName, scenario));
  if (!(await exampleFile.exists()))
    return notFound(`Example "${componentName}/${scenario}" not found`);
  const source = await exampleFile.text();
  return exampleSnippetResponse(source, `${componentName}/${scenario}`);
}

/*
 * GET /c/:name → 301 /page/:name
 *
 * `/c/<name>` used to render a SECOND, condensed documentation page: a hero, a
 * 360px iframe preview, an abbreviated readme, and a link labelled "Open
 * interactive documentation" that pointed at `/page/<name>` — the page it was
 * duplicating. There is now exactly one documentation page per component and
 * it lives at `/page/<name>`, with the sidebar rendered inside it.
 *
 * The redirect (rather than deleting the route) keeps existing links,
 * bookmarks, and any `related`/`avoidWhen` references working.
 */
async function handleComponentRedirectRoute(url: URL, componentName: string): Promise<Response> {
  if (!isSafeSegment(componentName)) return notFound();
  const allComponents = await discoverComponents();
  if (!allComponents.includes(componentName))
    return notFound(`Component "${componentName}" not found`);

  return Response.redirect(`/page/${encodeURIComponent(componentName)}${url.search}`, 301);
}

async function handleThemeBuilderBundleRoute(filename: string): Promise<Response> {
  const chunk = themeBuilderArtifact(`${filename}.js`);
  if (chunk !== undefined) {
    // A hashed entry or chunk: the name carries the content hash, so cache it forever.
    return new Response(chunk, {
      headers: {
        'Content-Type': 'application/javascript',
        'Cache-Control': IMMUTABLE_CACHE_CONTROL,
      },
    });
  }
  // The bare entry names are the only URLs built on demand; every other name is a chunk
  // that a build already published.
  if (!isThemeBuilderEntryName(filename)) return notFound();
  const code = await themeBuilderEntryCode(filename);
  if (code === null) return notFound(`Theme builder bundle "${filename}" failed to build`);
  return new Response(code, {
    headers: { 'Content-Type': 'application/javascript', 'Cache-Control': NO_STORE_CACHE_CONTROL },
  });
}

async function handleSocialImageRoute(): Promise<Response> {
  const image = Bun.file(SOCIAL_IMAGE_FILE);
  if (!(await image.exists())) return notFound('social image not found');
  return new Response(image, {
    headers: {
      'Content-Type': 'image/png',
      'Cache-Control': IMMUTABLE_CACHE_CONTROL,
    },
  });
}

async function handleExampleMediaRoute(fileName: string): Promise<Response> {
  const file = Bun.file(join(PLAYGROUND_ROOT, 'src', 'assets', 'media', fileName));
  if (!(await file.exists())) return notFound(`media file "${fileName}" not found`);
  return new Response(file, { headers: { 'Content-Type': file.type } });
}

function handleFixtureBundleRoute(filename: string): Response {
  const artifact = findFixtureArtifact(`${filename}.js`);
  if (artifact === undefined) return notFound(`Fixture bundle "${filename}" not found`);
  return new Response(artifact, {
    headers: {
      'Content-Type': 'application/javascript',
      'Cache-Control': IMMUTABLE_CACHE_CONTROL,
    },
  });
}

const documentServices = {
  loadComponent: loadNativeComponent,
  renderFixture: handleFixturePageRoute,
  endpoints: {
    manifests: handleApiManifestRoute,
    manifest: handleApiManifestNameRoute,
    documentation: handleApiDocumentationRoute,
    redirectComponent: handleComponentRedirectRoute,
    exampleSource: handleExampleSrcRoute,
    media: (file) =>
      MEDIA_ROUTE_PATTERN.test(`/media/${file}`) ? handleExampleMediaRoute(file) : notFound(),
    socialImage: handleSocialImageRoute,
    ready: () =>
      new Response(startupReady ? 'ready' : 'warming', {
        status: startupReady ? 200 : 503,
        headers: { 'Content-Type': 'text/plain' },
      }),
    events: handleEventsRoute,
    stylesEntry: handleStylesEntryRoute,
    styles: handleStylesRoute,
    playgroundStyles: (file) =>
      file === 'documentation' || file === 'landing' || file === 'theme-builder'
        ? handlePlaygroundStylesRoute(file)
        : notFound(),
    componentStyles: (file) =>
      file.endsWith('.css') ? handleComponentsStyleRoute(file) : notFound(),
    packageStyles: (source, file) =>
      file.endsWith('.css') ? handlePackageComponentStyleRoute(source, file) : notFound(),
    fixtureBundle: handleFixtureBundleRoute,
    themeWorker: handleThemeBuilderBundleRoute,
  },
} satisfies Omit<DocumentServices, 'loadLanding'>;
const nativeDocuments = createNativeDocuments(documentServices);
const staticDocuments = createNativeDocuments(documentServices, true);
export const getStaticDocuments = staticDocuments.get;

/** Main request handler — exported for testing. */
export async function handleRequest(request: Request): Promise<Response> {
  const { pathname } = new URL(request.url);

  if (pathname.startsWith('/_assets/')) {
    return (await nativeDocuments.fetchAsset(request, pathname)) ?? notFound();
  }
  // The server reports warming even before the document graph is available.
  if (pathname === '/ready' && !startupReady) {
    return new Response('warming', { status: 503, headers: { 'Content-Type': 'text/plain' } });
  }
  const documents = await nativeDocuments.get();
  return documents.fetch(request);
}

type PlaygroundServer = {
  port: number;
  /** Stop the HTTP server and all file watchers. Awaitable. */
  dispose: () => Promise<void>;
};

export function createSharedDisposer(disposeWork: () => Promise<void>): () => Promise<void> {
  let disposePromise: Promise<void> | null = null;
  return () => {
    disposePromise ??= disposeWork();
    return disposePromise;
  };
}

/** Explain why a warmup pass must be retried, for diagnostics in slow CI. */
export function warmupInstabilityReasons(
  generationAtStart: number,
  generationAtEnd: number,
  sourceMtimeAtStart: number | null,
  sourceMtimeAtEnd: number | null,
  hasPendingRebuildFlag = false,
): string[] {
  const reasons: string[] = [];
  if (generationAtStart !== generationAtEnd) {
    reasons.push(`rebuild generation changed (${generationAtStart} -> ${generationAtEnd})`);
  }
  if (sourceMtimeAtStart !== sourceMtimeAtEnd) {
    reasons.push(`newest source mtime changed (${sourceMtimeAtStart} -> ${sourceMtimeAtEnd})`);
  }
  if (hasPendingRebuildFlag) reasons.push('rebuild debounce is pending');
  return reasons;
}

/** Run warmup work after pending invalidation settles and validate its generation boundary. */
export async function runGenerationCheckedWarmup<T>(
  work: () => Promise<T>,
): Promise<{ value: T; instabilityReasons: string[] }> {
  const generationAtStart = await waitForPendingRebuild();
  const sourceMtimeAtStart = newestSourceMtimeMs(REPOSITORY_ROOT);
  const value = await work();
  const sourceMtimeAtEnd = newestSourceMtimeMs(REPOSITORY_ROOT);
  return {
    value,
    instabilityReasons: warmupInstabilityReasons(
      generationAtStart,
      getRebuildGeneration(),
      sourceMtimeAtStart,
      sourceMtimeAtEnd,
      hasPendingRebuild(),
    ),
  };
}

/** Start the playground server on the given port. Returns a handle with dispose() to stop everything. */
export async function startServer(port: number = PORT): Promise<PlaygroundServer> {
  startupReady = false;
  const playgroundHttpServer = createHttpServerOnAvailablePort(port, handleRequest);
  const { port: actualPort, server } = playgroundHttpServer;

  let watchers: FSWatcher[] = [];

  const dispose = createSharedDisposer(async () => {
    viewEpoch += 1;
    setViewRefresher(null);
    liveSchemas.clear();
    liveVariables.clear();
    liveExamples.clear();
    liveExampleSources.clear();
    liveManifests.clear();
    liveGeneratedFiles.clear();
    liveExampleMetadata.clear();
    dependencyIndex = null;
    tokenTypeSurfaces.clear();
    livePackageManifest = undefined;
    liveShippedThemeValues = undefined;
    setComponentManifestOverride(CINDER_COMPONENT_SOURCE);
    advertiseLiveReload(false);
    for (const watcher of watchers) {
      watcher.close();
    }
    for (const controller of sseClients) {
      try {
        controller.close();
      } catch {
        // Ignore already-closed streams.
      }
    }
    sseClients.clear();
    await server.stop(true);
    await nativeDocuments.dispose();
  });

  // The server is listening and the watchers may be registered, but no caller holds the disposer
  // until this function returns. Whatever fails from here on (the port file, a fingerprint read,
  // a warmup) must release both, or the failed start keeps the port reserved and the process alive.
  // The disposer runs once however many of the steps below also call it before throwing.
  try {
    const portFile = readEnvironmentConfiguration().playgroundPortFile;
    if (portFile !== undefined) {
      await Bun.write(portFile, `${actualPort}\n`);
    }
    process.stdout.write(`[playground] Listening at http://localhost:${actualPort}\n`);

    viewEpoch += 1;
    dependencyIndex = await componentDependencyIndex(
      await discoverComponentDefinitions(),
      REPOSITORY_ROOT,
    );
    tokenTypeSurfaces = new Map();
    for (const path of dependencyIndex.keys()) {
      if (isTokenSource(path))
        tokenTypeSurfaces.set(path, jsonTypeSurface(await Bun.file(path).json()));
    }
    seedTypeSourceSnapshots(dependencyIndex.keys());
    setViewRefresher(refreshChangedViews);
    watchers = startWatcher();
    advertiseLiveReload(true);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const warmup = await runGenerationCheckedWarmup(() =>
        Promise.all([nativeDocuments.get(), getManifests()]),
      );
      if (warmup.instabilityReasons.length === 0) {
        startupReady = true;
        break;
      }
      await waitForPendingRebuild();
      if (warmup.instabilityReasons.some((reason) => reason.startsWith('newest source mtime'))) {
        invalidateCachesForChange({ kind: 'components' });
      }
    }
    if (!startupReady) throw new Error('[playground] sources kept changing during startup');
  } catch (error) {
    await dispose();
    throw error;
  }
  return {
    port: actualPort,
    dispose: async () => {
      startupReady = false;
      await dispose();
    },
  };
}

if (import.meta.main) {
  const server = await startServer();
  let shutdownPromise: Promise<void> | null = null;

  async function shutdown(code: number): Promise<never> {
    try {
      shutdownPromise ??= server.dispose();
      await shutdownPromise;
    } catch (error) {
      console.error('[playground] shutdown cleanup failed:', error);
    }
    process.exit(code);
  }

  process.on('SIGINT', () => {
    void shutdown(130);
  });
  process.on('SIGTERM', () => {
    void shutdown(143);
  });
}
