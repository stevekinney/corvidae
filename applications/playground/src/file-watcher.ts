import { existsSync, readFileSync, watch, type FSWatcher } from 'node:fs';
import { basename, dirname, join, posix, relative, resolve } from 'node:path';

import {
  ARCHETYPES_DIRECTORY,
  GUIDANCE_DOCUMENT_PATHS,
} from '@lostgradient/component-tooling/scripts/generate-guidance.ts';
import { DECISIONS_LEDGER_PATH } from '@lostgradient/component-tooling/scripts/lib/decisions-ledger.ts';
import { tokenProducerOutputs } from '@lostgradient/component-tooling/scripts/lib/producer-inputs.ts';
import { fixtureBuildPromiseByKey } from './build-artifacts-shared.ts';
import {
  CINDER_COMPONENT_SOURCE,
  componentSources,
  resetComponentExportNames,
} from './component-sources.ts';
import { invalidateDiscoveryCache } from './discover.ts';
import { resetPlaygroundStylesheetBuilds } from './documentation-styles.ts';
import { clearFixtureBundleCaches, invalidateFixtureBundlesForExamples } from './fixture-bundle.ts';
import { clearManifestCaches } from './manifest-cache.ts';
import { PLAYGROUND_ROOT, REPOSITORY_ROOT } from './playground-paths.ts';
import {
  getRebuildGeneration,
  incrementDocumentGeneration,
  incrementRebuildGeneration,
} from './rebuild-generation.ts';
import { reportRefreshError, triggerReload } from './sse-broadcast.ts';
import {
  invalidateThemeBuilderBundles,
  invalidateThemeBuilderBundlesForExamples,
} from './theme-builder-bundle.ts';

/**
 * The blast radius of a watched change, computed once per debounce window.
 * Three tiers, widest wins:
 *
 * - `shell`: `shell-app/**` or `render-shell.ts` changed. Clears the shell
 *   bundle plus every page bundle (every page bundle's generated entry mounts
 *   `component-page.svelte`, and the "everything else under playground src"
 *   fallback below also routes through here — see `startWatcher`).
 * - `components`: a file under the components package's `src/` changed.
 *   Clears every page bundle. This is conservative on purpose — components
 *   cross-import each other directly (e.g. `pricing-card.svelte`
 *   imports `Button`) and share `utilities/*.ts` helpers
 *   used almost everywhere, so a precise per-file reverse-dependency scope
 *   isn't cheaply computable. Clearing is an O(1) Map operation, not a
 *   rebuild — only the page(s) actually requested next pay a compile cost.
 * - `examples`: only `.example.svelte` files changed. An example file
 *   belongs to exactly one component, so this scope is precise.
 */
export type ChangeScope =
  { kind: 'shell' } | { kind: 'components' } | { kind: 'examples'; names: ReadonlySet<string> };

/**
 * Invalidation generation. Bumped synchronously by `invalidateCachesForChange`
 * every time the watcher invalidates caches (never by an async rebuild — there
 * is no rebuild). The lazy per-artifact builders (`buildPageBundle`,
 * `buildShellBundle`, `buildFixtureBundle`) capture this value before
 * compiling and skip publishing their entry-name pointer if the generation
 * moved on while they were mid-build, so a build that started just before an
 * edit can't finish just after the cache clear and republish a stale pointer.
 */
/** Debounce timer for the watcher. */
let rebuildDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let rebuildDebouncePromise: Promise<void> | null = null;
let settleRebuildDebounce: (() => void) | null = null;
/** Whether any change in the current debounce window touched shell sources. */
let pendingShellChanged = false;
/** Whether any change in the current debounce window touched components-package source. */
let pendingComponentsChanged = false;
/** Example component names (kebab) touched in the current debounce window. */
const pendingExampleNames = new Set<string>();
const pendingPaths = new Set<string>();
let pendingUnknownChange = false;
type InvalidatedChange = { paths: ReadonlySet<string>; unknown: boolean };
export type ViewChange = InvalidatedChange & { tokenChanged: boolean };
const tokenRoot = join(REPOSITORY_ROOT, 'components/tokens');
const tokenSources = join(tokenRoot, 'src/tokens');
const tokenOutputs = new Set(tokenProducerOutputs(tokenRoot));
const cinderRoot = (): string =>
  componentSources().find((source) => source.id === CINDER_COMPONENT_SOURCE.id)?.packageRoot ??
  CINDER_COMPONENT_SOURCE.packageRoot;
const guidanceFiles = (): string[] =>
  Object.values(GUIDANCE_DOCUMENT_PATHS).map((path) => join(cinderRoot(), path));
const archetypesRoot = (): string => join(cinderRoot(), ARCHETYPES_DIRECTORY);
const decisionsPath = join(REPOSITORY_ROOT, DECISIONS_LEDGER_PATH);
function inside(root: string, path: string): boolean {
  const candidate = relative(root, path);
  return candidate !== '..' && !candidate.startsWith('../') && !candidate.startsWith('..\\');
}
export function isTokenSource(path: string): boolean {
  return (
    inside(tokenSources, path) &&
    path.endsWith('.json') &&
    !tokenOutputs.has(path) &&
    !basename(path).startsWith('.')
  );
}
export function isGuidanceSource(path: string): boolean {
  return guidanceFiles().includes(path) || inside(archetypesRoot(), path);
}
export function isDecisionsSource(path: string): boolean {
  return path === decisionsPath;
}
type StagedDocuments = { publish: () => Promise<void> | undefined; discard: () => Promise<void> };
let refreshViews:
  | ((
      change: ViewChange,
      generation: number,
      requiresDocumentBuild: boolean,
    ) => Promise<StagedDocuments | void>)
  | null = null;
let refresherRevision = 0;
const unsettledPaths = new Set<string>();
let unsettledUnknown = false;
let unsettledDocumentChange = false;
const activeRefreshes = new Set<Promise<void>>();
const typeSourceSnapshots = new Map<string, string>();
let canUpdateExampleMetadata: ((path: string, source: string) => boolean) | undefined;

export function setExampleMetadataCheck(
  check: ((path: string, source: string) => boolean) | undefined,
): void {
  canUpdateExampleMetadata = check;
}
const typeTranspiler = new Bun.Transpiler({ loader: 'ts', minifyWhitespace: true });

/** Seed pre-edit source bytes so removing a runtime export is never mistaken for a type-only edit. */
export function seedTypeSourceSnapshots(paths: Iterable<string>): void {
  typeSourceSnapshots.clear();
  for (const path of paths) {
    if (!path.endsWith('.types.ts')) continue;
    try {
      typeSourceSnapshots.set(path, readFileSync(path, 'utf8'));
    } catch {
      /* Unknown files force a rebuild. */
    }
  }
}

function preservesDocumentBuild(change: InvalidatedChange): boolean {
  if (change.unknown) {
    typeSourceSnapshots.clear();
    return false;
  }
  let equivalent = change.paths.size > 0;
  for (const path of change.paths) {
    if (isGuidanceSource(path) || isDecisionsSource(path)) continue;
    if (path.endsWith('.example.svelte')) {
      try {
        const current = readFileSync(path, 'utf8');
        if (!canUpdateExampleMetadata?.(path, current)) equivalent = false;
      } catch {
        equivalent = false;
      }
      continue;
    }
    if (!path.endsWith('.types.ts')) {
      equivalent = false;
      continue;
    }
    const previous = typeSourceSnapshots.get(path);
    try {
      const current = readFileSync(path, 'utf8');
      typeSourceSnapshots.set(path, current);
      if (
        previous === undefined ||
        typeTranspiler.transformSync(previous) !== typeTranspiler.transformSync(current)
      )
        equivalent = false;
    } catch {
      typeSourceSnapshots.delete(path);
      equivalent = false;
    }
  }
  return equivalent;
}

export function setViewRefresher(refresher: typeof refreshViews): void {
  refreshViews = refresher;
  refresherRevision += 1;
  if (refresher === null) {
    unsettledPaths.clear();
    unsettledUnknown = false;
    unsettledDocumentChange = false;
    typeSourceSnapshots.clear();
  }
}

/** True while a debounced invalidation is still pending. */
export function hasPendingRebuild(): boolean {
  return rebuildDebounceTimer !== null;
}

/**
 * Schedule a debounced cache invalidation. Coalesces save bursts: multiple
 * calls within the debounce window accumulate into one invalidation that
 * fires after the window elapses with no further calls. Scopes accumulate
 * (OR the booleans, union the example names) so the final invalidation
 * reflects everything touched during the window, not just the last call.
 */
export function scheduleRebuild(scope: ChangeScope, watchedPath?: string): void {
  if (watchedPath === undefined) pendingUnknownChange = true;
  else pendingPaths.add(resolve(watchedPath));
  if (scope.kind === 'shell') pendingShellChanged = true;
  else if (scope.kind === 'components') pendingComponentsChanged = true;
  else for (const name of scope.names) pendingExampleNames.add(name);

  if (rebuildDebounceTimer !== null) clearTimeout(rebuildDebounceTimer);
  rebuildDebouncePromise ??= new Promise<void>((_resolve) => {
    settleRebuildDebounce = _resolve;
  });
  rebuildDebounceTimer = setTimeout(() => {
    rebuildDebounceTimer = null;
    const shellChanged = pendingShellChanged;
    const componentsChanged = pendingComponentsChanged;
    const exampleNames = new Set(pendingExampleNames);
    const change = { paths: new Set(pendingPaths), unknown: pendingUnknownChange };
    pendingShellChanged = false;
    pendingComponentsChanged = false;
    pendingExampleNames.clear();
    pendingPaths.clear();
    pendingUnknownChange = false;

    const preserveDocuments = preservesDocumentBuild(change);
    unsettledDocumentChange ||= !preserveDocuments;
    if (shellChanged) invalidateCachesForChange({ kind: 'shell' }, true);
    else if (componentsChanged) invalidateCachesForChange({ kind: 'components' }, true);
    else if (exampleNames.size > 0) {
      invalidateCachesForChange({ kind: 'examples', names: exampleNames }, true);
    }
    for (const changedPath of change.paths) unsettledPaths.add(changedPath);
    unsettledUnknown ||= change.unknown;
    const generation = getRebuildGeneration();
    const snapshot: ViewChange = {
      paths: new Set(unsettledPaths),
      unknown: unsettledUnknown,
      // An unnamed event can come from the token tree, including during a failed refresh.
      tokenChanged: unsettledUnknown || [...unsettledPaths].some(isTokenSource),
    };
    const refresher = refreshViews;
    const revision = refresherRevision;
    const refresh = (async () => {
      try {
        const staged = await refresher?.(snapshot, generation, unsettledDocumentChange);
        if (
          revision === refresherRevision &&
          generation === getRebuildGeneration() &&
          !hasPendingRebuild()
        ) {
          unsettledPaths.clear();
          unsettledUnknown = false;
          const examplesOnly =
            !snapshot.unknown &&
            snapshot.paths.size > 0 &&
            [...snapshot.paths].every((path) => path.endsWith('.example.svelte'));
          if (examplesOnly) {
            invalidateFixtureBundlesForExamples(snapshot.paths);
            invalidateThemeBuilderBundlesForExamples(snapshot.paths);
          } else invalidateDerivedBuilds();
          if (unsettledDocumentChange || staged) incrementDocumentGeneration();
          const retired = staged?.publish();
          unsettledDocumentChange = false;
          triggerReload(shellChanged || componentsChanged ? 'shell-reload' : 'reload');
          await retired;
        } else if (staged) {
          await staged.discard();
        }
      } catch (error) {
        console.error('[playground] Failed to refresh changed views:', error);
        if (
          revision === refresherRevision &&
          generation === getRebuildGeneration() &&
          !hasPendingRebuild()
        )
          reportRefreshError(error);
      }
    })();
    activeRefreshes.add(refresh);
    void refresh.finally(() => activeRefreshes.delete(refresh));
    settleRebuildDebounce?.();
    settleRebuildDebounce = null;
    rebuildDebouncePromise = null;
  }, 100);
}

/** Wait for pending invalidation, then return the settled rebuild generation. */
export async function waitForPendingRebuild(): Promise<number> {
  for (;;) {
    await rebuildDebouncePromise;
    await Promise.all(activeRefreshes);
    if (rebuildDebouncePromise === null && activeRefreshes.size === 0) {
      return getRebuildGeneration();
    }
  }
}

/**
 * Invalidate the cache entries affected by a change, sized to `scope`. This
 * is deliberately NOT a rebuild: the previous implementation eagerly
 * recompiled every sidebar component's page bundle (plus the shell) on every
 * single watched change, which meant one saved file could trigger ~161
 * concurrent `Bun.build()` calls — the actual cause of multi-gigabyte RSS
 * spikes and Bun segfaults during local dev.
 *
 * Clearing a cache Map is O(1); the actual compile is deferred entirely to
 * the existing per-route lazy build-and-cache fallback (`buildPageBundle`,
 * `buildShellBundle`, `buildFixtureBundle`) the next time a request actually needs
 * that artifact — the same mechanism already used today when a brand-new
 * component is added after server start, or an eager pre-build failed.
 *
 * Runs fully synchronously (no `await` between steps) so no request can ever
 * observe a half-invalidated cache — this is what makes it safe for route
 * handlers to read the cache maps directly with no additional coordination.
 */
export function invalidateCachesForChange(_scope: ChangeScope, preserveDocuments = false): void {
  // Bump first: a lazy build already in flight captured the OLD generation
  // and will skip publishing its entry-name pointer once it notices the
  // generation moved on (see `buildPageBundle` et al.), so it can't
  // republish a stale pointer after the clears below.
  incrementRebuildGeneration(preserveDocuments);

  // Component files may have been added, renamed, or removed — re-scan on
  // next request.
  if (refreshViews === null) {
    invalidateDiscoveryCache();
    clearManifestCaches();
    // `components.json` may have added a component or renamed an export.
    resetComponentExportNames();
  }
  if (refreshViews === null) resetPlaygroundStylesheetBuilds();
  if (refreshViews === null) invalidateDerivedBuilds();
}

function invalidateDerivedBuilds(): void {
  // Fixture builds are lazy (per-fixture) and were never part of the eager
  // sweep. Clear them unconditionally on every invalidation tier — rebuilding
  // one fixture on next request is cheap regardless of what changed.
  clearFixtureBundleCaches();
  // Also clear the in-flight dedup slot, not just the resolved-artifact
  // caches above. A build already in flight when this invalidation fires
  // keeps running (it'll skip publishing its entry pointer once it notices
  // the generation moved on — see `buildPageBundle` et al.), but if we left
  // its dedup entry in place, a request that arrives AFTER this invalidation
  // (e.g. the browser's reload in response to the SSE event below) would
  // find that stale in-flight promise and join it, serving pre-edit content
  // as if it were fresh. Clearing the slot here — before `triggerReload`
  // fires the event that causes the browser to re-request — guarantees any
  // post-invalidation request starts a genuinely new build instead.
  fixtureBuildPromiseByKey.clear();
  // The theme builder bundles import both the shell sources and the examples, so every
  // tier of change can affect them. Rebuilding is lazy, on the next request.
  invalidateThemeBuilderBundles();
}

/**
 * Classify a raw `fs.watch` filename reported for a component package's `src` tree, relative to
 * that `src`, into a {@link ChangeScope}, or `null` when the change should be ignored.
 *
 * `componentsDirectory` is where the package keeps its component directories, relative to `src`
 * (`components` for Cinder, `lib/components` for Chat and Editor). A component's examples sit in
 * `<componentsDirectory>/<name>/examples/`, and an edit to one of them can only ever affect that
 * one component's page bundle, so a `*.example.svelte` file is the precise `examples` scope
 * naming the component. A test file or dotfile there is ignored, as it never reaches a page; any
 * other file there, and every file elsewhere in the package, widens to the `components` scope, as
 * does a change with no filename, since its owner is unknown. A bare basename (reported by a
 * recursive watch on some platforms) names no component directory, so it falls to `components`
 * too instead of being taken for a component name.
 */
export function classifyPackageSourceChange(
  rawFilename: string | null | undefined,
  componentsDirectory: string,
): ChangeScope | null {
  if (!rawFilename) return { kind: 'components' };
  const segments = rawFilename.replaceAll('\\', '/').split('/');
  const prefix = componentsDirectory.replaceAll('\\', '/').split('/');
  const inExamples =
    segments.length > prefix.length + 2 &&
    prefix.every((segment, index) => segments[index] === segment) &&
    segments[prefix.length + 1] === 'examples';
  if (!inExamples) return { kind: 'components' };

  const name = segments[prefix.length]!;
  const withinExamples = segments.slice(prefix.length + 2);
  const fileName = withinExamples.at(-1)!;
  // Before the move the watcher ignored a path whose first segment (the component directory)
  // began with a dot; a dotfile inside a component's examples still widened to `components`.
  if (fileName.endsWith('.test.ts') || name.startsWith('.')) return null;
  return fileName.endsWith('.example.svelte')
    ? { kind: 'examples', names: new Set([name]) }
    : { kind: 'components' };
}

/**
 * Classify a raw `fs.watch` filename reported for the playground `src` tree
 * (component-page.svelte, render-shell.ts, the shell-app/ directory,
 * prepared-component-facts.ts, etc.) into a {@link ChangeScope}, or `null` when the change
 * should be ignored entirely.
 *
 * Excludes `.tmp-`-prefixed and dotfile paths (editor swap/lock files), `.test.ts`
 * files, and `*-mock.svelte`/`*-fixture.svelte` files (exist only to support
 * their sibling `.test.ts`, never reached by a real page render).
 *
 * Shell-source changes (paths under `shell-app/` or to `render-shell.ts`)
 * use the 'shell' scope so the SSE event is `shell-reload` instead of
 * `reload`. Everything else under playground src (component-page.svelte, and
 * genuine server-logic files like discover.ts) uses the
 * 'components' scope: for component-page.svelte that's the correct
 * footprint (it's embedded in every page bundle's generated entry, same as a
 * components-package change); for server-logic files it's redundant with
 * `bun --watch` restarting the whole process (see the `dev` script) but
 * harmless, since invalidation is now an O(1) Map-clear rather than a
 * rebuild.
 */
export function classifyPlaygroundSrcChange(rawFilename: string): ChangeScope | null {
  // Normalized before any prefix check: a Windows watcher reports `shell-app\shell.svelte`.
  const normalizedFilename = rawFilename.replaceAll('\\', '/');
  if (
    normalizedFilename.startsWith('.tmp-') ||
    normalizedFilename.endsWith('.test.ts') ||
    normalizedFilename.startsWith('.') ||
    /(-mock|-fixture)\.svelte$/.test(normalizedFilename)
  ) {
    return null;
  }
  const isShellChange =
    normalizedFilename.startsWith('shell-app/') || normalizedFilename === 'render-shell.ts';
  return isShellChange ? { kind: 'shell' } : { kind: 'components' };
}

/**
 * Watch the metadata files `metadataPaths` name and call `onChange` when one of them changes.
 *
 * Each file is watched through its directory, never directly. A watch on a file follows the inode
 * it was opened on, so a tool that saves by writing a temporary file and renaming it over the
 * original leaves that watcher attached to the replaced inode: under Node on macOS a file watch
 * reported the first such save and none after it, and a Linux inotify watch on the file behaves the
 * same way. (Bun 1.4.2 on macOS follows the path and does not reproduce it.) A watch on the
 * containing directory sees every rename, whichever inode now sits behind the name. A directory
 * that holds several of the files is watched once, and its events are filtered by file name,
 * because the directories involved hold unrelated files (the mirror's other maps, a package's
 * README and tests) whose changes affect no page. An event that carries no filename widens the
 * invalidation instead of being dropped, as every other watcher here does.
 *
 * Closes the watchers it created and rethrows if one cannot be created.
 */
export function watchMetadataFiles(
  watchPath: typeof watch,
  metadataPaths: readonly string[],
  onChange: (path?: string) => void,
): FSWatcher[] {
  const namesByDirectory = new Map<string, Set<string>>();
  for (const metadataPath of metadataPaths) {
    const directory = dirname(metadataPath);
    const names = namesByDirectory.get(directory) ?? new Set<string>();
    names.add(posix.basename(metadataPath.replaceAll('\\', '/')));
    namesByDirectory.set(directory, names);
  }

  const created: FSWatcher[] = [];
  try {
    for (const [directory, names] of namesByDirectory) {
      if (!existsSync(directory)) continue;
      created.push(
        watchPath(directory, (_event, filename) => {
          // Normalized before the comparison: a Windows watcher reports `.\package.json`, and a
          // backend that reports a nested path (`src/package.json`) is not reporting this file.
          if (!filename || names.has(posix.normalize(filename.replaceAll('\\', '/')))) {
            onChange(filename ? resolve(directory, filename.replaceAll('\\', '/')) : undefined);
          }
        }),
      );
    }
  } catch (error) {
    for (const watcher of created) watcher.close();
    throw error;
  }
  return created;
}

/**
 * Start watching the components, examples, and playground source trees and
 * route every change through `scheduleRebuild`. The scheduler debounces
 * bursts and the generation-token state machine guarantees publish atomicity.
 */
export function startWatcher(watchPath: typeof watch = watch): FSWatcher[] {
  const created: FSWatcher[] = [];
  let sourceWatchers: FSWatcher[] = [];

  function refreshSourceWatchers(): void {
    const next: FSWatcher[] = [];
    try {
      // Components tree: source or shared-utility changes can affect any page
      // bundle (see the `ChangeScope` doc comment for the verified
      // cross-component-import / shared-utility fan-out), so this always uses
      // the 'components' scope — which ALSO marks the shell stale (shell-app
      // UI imports the full component barrel; see `ChangeScope`'s doc comment).
      //
      // A component's examples sit in that tree (`<component>/examples/`), so an edit to one
      // classifies as the precise `examples` scope instead (see `classifyPackageSourceChange`).
      // A source's components sit in its own package's `src` and, for Cinder, in the `src` of each
      // family dependency core's manifest lists a component from: watch each of those trees. Its
      // examples sit beside the components or, for Cinder, in the examples workspace's `src`.
      for (const componentSource of componentSources()) {
        const ownSource = join(componentSource.packageRoot, 'src');
        const watched = new Map<string, string>();
        const roots = new Set([
          ...componentSource.componentRoots(),
          ...componentSource.exampleRoots(),
        ]);
        for (const root of roots) {
          const insideOwn = !relative(ownSource, root).startsWith('..');
          const srcPath = insideOwn ? ownSource : dirname(root);
          watched.set(srcPath, insideOwn ? relative(ownSource, root) : basename(root));
        }
        for (const [srcPath, componentsDirectory] of watched) {
          next.push(
            watchPath(srcPath, { recursive: true }, (_event, filename) => {
              const scope = classifyPackageSourceChange(filename, componentsDirectory);
              if (scope) scheduleRebuild(scope, filename ? resolve(srcPath, filename) : undefined);
            }),
          );
        }
      }
    } catch (error) {
      for (const watcher of next) watcher.close();
      throw error;
    }
    for (const watcher of sourceWatchers) {
      watcher.close();
      const index = created.indexOf(watcher);
      if (index !== -1) created.splice(index, 1);
    }
    sourceWatchers = next;
    created.push(...next);
  }

  try {
    refreshSourceWatchers();

    // Markdown is a transitive dependency of the shell and page bundles, but
    // it is not one of the published component sources. Watch its source tree
    // explicitly so a successful dependency rebuild invalidates cached
    // artifacts instead of leaving stale renderer bytes in memory.
    const markdownSourcePath = join(REPOSITORY_ROOT, 'packages', 'markdown', 'src');
    if (existsSync(markdownSourcePath)) {
      created.push(
        watchPath(markdownSourcePath, { recursive: true }, (_event, filename) => {
          scheduleRebuild(
            { kind: 'components' },
            filename ? resolve(markdownSourcePath, filename) : undefined,
          );
        }),
      );
    }

    if (existsSync(tokenSources)) {
      created.push(
        watchPath(tokenSources, { recursive: true }, (_event, filename) => {
          const path = filename ? resolve(tokenSources, filename) : undefined;
          if (path === undefined || isTokenSource(path))
            scheduleRebuild({ kind: 'components' }, path);
        }),
      );
    }
    const archetypes = archetypesRoot();
    if (existsSync(archetypes)) {
      created.push(
        watchPath(archetypes, { recursive: true }, (_event, filename) => {
          const path = filename ? resolve(archetypes, filename) : undefined;
          if (path === undefined || path.endsWith('.html'))
            scheduleRebuild({ kind: 'components' }, path);
        }),
      );
    }

    // The metadata files that change what every page shows, none of them under a watched source
    // tree: a package's `package.json` and `components.json` (its component inventory and export
    // names). A change to any of them would
    // otherwise leave open pages stale until a restart. See `watchMetadataFiles` for why they are
    // watched through their directories.
    created.push(
      ...watchMetadataFiles(
        watchPath,
        [
          ...componentSources().flatMap((componentSource) => [
            join(componentSource.packageRoot, 'package.json'),
            componentSource.manifestPath,
          ]),
          ...guidanceFiles(),
          decisionsPath,
        ],
        (path) => {
          if (path === undefined || path.endsWith('/package.json')) {
            try {
              refreshSourceWatchers();
            } catch (error) {
              reportRefreshError(error);
            }
          }
          scheduleRebuild({ kind: 'components' }, path);
        },
      ),
    );

    const playgroundSrcPath = join(PLAYGROUND_ROOT, 'src');
    created.push(
      watchPath(playgroundSrcPath, { recursive: true }, (_event, filename) => {
        // Without a filename the change cannot be classified, and `components` is the widest
        // scope that is not specific to the shell, so use it instead of dropping the event.
        if (!filename) {
          scheduleRebuild({ kind: 'components' });
          return;
        }
        const scope = classifyPlaygroundSrcChange(filename);
        if (scope) scheduleRebuild(scope, resolve(playgroundSrcPath, filename));
      }),
    );
  } catch (error) {
    // Close any watchers already created before rethrowing.
    for (const watcher of created) {
      watcher.close();
    }
    throw error;
  }

  return created;
}
