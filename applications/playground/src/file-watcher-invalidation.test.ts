import { afterAll, describe, expect, it, spyOn } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';

import {
  componentExportNameFor,
  componentSources,
  type ComponentSource,
} from './component-sources.ts';
import {
  classifyPackageSourceChange,
  invalidateCachesForChange,
  isDecisionsSource,
  isGuidanceSource,
  isTokenSource,
  scheduleRebuild,
  seedTypeSourceSnapshots,
  setExampleMetadataCheck,
  setViewRefresher,
  startWatcher,
  waitForPendingRebuild,
} from './file-watcher.ts';
import { REPOSITORY_ROOT } from './playground-paths.ts';
import { getDocumentGeneration, getRebuildGeneration } from './rebuild-generation.ts';
import { sseClients } from './sse-broadcast.ts';
import { useSyntheticSources } from './synthetic-component-sources.test-support.ts';

// The watcher watches the packages the playground documents, so these cases run it over the three
// synthetic sources (COR-2086): a core with a family dependency, and a Chat- and an Editor-shaped
// package. The sources are in force before any case below is defined, because the
// `classifyPackageSourceChange` cases are generated from them.
const { synthetic, restore } = await useSyntheticSources();
afterAll(() => restore());
const documentedSources = componentSources();

describe('invalidateCachesForChange', () => {
  it('keeps documents for a proven metadata-only edit and rebuilds for executable references', async () => {
    const path = join(synthetic.editor.packageRoot, 'watcher.example.svelte');
    const source = `<script module>export const title = 'Old'; export const description = 'Description';</script><p>Hello</p>`;
    const builds: boolean[] = [];
    setExampleMetadataCheck((_path, current) => current === source.replace('Old', 'New'));
    setViewRefresher(async (_change, _generation, requiresBuild) => {
      builds.push(requiresBuild);
    });
    try {
      writeFileSync(path, source);
      writeFileSync(path, source.replace('Old', 'New'));
      scheduleRebuild({ kind: 'examples', names: new Set(['alpha']) }, path);
      await waitForPendingRebuild();
      writeFileSync(path, source.replace('<p>Hello</p>', '<p>{title}</p>'));
      scheduleRebuild({ kind: 'examples', names: new Set(['alpha']) }, path);
      await waitForPendingRebuild();
      expect(builds).toEqual([false, true]);
    } finally {
      setViewRefresher(null);
      setExampleMetadataCheck(undefined);
      rmSync(path, { force: true });
    }
  });
  it('recognizes token, guidance and decision inputs without treating generated output as input', () => {
    expect(
      isTokenSource(join(REPOSITORY_ROOT, 'components/tokens/src/tokens/sets/colors.tokens.json')),
    ).toBe(true);
    expect(
      isTokenSource(join(REPOSITORY_ROOT, 'components/tokens/src/tokens/registry.generated.json')),
    ).toBe(false);
    expect(
      isGuidanceSource(
        join(synthetic.cinder.packageRoot, 'scripts/design-system/assets/brand-book.md'),
      ),
    ).toBe(true);
    expect(
      isGuidanceSource(
        join(synthetic.cinder.packageRoot, 'scripts/design-system/assets/archetypes/browse.html'),
      ),
    ).toBe(true);
    expect(isDecisionsSource(join(REPOSITORY_ROOT, 'components/ui.decisions.json'))).toBe(true);
  });
  it('preserves document builds only when the emitted runtime code is unchanged', async () => {
    const path = join(synthetic.editor.packageRoot, 'watcher-types-fixture.types.ts');
    try {
      writeFileSync(path, 'export const value = 1; export type Label = string;');
      seedTypeSourceSnapshots([path]);
      writeFileSync(path, 'export const value = 1; export type Label = number;');
      const initial = getDocumentGeneration();
      scheduleRebuild({ kind: 'components' }, path);
      await waitForPendingRebuild();
      expect(getDocumentGeneration()).toBe(initial);

      writeFileSync(path, 'export type Label = number;');
      scheduleRebuild({ kind: 'components' }, path);
      await waitForPendingRebuild();
      expect(getDocumentGeneration()).toBe(initial + 1);

      scheduleRebuild({ kind: 'components' }, path);
      scheduleRebuild({ kind: 'components' }, join(synthetic.editor.packageRoot, 'view.svelte'));
      await waitForPendingRebuild();
      expect(getDocumentGeneration()).toBe(initial + 2);

      scheduleRebuild({ kind: 'components' }, path);
      scheduleRebuild({ kind: 'components' });
      await waitForPendingRebuild();
      expect(getDocumentGeneration()).toBe(initial + 3);
    } finally {
      rmSync(path, { force: true });
      seedTypeSourceSnapshots([]);
    }
  });
  // A watched `components.json` edit adds a component or renames an export. If the
  // export names read before the edit survived the invalidation, the next page
  // bundle would write a shim for an export that no longer exists, or fail to find
  // the new component, until the whole dev server restarted.
  it('makes the next page bundle read a changed components.json again', () => {
    const directory = mkdtempSync(join(tmpdir(), 'file-watcher-export-names-'));
    try {
      const manifestPath = join(directory, 'components.json');
      const write = (exportName: string) =>
        writeFileSync(manifestPath, JSON.stringify({ components: [{ id: 'alpha', exportName }] }));
      const source: ComponentSource = {
        ...synthetic.editor,
        id: 'file-watcher-export-names-fixture',
        manifestPath,
      };

      write('Alpha');
      expect(componentExportNameFor(source, 'alpha')).toBe('Alpha');
      write('Beta');

      invalidateCachesForChange({ kind: 'components' });

      expect(componentExportNameFor(source, 'alpha')).toBe('Beta');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe('classifyPackageSourceChange', () => {
  // The same relative path `startWatcher` derives for each package it watches.
  const componentsDirectories = documentedSources.map((source) =>
    relative(join(source.packageRoot, 'src'), source.componentsRoot).replaceAll('\\', '/'),
  );

  it('watches a package whose component directories are not directly under src', () => {
    expect(componentsDirectories).toContain('lib/components');
  });

  for (const directory of componentsDirectories) {
    describe(directory, () => {
      const examples = (path: string) => classifyPackageSourceChange(path, directory);

      it('scopes an example edit to the one component that owns it', () => {
        expect(examples(`${directory}/button/examples/basic.example.svelte`)).toEqual({
          kind: 'examples',
          names: new Set(['button']),
        });
        expect(
          examples(`${directory.replaceAll('/', '\\')}\\button\\examples\\basic.example.svelte`),
        ).toEqual({ kind: 'examples', names: new Set(['button']) });
      });

      it('ignores an example directory test file, which never reaches a page', () => {
        expect(examples(`${directory}/image/examples/basic.example.test.ts`)).toBeNull();
      });

      it('widens a dotfile inside an example directory to every page, as it did before the move', () => {
        expect(examples(`${directory}/image/examples/.DS_Store`)).toEqual({ kind: 'components' });
      });

      it('widens to every page for a file the examples scope cannot name', () => {
        expect(examples(`${directory}/button/button.svelte`)).toEqual({ kind: 'components' });
        expect(examples(`${directory}/button/examples/notes.md`)).toEqual({ kind: 'components' });
        expect(examples(`${directory}/button/examples`)).toEqual({ kind: 'components' });
        expect(examples('basic.example.svelte')).toEqual({ kind: 'components' });
        expect(examples('utilities/examples/basic.example.svelte')).toEqual({
          kind: 'components',
        });
        expect(classifyPackageSourceChange(null, directory)).toEqual({ kind: 'components' });
      });
    });
  }
});

describe('startWatcher with watch events that carry no filename', () => {
  // Some filesystems and watch backends deliver an `fs.watch` event without a filename. The
  // component, markdown, examples, and playground-source trees each already say how far a change
  // there reaches, so a missing name must widen the invalidation, never drop the event.
  type WatchCallback = (event: string, filename: string | null) => void;

  it('watches token, guidance and decision sources and keeps their paths in one batch', async () => {
    const callbacks = new Map<string, WatchCallback>();
    const watchers = startWatcher(((path: string, ...rest: unknown[]) => {
      callbacks.set(path, rest.find((argument) => typeof argument === 'function') as WatchCallback);
      return { close() {} };
    }) as unknown as Parameters<typeof startWatcher>[0]);
    let paths: ReadonlySet<string> | undefined;
    setViewRefresher(async (change) => {
      paths = change.paths;
    });
    try {
      const tokens = join(REPOSITORY_ROOT, 'components/tokens/src/tokens');
      const core = synthetic.cinder.packageRoot;
      const components = join(REPOSITORY_ROOT, 'components');
      callbacks.get(tokens)!('change', 'sets/colors.tokens.json');
      callbacks.get(core)!('change', 'README.md');
      callbacks.get(components)!('change', 'ui.decisions.json');
      await waitForPendingRebuild();
      expect(paths).toEqual(
        new Set([
          join(tokens, 'sets/colors.tokens.json'),
          join(core, 'README.md'),
          join(components, 'ui.decisions.json'),
        ]),
      );
    } finally {
      setViewRefresher(null);
      for (const watcher of watchers) watcher.close();
    }
  });

  it('rebinds source watchers when a family joins or leaves core dependencies', async () => {
    const watched: Array<{ path: string; callback: WatchCallback; closed: boolean }> = [];
    const watchers = startWatcher(((path: string, ...rest: unknown[]) => {
      const callback = rest.find((argument) => typeof argument === 'function') as WatchCallback;
      const entry = { path, callback, closed: false };
      watched.push(entry);
      return {
        close() {
          entry.closed = true;
        },
      };
    }) as unknown as Parameters<typeof startWatcher>[0]);
    const packagePath = join(synthetic.cinder.packageRoot, 'package.json');
    const original = readFileSync(packagePath, 'utf8');
    const family = join(dirname(synthetic.cinder.packageRoot), 'watcher-family');
    const source = join(family, 'src');
    const callback = watched.find((entry) => entry.path === synthetic.cinder.packageRoot)!.callback;
    try {
      mkdirSync(join(source, 'components'), { recursive: true });
      writeFileSync(
        join(family, 'package.json'),
        JSON.stringify({ name: '@lostgradient/watcher-family' }),
      );
      const manifest = JSON.parse(original);
      manifest.dependencies['@lostgradient/watcher-family'] = 'workspace:*';
      writeFileSync(packagePath, JSON.stringify(manifest));
      callback('change', 'package.json');
      await waitForPendingRebuild();
      expect(watched.some((entry) => entry.path === source && !entry.closed)).toBe(true);
      writeFileSync(packagePath, original);
      callback('change', 'package.json');
      await waitForPendingRebuild();
      expect(watched.some((entry) => entry.path === source && !entry.closed)).toBe(false);
    } finally {
      writeFileSync(packagePath, original);
      rmSync(family, { recursive: true, force: true });
      for (const watcher of watchers) watcher.close();
    }
  });

  it('discards an older staged document and publishes only the newest one', async () => {
    let release!: () => void;
    let started!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const firstFinished = new Promise<void>((resolve) => {
      release = resolve;
    });
    const published: number[] = [];
    const discarded: number[] = [];
    let calls = 0;
    setViewRefresher(async (_change, _generation, requiresBuild) => {
      expect(requiresBuild).toBe(true);
      const call = ++calls;
      if (call === 1) {
        started();
        await firstFinished;
      }
      return {
        publish: () => {
          published.push(call);
          return undefined;
        },
        discard: async () => {
          discarded.push(call);
        },
      };
    });
    try {
      scheduleRebuild({ kind: 'components' }, join(synthetic.editor.packageRoot, 'first.svelte'));
      await firstStarted;
      scheduleRebuild({ kind: 'components' }, join(synthetic.editor.packageRoot, 'second.svelte'));
      release();
      await waitForPendingRebuild();
      expect(discarded).toEqual([1]);
      expect(published).toEqual([2]);
    } finally {
      setViewRefresher(null);
    }
  });

  it('reports a failed refresh and reloads when a valid edit repairs it', async () => {
    let controller!: ReadableStreamDefaultController<string>;
    const events = new ReadableStream<string>({
      start(stream) {
        controller = stream;
        sseClients.add(controller);
      },
    }).getReader();
    const consoleError = spyOn(console, 'error').mockImplementation(() => {});
    let fail = true;
    setViewRefresher(async () => {
      if (fail) throw new Error('invalid metadata');
    });
    try {
      const documentGeneration = getDocumentGeneration();
      scheduleRebuild({ kind: 'components' }, join(synthetic.editor.packageRoot, 'first.ts'));
      await waitForPendingRebuild();
      const failure = await events.read();
      expect(failure.value).toBe('event: refresh-error\ndata: "invalid metadata"\n\n');
      expect(getDocumentGeneration()).toBe(documentGeneration);
      fail = false;
      scheduleRebuild({ kind: 'components' }, join(synthetic.editor.packageRoot, 'first.ts'));
      await waitForPendingRebuild();
      const reload = await events.read();
      expect(reload.value).toBe('event: shell-reload\ndata: {}\n\n');
      expect(getDocumentGeneration()).toBe(documentGeneration + 1);
    } finally {
      setViewRefresher(null);
      sseClients.delete(controller);
      consoleError.mockRestore();
      await events.cancel();
    }
  });

  it('carries unsettled paths into a newer refresh', async () => {
    let release!: () => void;
    let started!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const firstFinished = new Promise<void>((resolve) => {
      release = resolve;
    });
    const batches: ReadonlySet<string>[] = [];
    setViewRefresher(async (change) => {
      batches.push(change.paths);
      if (batches.length === 1) {
        started();
        await firstFinished;
      }
    });
    scheduleRebuild({ kind: 'components' }, join(synthetic.editor.packageRoot, 'first.ts'));
    await firstStarted;
    scheduleRebuild({ kind: 'components' }, join(synthetic.editor.packageRoot, 'second.ts'));
    release();
    await waitForPendingRebuild();
    expect(batches).toHaveLength(2);
    expect(batches[1]).toEqual(
      new Set([
        join(synthetic.editor.packageRoot, 'first.ts'),
        join(synthetic.editor.packageRoot, 'second.ts'),
      ]),
    );
    setViewRefresher(null);
  });

  it('retains distinct component and example paths across overlapping saves', async () => {
    let paths: ReadonlySet<string> | undefined;
    setViewRefresher(async (change) => {
      paths = change.paths;
    });
    const watched: { path: string; callback: WatchCallback }[] = [];
    startWatcher(((path: string, ...rest: unknown[]) => {
      const callback = rest.find((argument) => typeof argument === 'function') as WatchCallback;
      watched.push({ path, callback });
      return { close() {} };
    }) as unknown as Parameters<typeof startWatcher>[0]);
    const root = synthetic.editor.componentsRoot;
    const entry = watched.find(({ path }) => !relative(path, root).startsWith('..'))!;
    const component = join(relative(entry.path, root), 'button', 'button.svelte');
    const example = join(relative(entry.path, root), 'button', 'examples', 'basic.example.svelte');
    const before = await waitForPendingRebuild();
    entry.callback('change', component);
    entry.callback('change', example);
    entry.callback('rename', component);
    expect(await waitForPendingRebuild()).toBe(before + 1);
    expect(paths).toEqual(new Set([join(entry.path, component), join(entry.path, example)]));
    setViewRefresher(null);
  });

  function registerFakeWatchers(): { callbacks: WatchCallback[] } {
    const callbacks: WatchCallback[] = [];
    const fakeWatch = ((_path: string, ...rest: unknown[]) => {
      const callback = rest.find((argument) => typeof argument === 'function') as
        WatchCallback | undefined;
      if (callback !== undefined) callbacks.push(callback);
      return { close() {} };
    }) as unknown as Parameters<typeof startWatcher>[0];
    startWatcher(fakeWatch);
    return { callbacks };
  }

  it("watches the tree that holds each source's examples, scoping an example edit to its component", async () => {
    const watched: { path: string; callback: WatchCallback }[] = [];
    startWatcher(((path: string, ...rest: unknown[]) => {
      const callback = rest.find((argument) => typeof argument === 'function') as WatchCallback;
      watched.push({ path, callback });
      return { close() {} };
    }) as unknown as Parameters<typeof startWatcher>[0]);
    for (const source of componentSources()) {
      for (const root of source.exampleRoots()) {
        const entry = watched.find(({ path }) => !relative(path, root).startsWith('..'));
        expect(entry, root).toBeDefined();
        const before = await waitForPendingRebuild();
        entry?.callback(
          'change',
          join(relative(entry.path, root), 'button', 'examples', 'basic.example.svelte'),
        );
        expect(await waitForPendingRebuild()).toBeGreaterThan(before);
      }
    }
  });

  it('invalidates when any watched tree reports a change without naming the file', async () => {
    const { callbacks } = registerFakeWatchers();
    let unknown = false;
    let tokenChanged = false;
    setViewRefresher(async (change) => {
      unknown = change.unknown;
      tokenChanged = change.tokenChanged;
    });
    expect(callbacks.length).toBeGreaterThan(0);

    for (const callback of callbacks.slice()) {
      const before = await waitForPendingRebuild();
      callback('change', null);
      const after = await waitForPendingRebuild();
      expect(after).toBeGreaterThan(before);
      expect(getRebuildGeneration()).toBe(after);
      expect(unknown).toBe(true);
      expect(tokenChanged).toBe(true);
    }
    setViewRefresher(null);
  });
});

describe('startWatcher and the metadata files that change what every page shows', () => {
  type WatchCallback = (event: string, filename: string | null) => void;

  /** Start the watcher over a fake `watch` and record every path it asked to watch. */
  function startWithFakeWatch(): {
    watchedPaths: string[];
    callbackByPath: Map<string, WatchCallback>;
  } {
    const watchedPaths: string[] = [];
    const callbackByPath = new Map<string, WatchCallback>();
    const fakeWatch = ((path: string, ...rest: unknown[]) => {
      watchedPaths.push(path);
      const callback = rest.find((argument) => typeof argument === 'function') as
        WatchCallback | undefined;
      if (callback !== undefined) callbackByPath.set(path, callback);
      return { close() {} };
    }) as unknown as Parameters<typeof startWatcher>[0];
    startWatcher(fakeWatch);
    return { watchedPaths, callbackByPath };
  }

  /** Report an event to a watcher and say whether it invalidated the caches. */
  async function invalidates(
    callback: WatchCallback,
    event: string,
    filename: string | null,
  ): Promise<boolean> {
    const before = await waitForPendingRebuild();
    callback(event, filename);
    const after = await waitForPendingRebuild();
    return after > before;
  }

  const metadataFiles = documentedSources.flatMap((source) => [
    { label: `${source.id}'s package.json`, path: join(source.packageRoot, 'package.json') },
    { label: `${source.id}'s components.json`, path: source.manifestPath },
  ]);

  // A tool that saves one of these files by writing a temporary file and renaming it over the
  // original leaves a watch on the file attached to the replaced inode (measured under Node on
  // macOS, where a file watch reported the first save and none after it), so every later save goes
  // unnoticed until the server restarts. A watch on the containing directory sees the rename
  // whichever inode now sits behind the name.
  it('watches each metadata file through its directory and never the file itself', () => {
    const { watchedPaths } = startWithFakeWatch();

    for (const { label, path } of metadataFiles) {
      expect(watchedPaths, `${label} is watched as a file`).not.toContain(path);
      expect(watchedPaths, `the directory of ${label} is not watched`).toContain(dirname(path));
    }
  });

  it('watches a directory that holds several metadata files once', () => {
    const { watchedPaths } = startWithFakeWatch();

    for (const source of documentedSources) {
      expect(watchedPaths.filter((path) => path === source.packageRoot)).toHaveLength(1);
    }
  });

  it('invalidates when a component package replaces its package.json or components.json', async () => {
    const { callbackByPath } = startWithFakeWatch();

    for (const source of documentedSources) {
      const onPackageRootChange = callbackByPath.get(source.packageRoot);
      expect(onPackageRootChange, `${source.id}'s package root is not watched`).toBeDefined();
      expect(await invalidates(onPackageRootChange!, 'rename', 'package.json')).toBe(true);
      // The manifest is the `metadata` task's `.metadata/components.json`, watched through its
      // own directory.
      const onManifestChange = callbackByPath.get(dirname(source.manifestPath));
      expect(onManifestChange, `${source.id}'s manifest directory is not watched`).toBeDefined();
      expect(await invalidates(onManifestChange!, 'rename', basename(source.manifestPath))).toBe(
        true,
      );
    }
  });

  it('watches only the core README for guidance and ignores unrelated package files', async () => {
    const { callbackByPath } = startWithFakeWatch();

    for (const source of documentedSources) {
      const onPackageRootChange = callbackByPath.get(source.packageRoot);
      expect(await invalidates(onPackageRootChange!, 'change', 'README.md')).toBe(
        source.packageRoot === synthetic.cinder.packageRoot,
      );
      expect(await invalidates(onPackageRootChange!, 'change', 'CHANGELOG.md')).toBe(false);
      expect(await invalidates(onPackageRootChange!, 'rename', '.tmp-package.json')).toBe(false);
    }
  });

  it('ignores a file of the same name that a backend reports from a nested directory', async () => {
    const { callbackByPath } = startWithFakeWatch();

    for (const source of documentedSources) {
      const onPackageRootChange = callbackByPath.get(source.packageRoot);
      expect(await invalidates(onPackageRootChange!, 'change', 'src/package.json')).toBe(false);
    }
  });

  it('matches a metadata file named with the separators a Windows watcher reports', async () => {
    const { callbackByPath } = startWithFakeWatch();
    for (const source of documentedSources) {
      const onPackageRootChange = callbackByPath.get(source.packageRoot);
      expect(await invalidates(onPackageRootChange!, 'change', '.\\package.json')).toBe(true);
    }
  });
});
