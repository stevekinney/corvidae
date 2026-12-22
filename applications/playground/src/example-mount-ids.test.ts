/// <reference lib="dom" />
/**
 * A component page mounts its featured example twice in one document, in the Overview and again in
 * Examples. An example that hardcodes an element id emits it twice, so labels and ARIA references
 * resolve to the wrong copy.
 *
 * Every component directory under `examples/` is discovered from disk, its featured example is
 * chosen the way the page chooses it, and both copies are mounted with the page's own mount helper.
 * Loading also has its own case that checks the example's callable default export. Each case
 * discovers, selects and imports for itself, so either can run independently.
 * Only what a copy renders in its first update is checked: content a component draws after a lazy
 * load, such as an editor's headings, is not.
 */

import { afterEach, describe, expect, it } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { flushSync, tick } from 'svelte';

import { readExampleMetadata } from '@lostgradient/component-tooling/scripts/lib/example-metadata.ts';
import { createExampleMountHelpers } from './component-page-example-mounts.ts';
import { describeOverviewStage, selectOverviewExample } from './component-page-overview-stage.ts';
import { discoverExamples } from './discover.ts';
import type { MountErrorDetail } from './example-error.ts';
import { exampleFilePath, listExampleFiles } from './example-files.test-support.ts';

setupHappyDom();

// Markdown loads its math pipeline only in a real browser realm, where `window` is the global
// object; under happy-dom it is not, so a math preview would stay pending and never be ready.
// Present this realm as a browser, as the Markdown tests do, so the real pipeline renders.
Object.defineProperty(globalThis, 'window', { configurable: true, value: globalThis });

const exampleFiles = await listExampleFiles();
const components = [...new Set(exampleFiles.map(({ component }) => component))].toSorted();

type ScenarioWindow = Window & { __CINDER_SCENARIOS__?: Record<string, unknown> };

const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  flushSync();
  delete (window as ScenarioWindow).__CINDER_SCENARIOS__;
  document.body.replaceChildren();
});

function duplicateIds(): string[] {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const element of document.querySelectorAll('[id]')) {
    if (seen.has(element.id)) duplicates.add(element.id);
    seen.add(element.id);
  }
  return [...duplicates].toSorted();
}

async function loadFeaturedExample(component: string) {
  const scenarios = await discoverExamples(component);
  const examples = await Promise.all(
    scenarios.map(async (scenario) => ({
      scenario,
      ...(await readExampleMetadata(exampleFilePath(component, scenario))),
    })),
  );
  const featured = selectOverviewExample(examples, false);
  if (featured === undefined) return { scenarios, loaded: undefined };

  const module = (await import(exampleFilePath(component, featured.scenario))) as {
    default: unknown;
  };
  return { scenarios, loaded: { featured, module } };
}

describe('featured example mounted twice', () => {
  it('discovers components', () => {
    expect(components.length).toBeGreaterThan(0);
  });

  for (const component of components) {
    it(`${component} loads its featured example`, async () => {
      const { scenarios, loaded } = await loadFeaturedExample(component);
      if (loaded === undefined) {
        expect(scenarios).toEqual([]);
        return;
      }
      expect(typeof loaded.module.default).toBe('function');
    });

    it(`${component} emits no duplicate element ids`, async () => {
      const { loaded } = await loadFeaturedExample(component);
      if (loaded === undefined) return;
      const { featured, module } = loaded;
      (window as ScenarioWindow).__CINDER_SCENARIOS__ = { [featured.scenario]: module.default };

      const mountErrors: Record<string, MountErrorDetail | undefined> = {};
      const { mountScenario } = createExampleMountHelpers({ mountErrors });
      const containers = [
        describeOverviewStage(featured).mountId,
        `example-mount-${featured.scenario}`,
      ].map((id) => {
        const element = document.createElement('div');
        element.id = id;
        document.body.appendChild(element);
        cleanups.push(mountScenario(featured.scenario)(element));
        return element;
      });
      await Promise.resolve();
      flushSync();
      await tick();

      expect(Object.values(mountErrors).filter((error) => error !== undefined)).toEqual([]);
      // A preview whose content finishes asynchronously (Markdown's lazy render, in a chat
      // message) is ready only once no output is still pending, so wait for it.
      await waitUntil(
        () => containers.every((element) => element.hasAttribute('data-example-preview-ready')),
        { message: `${component} preview ready` },
      );
      expect(duplicateIds()).toEqual([]);
    });
  }
});
