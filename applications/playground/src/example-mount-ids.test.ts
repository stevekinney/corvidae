/// <reference lib="dom" />
/**
 * A component page mounts its featured example twice in one document, in the Overview and again in
 * Examples. An example that hardcodes an element id emits it twice, so labels and ARIA references
 * resolve to the wrong copy.
 *
 * Every component directory under `examples/` is discovered from disk, its featured example is
 * chosen the way the page chooses it, and both copies are mounted with the page's own mount helper.
 * Only what a copy renders in its first update is checked: content a component draws after a lazy
 * load, such as an editor's headings, is not.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

import { setupHappyDom } from '@lostgradient/testing';
import { flushSync, tick } from 'svelte';

import { createExampleMountHelpers } from './component-page-example-mounts.ts';
import { describeOverviewStage, selectOverviewExample } from './component-page-overview-stage.ts';
import { discoverExamples } from './discover.ts';
import type { MountErrorDetail } from './example-error.ts';
import { readExampleMetadata } from './example-metadata.ts';

setupHappyDom();

const EXAMPLES_ROOT = join(import.meta.dir, 'examples');

const components = readdirSync(EXAMPLES_ROOT, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .toSorted();

/**
 * Duplicates a component builds itself, which no example can prevent. Compared exactly, so an entry
 * has to be removed once its component is fixed.
 */
const COMPONENT_DUPLICATES = new Map([
  // ChatConversationHeader derives this id from the conversation's id and takes none of its own.
  ['chat-conversation-header', ['launch-support-export-actions']],
]);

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

describe('featured example mounted twice', () => {
  it('discovers components', () => {
    expect(components.length).toBeGreaterThan(0);
  });

  for (const component of components) {
    it(`${component} emits no duplicate element ids`, async () => {
      const scenarios = await discoverExamples(component);
      const examples = await Promise.all(
        scenarios.map(async (scenario) => ({
          scenario,
          ...(await readExampleMetadata(
            join(EXAMPLES_ROOT, component, `${scenario}.example.svelte`),
          )),
        })),
      );
      const featured = selectOverviewExample(examples, false);
      if (featured === undefined) return;

      const module = (await import(
        join(EXAMPLES_ROOT, component, `${featured.scenario}.example.svelte`)
      )) as { default: unknown };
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
      flushSync();
      await tick();

      expect(Object.values(mountErrors).filter((error) => error !== undefined)).toEqual([]);
      for (const element of containers) {
        expect(element.hasAttribute('data-example-preview-ready')).toBe(true);
      }
      expect(duplicateIds()).toEqual(COMPONENT_DUPLICATES.get(component) ?? []);
    });
  }
});
