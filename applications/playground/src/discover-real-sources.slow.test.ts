/**
 * The `discover.ts` cases that only the real Cinder, Chat and Editor packages can show (COR-2086).
 *
 * `discover.test.ts` runs discovery over synthetic component sources and observes the same
 * boundaries. These cases keep what needs the real tree: its inventory (every example file is
 * counted), the compose-only set the generator derives from it and its drift guard, and the
 * analyzer agreeing with discovery over every real component, which takes seconds of cold analysis.
 * They run in the slow lane.
 */

import { describe, expect, it } from 'bun:test';
import { join } from 'node:path';

import { analyzeComponent } from './analyze.ts';
import { CINDER_COMPONENT_SOURCE } from './component-sources.ts';
import {
  COMPOSE_ONLY_COMPONENTS,
  discoverAll,
  discoverComponentDefinitions,
  discoverComponents,
  discoverExampleOwner,
  discoverExamples,
  discoverSidebarComponents,
} from './discover.ts';
import { listExampleFiles } from './example-files.test-support.ts';

// The Cinder components root — the same root discoverComponents() scans.
const COMPONENTS_DIR = CINDER_COMPONENT_SOURCE.componentsRoot;

describe('discoverAll over the real packages', () => {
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
});

describe('discoverSidebarComponents over the real compose-only set', () => {
  it('lists every standalone component with an authored example in alphabetical order', async () => {
    const exampleFolders = new Set<string>();
    for (const { component } of await listExampleFiles()) {
      if (!COMPOSE_ONLY_COMPONENTS.has(component)) exampleFolders.add(component);
    }
    expect(await discoverSidebarComponents()).toEqual(
      [...exampleFolders].toSorted((left, right) => left.localeCompare(right)),
    );
  });

  it('excludes every compose-only leaf in the COMPOSE_ONLY_COMPONENTS set', async () => {
    const sidebar = await discoverSidebarComponents();
    for (const leaf of COMPOSE_ONLY_COMPONENTS) {
      expect(sidebar).not.toContain(leaf);
    }
  });

  it('keeps every compose-only leaf discoverable via discoverComponents()', async () => {
    const all = await discoverComponents();
    for (const leaf of COMPOSE_ONLY_COMPONENTS) {
      expect(all).toContain(leaf);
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
        `COMPOSE_ONLY_COMPONENTS lists "${slug}" but it is in the sidebar`,
      ).toBe(false);
    }
  });
});

describe('standalone examples of the real packages', () => {
  it('gives navigation-item, label and date-picker their own examples', async () => {
    expect(await discoverExamples('navigation-item')).toEqual(['horizontal', 'states', 'vertical']);
    expect(await discoverExamples('label')).toEqual(['basic', 'with-controls']);
    expect(await discoverExamples('date-picker')).toEqual(['basic', 'date-time', 'states']);
  });

  it('puts navigation-item and label, which each carry an example, in the sidebar', async () => {
    const sidebar = await discoverSidebarComponents();
    expect(sidebar).toContain('navigation-item');
    expect(sidebar).toContain('label');
  });
});

describe('discoverExampleOwner over the real packages', () => {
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

describe('discoverComponentFilePaths over the real packages', () => {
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
});
