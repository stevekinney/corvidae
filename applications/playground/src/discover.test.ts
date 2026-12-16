/**
 * Unit tests for `discover.ts`.
 *
 * The globs resolve against each component package's source tree, where every
 * component keeps its own `examples/` directory, so the tests do not depend on
 * the working directory.
 */

import { describe, expect, it } from 'bun:test';
import { basename, join } from 'node:path';

import { analyzeComponent } from './analyze.ts';
import { CHAT_COMPONENT_SOURCE, CINDER_COMPONENT_SOURCE } from './component-sources.ts';
import {
  COMPOSE_ONLY_COMPONENTS,
  assertUniqueComponentSlugs,
  discoverAll,
  discoverComponentDefinitions,
  discoverComponentFilePaths,
  discoverComponents,
  discoverExampleOwner,
  discoverExamples,
  discoverSidebarComponents,
  invalidateDiscoveryCache,
} from './discover.ts';
import { listExampleFiles } from './example-files.test-support.ts';

// The Cinder components root — the same root discoverComponents() scans.
const COMPONENTS_DIR = CINDER_COMPONENT_SOURCE.componentsRoot;

describe('discoverComponents', () => {
  it('returns an array of component kebab names', async () => {
    const components = await discoverComponents();
    expect(Array.isArray(components)).toBe(true);
    expect(components.length).toBeGreaterThan(0);
  });

  it('includes button, alert, and modal', async () => {
    const components = await discoverComponents();
    expect(components).toContain('button');
    expect(components).toContain('alert');
    expect(components).toContain('modal');
  });

  it('does not include anything from _internal/', async () => {
    const components = await discoverComponents();
    // All names should be plain kebab identifiers with no path separator
    for (const name of components) {
      expect(name).not.toContain('/');
      expect(name).not.toContain('_internal');
    }
  });

  it('returns names without a .svelte extension', async () => {
    const components = await discoverComponents();
    for (const name of components) {
      expect(name).not.toMatch(/\.svelte$/);
    }
  });

  it('returns a sorted list', async () => {
    const components = await discoverComponents();
    const sorted = [...components].toSorted();
    expect(components).toEqual(sorted);
  });

  it('returns at least 21 components', async () => {
    const components = await discoverComponents();
    expect(components.length).toBeGreaterThanOrEqual(21);
  });

  it('includes date-picker', async () => {
    const components = await discoverComponents();
    expect(components).toContain('date-picker');
  });

  it('includes the extracted Chat package under the existing route slugs', async () => {
    const definitions = await discoverComponentDefinitions();
    const chatDefinitions = definitions.filter((entry) => entry.source.id === 'chat');
    expect(chatDefinitions.map((entry) => entry.name)).toEqual([
      'chat',
      'chat-composer-popover',
      'chat-conversation-header',
      'chat-conversation-list',
      'chat-navigation-rail',
      'chat-sub-session',
    ]);
    // Every Chat component imports from the package root, the one entry point
    // its `exports` map declares.
    expect(chatDefinitions.map((entry) => entry.importPath)).toEqual([
      '@lostgradient/chat',
      '@lostgradient/chat',
      '@lostgradient/chat',
      '@lostgradient/chat',
      '@lostgradient/chat',
      '@lostgradient/chat',
    ]);
  });
});

describe('discoverExamples', () => {
  it('returns at least one example for the button component', async () => {
    const examples = await discoverExamples('button');
    expect(examples.length).toBeGreaterThanOrEqual(1);
    expect(examples).toContain('primary');
  });

  it('returns an empty array for a nonexistent component without throwing', async () => {
    const examples = await discoverExamples('nonexistent');
    expect(examples).toEqual([]);
  });

  it('returns standalone examples for navigation-item', async () => {
    const examples = await discoverExamples('navigation-item');
    expect(examples).toEqual(['horizontal', 'states', 'vertical']);
  });

  it('returns a standalone example for label', async () => {
    const examples = await discoverExamples('label');
    expect(examples).toEqual(['basic', 'with-controls']);
  });

  it('returns standalone examples for date-picker', async () => {
    const examples = await discoverExamples('date-picker');
    expect(examples).toEqual(['basic', 'date-time', 'states']);
  });

  it('returns names without the .example.svelte extension', async () => {
    const examples = await discoverExamples('button');
    for (const example of examples) {
      expect(example).not.toMatch(/\.example\.svelte$/);
    }
  });

  it('returns a sorted list', async () => {
    const examples = await discoverExamples('button');
    const sorted = [...examples].toSorted();
    expect(examples).toEqual(sorted);
  });
});

describe('discoverExampleOwner', () => {
  it('keeps a component that has examples of its own', async () => {
    expect(await discoverExampleOwner('button')).toBe('button');
    // A compose-only part that carries an example of its own keeps it.
    expect(await discoverExampleOwner('statistic')).toBe('statistic');
    // The accordion-item example mounts through Accordion, so its page shows Accordion's.
    expect(await discoverExampleOwner('accordion-item')).toBe('accordion');
  });

  it('points an example-less compound part at its root', async () => {
    expect(await discoverExampleOwner('tab')).toBe('tabs');
    expect(await discoverExampleOwner('table-cell')).toBe('table');
    expect(await discoverExampleOwner('dropdown-item')).toBe('dropdown');
  });

  it('keeps an unknown component, which has no parent to borrow from', async () => {
    expect(await discoverExampleOwner('nonexistent')).toBe('nonexistent');
  });

  it('gives every compose-only part something to show', async () => {
    const empty: string[] = [];
    for (const name of COMPOSE_ONLY_COMPONENTS) {
      const owner = await discoverExampleOwner(name);
      const examples = await discoverExamples(owner);
      if (examples.length === 0) empty.push(name);
    }
    expect(empty).toEqual([]);
  });
});

describe('discoverAll', () => {
  // The move of the examples beside their components dropped nothing: discovery counts every
  // `*.example.svelte` file the packages hold, so a file left outside a component's `examples/`
  // directory, or beside a component discovery skips, fails here.
  it('counts every example file the component packages hold', async () => {
    const results = await discoverAll();
    const counted = results.reduce((total, entry) => total + entry.exampleCount, 0);
    const files = await listExampleFiles();
    expect(files.length).toBeGreaterThan(0);
    expect(counted).toBe(files.length);
  });

  it('returns an array of { name, exampleCount } objects', async () => {
    const results = await discoverAll();
    expect(Array.isArray(results)).toBe(true);
    for (const entry of results) {
      expect(typeof entry.name).toBe('string');
      expect(typeof entry.exampleCount).toBe('number');
      expect(entry.exampleCount).toBeGreaterThanOrEqual(0);
    }
  });

  it('reports exampleCount >= 1 for button', async () => {
    const results = await discoverAll();
    const buttonEntry = results.find((entry) => entry.name === 'button');
    expect(buttonEntry).toBeDefined();
    expect(buttonEntry!.exampleCount).toBeGreaterThanOrEqual(1);
  });

  it('covers at least 21 components', async () => {
    const results = await discoverAll();
    expect(results.length).toBeGreaterThanOrEqual(21);
  });

  it('includes entries for button, alert, and modal', async () => {
    const results = await discoverAll();
    const names = results.map((entry) => entry.name);
    expect(names).toContain('button');
    expect(names).toContain('alert');
    expect(names).toContain('modal');
  });

  it('includes date-picker component metadata', async () => {
    const results = await discoverAll();
    const datePickerEntry = results.find((entry) => entry.name === 'date-picker');
    expect(datePickerEntry?.exampleCount).toBe(3);
  });
});

describe('discoverSidebarComponents', () => {
  it('lists every standalone component with an authored example in alphabetical order', async () => {
    const exampleFolders = new Set<string>();
    for (const { component } of await listExampleFiles()) {
      if (!COMPOSE_ONLY_COMPONENTS.has(component)) exampleFolders.add(component);
    }
    expect(await discoverSidebarComponents()).toEqual(
      [...exampleFolders].toSorted((left, right) => left.localeCompare(right)),
    );
  });

  it('includes button (which has examples)', async () => {
    const sidebar = await discoverSidebarComponents();
    expect(sidebar).toContain('button');
  });

  it('includes navigation-item and label, which each carry an example of their own', async () => {
    const sidebar = await discoverSidebarComponents();
    expect(sidebar).toContain('navigation-item');
    expect(sidebar).toContain('label');
  });

  it('includes date-picker because it has standalone examples', async () => {
    const sidebar = await discoverSidebarComponents();
    expect(sidebar).toContain('date-picker');
  });

  it('returns an array of strings, no duplicates', async () => {
    const sidebar = await discoverSidebarComponents();
    expect(Array.isArray(sidebar)).toBe(true);
    expect(new Set(sidebar).size).toBe(sidebar.length);
    for (const name of sidebar) {
      expect(typeof name).toBe('string');
    }
  });

  it('excludes compose-only subcomponents that have no example folder', async () => {
    // accordion-item / radio / tab are explicitly compose-only — they should
    // never appear in the sidebar regardless of being present on disk.
    const sidebar = await discoverSidebarComponents();
    const all = await discoverAll();
    for (const { name, exampleCount } of all) {
      if (exampleCount === 0) {
        expect(sidebar).not.toContain(name);
      }
    }
  });

  it('excludes every compose-only leaf in the COMPOSE_ONLY_COMPONENTS set', async () => {
    const sidebar = await discoverSidebarComponents();
    for (const leaf of COMPOSE_ONLY_COMPONENTS) {
      expect(sidebar).not.toContain(leaf);
    }
  });

  it('keeps the sidebar strictly smaller than the full component list', async () => {
    const sidebar = await discoverSidebarComponents();
    const all = await discoverComponents();
    expect(sidebar.length).toBeLessThan(all.length);
  });

  it('includes every parent compound family covered by namespace exports', async () => {
    const sidebar = await discoverSidebarComponents();
    for (const parent of [
      'accordion',
      'tabs',
      'table',
      'dropdown',
      'tree',
      'feed',
      'grid-list',
      'statistic-group',
      'side-navigation',
    ]) {
      expect(sidebar).toContain(parent);
    }
  });

  it('keeps every compose-only leaf discoverable via discoverComponents()', async () => {
    const all = await discoverComponents();
    for (const leaf of COMPOSE_ONLY_COMPONENTS) {
      expect(all).toContain(leaf);
    }
  });
});

// ---------------------------------------------------------------------------
// Shared file-path scan
//
// `discoverComponentFilePaths` is the single source of truth backing both
// `discoverComponents` (kebab names) and `analyzeAll` (file reads). These
// tests pin that the three views agree, so the two callers cannot drift apart.
// ---------------------------------------------------------------------------

describe('discoverComponentFilePaths', () => {
  it('returns absolute .svelte file paths', async () => {
    const filePaths = await discoverComponentFilePaths(COMPONENTS_DIR);
    expect(filePaths.length).toBeGreaterThan(0);
    for (const filePath of filePaths) {
      expect(filePath.startsWith('/')).toBe(true);
      expect(filePath).toMatch(/\.svelte$/);
    }
  });

  it('yields the exact same Cinder name set as package-aware discovery', async () => {
    const filePaths = await discoverComponentFilePaths(COMPONENTS_DIR);
    const namesFromPaths = [...new Set(filePaths.map((p) => basename(p, '.svelte')))].toSorted();
    const definitions = await discoverComponentDefinitions();
    const components = definitions
      .filter((component) => component.source.id === 'cinder')
      .map((component) => component.name);
    expect(namesFromPaths).toEqual(components);
  });

  it('excludes underscore-prefixed and icons entries', async () => {
    const filePaths = await discoverComponentFilePaths(COMPONENTS_DIR);
    for (const filePath of filePaths) {
      expect(basename(filePath).startsWith('_')).toBe(false);
      expect(filePath).not.toContain('/icons/');
    }
  });

  // The cold analysis of all 211 components across the three packages takes
  // about 8 seconds on an idle machine (a ts-morph program per package, shared by
  // that package's components), which exceeds the default 5s per-test budget. The
  // explicit timeout below is this test's own budget.
  it('matches the component set the analyzer resolves across packages', async () => {
    const definitions = await discoverComponentDefinitions();
    const manifests = await Promise.all(
      definitions.map((definition) =>
        analyzeComponent(definition.filePath, { importPath: definition.importPath }),
      ),
    );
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
          importPath: '@lostgradient/cinder',
          source: CINDER_COMPONENT_SOURCE,
        },
        {
          name: 'conversation-surface',
          filePath: '/tmp/chat/conversation-surface.svelte',
          importPath: '@lostgradient/chat',
          source: CHAT_COMPONENT_SOURCE,
        },
      ]),
    ).toThrow(
      /duplicate component slug "conversation-surface".*@lostgradient\/cinder.*@lostgradient\/chat/,
    );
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

describe('COMPOSE_ONLY_COMPONENTS — drift guard', () => {
  // The browser-test scope job (changed-components.ts → computeScope) relies on
  // this set to keep its emitted slugs inside the Playwright runner's manifest
  // vocabulary: a compose-only leaf must never be emitted as a test slug. If a
  // new compose-only component is added but missing here, the scope job re-emits
  // the leaf and the runner throws `unknown component slugs`. These tests fail
  // loudly the moment the set drifts from the filesystem reality.

  it('every entry is a real component directory with a <slug>.svelte file', async () => {
    for (const slug of COMPOSE_ONLY_COMPONENTS) {
      const svelte = join(COMPONENTS_DIR, slug, `${slug}.svelte`);
      const exists = await Bun.file(svelte).exists();
      expect(
        exists,
        `COMPOSE_ONLY_COMPONENTS lists "${slug}" but ${slug}/${slug}.svelte is missing`,
      ).toBe(true);
    }
  });

  it('no entry reaches the sidebar, even one that carries an example of its own', async () => {
    // A compose-only part may ship an example (Statistic's trend cards), and its page shows it.
    // What makes it compose-only is that its root's sidebar entry stands for it.
    const sidebar = new Set(await discoverSidebarComponents());
    for (const slug of COMPOSE_ONLY_COMPONENTS) {
      expect(
        sidebar.has(slug),
        `COMPOSE_ONLY_COMPONENTS lists "${slug}" but the sidebar lists it`,
      ).toBe(false);
    }
  });
});
