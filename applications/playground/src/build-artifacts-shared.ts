import type { BuildArtifact } from 'bun';
import { existsSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';

import { createSveltePlugin } from '@lostgradient/velveteen/compiler';

import { readEnvironmentConfiguration } from './environment-configuration.ts';
import { generatedFilesPlugin, liveGeneratedFiles } from './manifest-cache.ts';
import { repositoryRelativePath } from './playground-paths.ts';

export const FIXTURE_BUNDLE_PUBLIC_PATH = '/fixture-bundle/';

/**
 * Barrel packages whose root re-exports a playground build follows only as far
 * as the names it imports. Shared by the client families below and the SSR
 * renderer's server builds, so neither side walks Cinder's full Shiki registry
 * unless a page imports it (only `<Chat>` does).
 */
export const PLAYGROUND_IMPORT_OPTIMIZATION = ['@lostgradient/cinder'];

export const SHARED_BUILD_OPTIONS = {
  plugins: [
    generatedFilesPlugin(liveGeneratedFiles),
    createSveltePlugin({
      css: 'injected',
      development: readEnvironmentConfiguration().nodeEnv !== 'production',
      hmr: false,
      filename: repositoryRelativePath,
    }),
  ],
  // Follow only the `@lostgradient/cinder` root exports a page actually
  // imports. Without it, every page bundle walks every module the root
  // re-exports, including `fullShikiHighlighter`'s `shiki/langs` and
  // `shiki/themes` lookup tables: 249 grammar imports resolved per build even
  // though tree-shaking emits none of them, which is the walk that took the
  // eager pre-build to 18 GB resident (CIN-523). See `PLAYGROUND_IMPORT_OPTIMIZATION`.
  optimizeImports: PLAYGROUND_IMPORT_OPTIMIZATION,
  target: 'browser',
  format: 'esm',
  // The workspace component packages (`@lostgradient/cinder`, `chat`, `editor`)
  // and `@lostgradient/markdown` each declare one `"."` export that points at
  // `./src/index.ts`, so they resolve to source under any condition set and
  // `svelte` is only needed for dependencies that publish a `svelte` condition.
  // The page bundles themselves are browser bundles, so we use `browser` and
  // avoid the `bun` condition: a dependency such as
  // `@lostgradient/environmentalist` maps `bun` to its Node build, which does
  // not belong in a browser bundle.
  conditions: ['browser', 'svelte'],
  splitting: true,
  naming: {
    entry: '[name]-[hash].js',
    // Use a distinct prefix for shared chunks so they cannot collide with
    // the entry's `[name]` template. Some Bun builds on Linux emit shared
    // chunks where `[name]` resolves to the entry basename (e.g.
    // `page-code-block`), and when multiple such chunks exist in one build
    // they share the entry's name and race to the same output path. A
    // distinct `chunk-` prefix sidesteps this entirely while keeping chunks
    // in the flat top-level layout (a `chunks/` subdir triggers a separate
    // Bun publicPath quirk where the subdir is stripped from peer-chunk
    // import URLs).
    chunk: 'chunk-[hash].js',
    asset: '[name]-[hash][ext]',
  },
} as const satisfies Omit<Parameters<typeof Bun.build>[0], 'entrypoints' | 'publicPath'>;

export const fixtureArtifactByPath = new Map<string, string>();
export const fixtureBuildPromiseByKey = new Map<string, Promise<string | null>>();
const UNKNOWN_BUILD_INPUT = '\0unknown-build-input';

/** Record both the build's paths and their real paths for workspace symlinks. */
export function buildInputPaths(metadata: Bun.BuildMetafile): Set<string> {
  const result = new Set<string>();
  for (const input of Object.keys(metadata.inputs)) {
    const path = resolve(input);
    result.add(path);
    if (existsSync(path)) {
      try {
        result.add(realpathSync(path));
      } catch {
        result.add(UNKNOWN_BUILD_INPUT);
      }
    }
  }
  return result;
}

/** Missing files widen invalidation because their former symlink target is no longer knowable. */
export function buildInputsAffected(
  inputs: ReadonlySet<string>,
  paths: ReadonlySet<string>,
): boolean {
  if (inputs.has(UNKNOWN_BUILD_INPUT)) return true;
  for (const input of paths) {
    const path = resolve(input);
    if (!existsSync(path) || inputs.has(path)) return true;
    try {
      if (inputs.has(realpathSync(path))) return true;
    } catch {
      return true;
    }
  }
  return false;
}

export type BuildGcCoordinator = {
  build<T>(task: () => Promise<T>): Promise<T>;
  collectGarbage(force: boolean): void;
};

/**
 * Coordinate compiler-graph lifetimes for the whole playground process.
 * Bun permits build calls to overlap, but forced GC must only run after the
 * last graph has settled. A pending collection is therefore drained by the
 * final build completion rather than racing whichever caller requested it.
 */
export function createBuildGcCoordinator(
  collect: (force: boolean) => void = (force) => Bun.gc?.(force),
): BuildGcCoordinator {
  let activeBuilds = 0;
  let requestedForce: boolean | null = null;

  const collectGarbage = (force: boolean): void => {
    requestedForce = requestedForce === null ? force : requestedForce || force;
    if (activeBuilds !== 0) return;
    const forceCollection = requestedForce;
    requestedForce = null;
    if (forceCollection !== null) collect(forceCollection);
  };

  return {
    async build<T>(task: () => Promise<T>): Promise<T> {
      activeBuilds += 1;
      try {
        return await task();
      } finally {
        activeBuilds -= 1;
        if (activeBuilds === 0 && requestedForce !== null) collectGarbage(requestedForce);
      }
    },
    collectGarbage,
  };
}

const buildGcCoordinator = createBuildGcCoordinator();

export function coordinatedBuild<T>(task: () => Promise<T>): Promise<T> {
  return buildGcCoordinator.build(task);
}

/** Join the messages of a failed `Bun.build` into one block for an error. */
export function formatBuildLogs(logs: readonly { message: string }[]): string {
  return logs.map(({ message }) => message).join('\n');
}

function collectCoordinatedGarbage(force = true): void {
  buildGcCoordinator.collectGarbage(force);
}

export function createSettledBuildCollector(
  interval: number,
  collectGarbage: (force: boolean) => void = collectCoordinatedGarbage,
): () => () => void {
  let activeBuilds = 0;
  let completedSinceCollection = 0;

  return () => {
    activeBuilds += 1;
    let settled = false;
    return () => {
      if (settled) return;
      settled = true;
      activeBuilds -= 1;
      completedSinceCollection += 1;
      if (activeBuilds === 0 && completedSinceCollection >= interval) {
        completedSinceCollection = 0;
        collectGarbage(true);
      }
    };
  };
}

/**
 * Normalize an artifact path returned by Bun.build to the relative form we
 * use as a cache key.
 *
 * When `outdir` is omitted, Bun returns paths as either basenames
 * (`page-chat.js`) or with the `chunk` template prefix
 * (`chunks/foo-ab12.js`). Older or different Bun versions may prefix with
 * `./` (or `.\\` on Windows). We:
 *
 *   1. Strip a leading `./` or `.\\` so cache keys don't carry a redundant
 *      relative-path prefix.
 *   2. Normalize backslashes to forward slashes — Bun on Windows can emit
 *      `dir\\file.js`, but URL paths and our regex routes use `/`.
 */
export function artifactRelativePath(path: string): string {
  return path.replace(/^\.[\\/]/, '').replaceAll('\\', '/');
}

/** Collect the fixture entry and the chunks it imports before publishing them. */
export async function collectBuildArtifacts(
  outputs: BuildArtifact[],
): Promise<{ entryPath: string; entryCode: string; artifacts: Map<string, string> } | null> {
  const artifacts = new Map<string, string>();
  let entryCode: string | null = null;
  let entryPath: string | null = null;
  for (const output of outputs) {
    const path = artifactRelativePath(output.path);
    const code = await output.text();
    artifacts.set(path, code);
    if (output.kind === 'entry-point') {
      entryCode = code;
      entryPath = path;
    }
  }
  if (entryPath === null || entryCode === null) return null;
  return { entryPath, entryCode, artifacts };
}
