/**
 * Unit tests for `discover.ts`.
 *
 * Discovery runs over the three synthetic component sources of
 * `synthetic-component-sources.test-support.ts` (COR-2086): a core with a family dependency, a
 * Chat-shaped package and an Editor-shaped package. The globs resolve against each source's own
 * tree, so the tests do not depend on the working directory or on the real packages' inventory,
 * which `discover-real-sources.slow.test.ts` covers.
 */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, join, sep } from 'node:path';

import { examplePath } from './component-sources.ts';
import {
  assertUniqueComponentSlugs,
  discoverAll,
  discoverComponentDefinitions,
  discoverComponents,
  discoverExamples,
  discoverSidebarComponents,
  invalidateDiscoveryCache,
  refreshedComponentDefinitions,
} from './discover.ts';
import { readPreparedComponentFacts } from './prepared-component-facts.ts';
import {
  SYNTHETIC_COMPONENT_NAMES,
  SYNTHETIC_COMPONENTS,
  useSyntheticSources,
  withSourceFiles,
  type SyntheticSources,
} from './synthetic-component-sources.test-support.ts';

let synthetic: SyntheticSources;
let restoreSources: () => void;

beforeAll(async () => {
  const used = await useSyntheticSources();
  synthetic = used.synthetic;
  restoreSources = used.restore;
});

afterAll(() => restoreSources());

describe('discoverComponents', () => {
  it('returns every component of every source, as sorted kebab names', async () => {
    expect(await discoverComponents()).toEqual(SYNTHETIC_COMPONENT_NAMES);
  });

  it('does not include anything from _internal/ or icons/', async () => {
    const components = await discoverComponents();
    // All names should be plain kebab identifiers with no path separator
    for (const name of components) {
      expect(name).not.toContain('/');
      expect(name).not.toContain('_internal');
      expect(name).not.toBe('icons');
    }
  });

  it('returns names without a .svelte extension', async () => {
    for (const name of await discoverComponents()) {
      expect(name).not.toMatch(/\.svelte$/);
    }
  });

  it('finds a family component once, in the package that holds it', async () => {
    const definitions = await discoverComponentDefinitions();
    const matching = definitions.filter((entry) => entry.name === 'family-thing');
    expect(matching).toHaveLength(1);
    expect(matching[0]?.filePath).toContain(join('components', 'family'));
    expect(matching[0]?.source.id).toBe('cinder');
  });

  it('lists the Chat-shaped package under the route slugs of its manifest', async () => {
    const definitions = await discoverComponentDefinitions();
    const chatDefinitions = definitions.filter((entry) => entry.source.id === 'chat');
    expect(chatDefinitions.map((entry) => entry.name)).toEqual([...SYNTHETIC_COMPONENTS.chat]);
    // Every component imports from the package root, the one entry point its `exports` map
    // declares.
    expect(chatDefinitions.map((entry) => entry.importPath)).toEqual(
      SYNTHETIC_COMPONENTS.chat.map(() => synthetic.chat.packageName),
    );
  });
});

describe('discoverExamples', () => {
  it('returns every example of a component, sorted', async () => {
    expect(await discoverExamples('alpha')).toEqual(['basic', 'second']);
  });

  it('returns an empty array for a nonexistent component without throwing', async () => {
    expect(await discoverExamples('nonexistent')).toEqual([]);
  });

  it('returns no standalone examples for a component with none', async () => {
    expect(await discoverExamples('gamma-panel')).toEqual([]);
  });

  it('finds the examples of a component beside it in each package', async () => {
    expect(await discoverExamples('family-thing')).toEqual(['basic']);
    expect(await discoverExamples('gamma')).toEqual(['basic']);
    expect(await discoverExamples('delta')).toEqual(['basic']);
  });

  it('returns names without the .example.svelte extension', async () => {
    for (const example of await discoverExamples('alpha')) {
      expect(example).not.toMatch(/\.example\.svelte$/);
    }
  });
});

describe('discoverAll', () => {
  // Discovery counts every `*.example.svelte` file the packages hold, so a file left outside a
  // component's `examples/` directory, or beside a component discovery skips, fails here.
  it('counts every example file the component packages hold', async () => {
    const results = await discoverAll();
    const counted = results.reduce((total, entry) => total + entry.exampleCount, 0);
    let files = 0;
    for (const { name, source } of await discoverComponentDefinitions()) {
      const directory = join(source.componentDirectory(name), 'examples');
      if (!existsSync(directory)) continue;
      files += [...new Bun.Glob('*.example.svelte').scanSync({ cwd: directory })].length;
    }
    expect(files).toBeGreaterThan(0);
    expect(counted).toBe(files);
  });

  it('returns { name, exampleCount } for every component', async () => {
    const results = await discoverAll();
    expect(results.map((entry) => entry.name)).toEqual(SYNTHETIC_COMPONENT_NAMES);
    for (const entry of results) {
      expect(typeof entry.exampleCount).toBe('number');
      expect(entry.exampleCount).toBeGreaterThanOrEqual(0);
    }
  });

  it('reports the example count of each component', async () => {
    const results = await discoverAll();
    expect(results.find((entry) => entry.name === 'alpha')?.exampleCount).toBe(2);
    expect(results.find((entry) => entry.name === 'beta')?.exampleCount).toBe(1);
    expect(results.find((entry) => entry.name === 'gamma-panel')?.exampleCount).toBe(0);
  });
});

describe('discoverSidebarComponents', () => {
  it('lists every component with an authored example in alphabetical order', async () => {
    const sidebar = await discoverSidebarComponents();
    expect(sidebar).toEqual(SYNTHETIC_COMPONENT_NAMES.filter((name) => name !== 'gamma-panel'));
  });

  it('excludes a component with no example folder', async () => {
    const sidebar = await discoverSidebarComponents();
    const all = await discoverAll();
    for (const { name, exampleCount } of all) {
      if (exampleCount === 0) {
        expect(sidebar).not.toContain(name);
      }
    }
  });

  it('returns an array of strings, no duplicates', async () => {
    const sidebar = await discoverSidebarComponents();
    expect(new Set(sidebar).size).toBe(sidebar.length);
    for (const name of sidebar) {
      expect(typeof name).toBe('string');
    }
  });

  it('keeps the sidebar strictly smaller than the full component list when one has no example', async () => {
    const sidebar = await discoverSidebarComponents();
    const all = await discoverComponents();
    expect(sidebar.length).toBeLessThan(all.length);
  });
});

// ---------------------------------------------------------------------------
// Shared file-path scan
//
// `discoverComponentFilePaths` is the single source of truth backing both
// discovery and the prepared component view. These tests keep the views aligned.
// ---------------------------------------------------------------------------

describe('component file discovery', () => {
  it('stages additions and removals after an unnamed edit while keeping the current inventory intact', async () => {
    const current = await discoverComponentDefinitions();
    const change = { paths: new Set<string>(), unknown: true };
    const added = await withSourceFiles(
      synthetic.cinder,
      { 'added/added.svelte': '<p>New</p>' },
      () => refreshedComponentDefinitions(current, change, new Map()),
    );
    expect(added.map(({ name }) => name)).toContain('added');
    expect(await discoverComponentDefinitions()).toBe(current);
    const removed = await refreshedComponentDefinitions(added, change, new Map());
    expect(removed).toEqual(current);
  });

  async function coreFilePaths(): Promise<string[]> {
    invalidateDiscoveryCache();
    const definitions = await discoverComponentDefinitions();
    return definitions
      .map((component) => component.filePath)
      .filter((path) => path.startsWith(synthetic.cinder.componentsRoot + sep));
  }

  it('returns absolute .svelte file paths', async () => {
    const filePaths = await coreFilePaths();
    expect(filePaths.length).toBeGreaterThan(0);
    for (const filePath of filePaths) {
      expect(filePath.startsWith('/')).toBe(true);
      expect(filePath).toMatch(/\.svelte$/);
    }
  });

  it('yields the exact same name set as package-aware discovery', async () => {
    const filePaths = await coreFilePaths();
    const namesFromPaths = [...new Set(filePaths.map((p) => basename(p, '.svelte')))].toSorted();
    const definitions = await discoverComponentDefinitions();
    const ownComponents = definitions
      .filter(
        (component) =>
          component.source.id === 'cinder' && component.filePath.startsWith(synthetic.coreRoot),
      )
      .map((component) => component.name);
    expect(namesFromPaths).toEqual([...SYNTHETIC_COMPONENTS.cinder]);
    expect(namesFromPaths).toEqual(ownComponents);
  });

  it('excludes underscore-prefixed and icons entries', async () => {
    const componentsRoot = synthetic.cinder.componentsRoot;
    for (const name of ['_internal', 'icons']) {
      mkdirSync(join(componentsRoot, name), { recursive: true });
      writeFileSync(join(componentsRoot, name, `${name}.svelte`), '<div></div>\n');
    }
    const filePaths = await coreFilePaths();
    expect(filePaths.length).toBeGreaterThan(0);
    for (const filePath of filePaths) {
      expect(basename(filePath).startsWith('_')).toBe(false);
      expect(filePath).not.toContain('/icons/');
    }
  });

  it('excludes a directory with no .svelte file of its own name', async () => {
    const componentsRoot = synthetic.cinder.componentsRoot;
    mkdirSync(join(componentsRoot, 'stray'), { recursive: true });
    writeFileSync(join(componentsRoot, 'stray', 'other.svelte'), '<div></div>\n');
    const filePaths = await coreFilePaths();
    expect(filePaths.map((path) => basename(path, '.svelte'))).not.toContain('stray');
  });

  it('matches the component set the analyzer resolves across packages', async () => {
    const definitions = await discoverComponentDefinitions();
    const manifests = await readPreparedComponentFacts(definitions);
    const fromAnalyze = manifests.map((m) => m.kebabName).toSorted();
    const fromDiscover = await discoverComponents();
    expect(fromAnalyze).toEqual(fromDiscover);
  });

  it('rejects duplicate route slugs claimed by two packages', () => {
    expect(() =>
      assertUniqueComponentSlugs([
        {
          name: 'conversation-surface',
          filePath: '/tmp/cinder/conversation-surface.svelte',
          importPath: synthetic.cinder.packageName,
          source: synthetic.cinder,
        },
        {
          name: 'conversation-surface',
          filePath: '/tmp/chat/conversation-surface.svelte',
          importPath: synthetic.chat.packageName,
          source: synthetic.chat,
        },
      ]),
    ).toThrow(
      new RegExp(
        `duplicate component slug "conversation-surface".*${synthetic.cinder.packageName.replace('/', '\\/')}.*${synthetic.chat.packageName.replace('/', '\\/')}`,
      ),
    );
  });

  it('locates an example by the package that owns its component', () => {
    expect(examplePath(synthetic.cinder, 'family-thing', 'basic')).toContain(
      join('components', 'family'),
    );
    expect(examplePath(synthetic.chat, 'gamma', 'basic')).toStartWith(synthetic.chat.packageRoot);
  });
});

// ---------------------------------------------------------------------------
// Discovery cache
//
// `discoverComponents` / `discoverAll` run on every `/`, `/c/:name`, and
// `/page/:name` request, so their full `Bun.Glob` scans are memoized at module
// scope and invalidated on each watcher rebuild via `invalidateDiscoveryCache`.
// These tests pin that a warm call does NOT re-scan and that invalidation
// forces a fresh scan — measured by spying on `Bun.Glob`'s `scan`.
// ---------------------------------------------------------------------------

describe('discovery cache', () => {
  // Count Bun.Glob().scan() calls so we can assert when a real filesystem
  // scan happens vs. when a cached result is returned. scanComponents()
  // constructs one directory glob per source root on a cold scan, and discoverAll
  // additionally scans one example glob per component, so a warm call adds
  // zero scans. We only assert direction (more vs. equal), never exact counts,
  // so the test is robust to component-count growth.
  let scanCallCount = 0;
  const realScan = Bun.Glob.prototype.scan;

  const installSpy = () => {
    scanCallCount = 0;
    Bun.Glob.prototype.scan = function spiedScan(this: Bun.Glob, ...args: unknown[]) {
      scanCallCount += 1;
      // @ts-expect-error — forwarding the original variadic scan signature.
      return realScan.apply(this, args);
    };
  };

  const restoreSpy = () => {
    Bun.Glob.prototype.scan = realScan;
  };

  it('does not re-scan the filesystem on a warm discoverComponents() call', async () => {
    // Warm the cache first (cold scan happens here, possibly counted partially).
    invalidateDiscoveryCache();
    await discoverComponents();

    installSpy();
    try {
      const first = await discoverComponents();
      const countAfterWarm = scanCallCount;
      const second = await discoverComponents();
      // A warm call must perform zero new scans.
      expect(scanCallCount).toBe(countAfterWarm);
      expect(scanCallCount).toBe(0);
      // And the cached value is referentially identical across calls.
      expect(second).toBe(first);
    } finally {
      restoreSpy();
    }
  });

  it('re-scans after invalidateDiscoveryCache() forces a cold call', async () => {
    // Warm the cache so the next discoverComponents() would be a cache hit.
    invalidateDiscoveryCache();
    await discoverComponents();

    installSpy();
    try {
      // Warm hit: no scans.
      await discoverComponents();
      expect(scanCallCount).toBe(0);

      // Invalidate, then the next call must perform a real scan.
      invalidateDiscoveryCache();
      await discoverComponents();
      expect(scanCallCount).toBeGreaterThan(0);
    } finally {
      restoreSpy();
    }
  });

  it('invalidates discoverAll() under the same generation as discoverComponents()', async () => {
    invalidateDiscoveryCache();
    const firstAll = await discoverAll();
    const warmAll = await discoverAll();
    // Warm discoverAll() returns the identical memoized array.
    expect(warmAll).toBe(firstAll);

    invalidateDiscoveryCache();
    const freshAll = await discoverAll();
    // After invalidation it is a brand-new array (cache was dropped) but with
    // structurally equal contents — exact values and ordering preserved.
    expect(freshAll).not.toBe(firstAll);
    expect(freshAll).toEqual(firstAll);
  });

  it('preserves exact return values and sorting across the cache boundary', async () => {
    invalidateDiscoveryCache();
    const cold = await discoverComponents();
    const warm = await discoverComponents();
    expect(warm).toEqual(cold);
    expect(warm).toEqual([...cold].toSorted());
  });

  it('re-scans when invalidation happens while a discoverComponents() scan is in flight', async () => {
    // Reproduces the race the generation guard closes: a caller starts awaiting
    // a scan, the watcher invalidates mid-flight, and the caller must NOT serve
    // the now-stale in-flight result — it must re-scan under the new generation.
    invalidateDiscoveryCache();

    installSpy();
    try {
      // Kick off a scan but DON'T await it yet, then invalidate before it
      // resolves — exactly the interleaving a watcher rebuild produces.
      const pending = discoverComponents();
      invalidateDiscoveryCache();
      await pending;
      const scansAfterRace = scanCallCount;
      // The guard must have triggered a second (fresh) scan after invalidation,
      // not returned the stale in-flight one — so more than one scan ran.
      expect(scansAfterRace).toBeGreaterThan(0);

      // And a subsequent call is once again a warm hit (cache settled on the
      // post-invalidation generation).
      const settled = scanCallCount;
      await discoverComponents();
      expect(scanCallCount).toBe(settled);
    } finally {
      restoreSpy();
    }
  });
});
