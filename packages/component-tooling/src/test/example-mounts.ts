/// <reference lib="dom" />
/**
 * Shared "every example mounts" test, one per package that holds examples.
 *
 * A component's `examples/<scenario>.example.svelte` files are the documentation page's source
 * and the playground's mount targets. Each one must mount with its default props in a DOM and
 * render something, so a broken example fails its own package's test run instead of only the
 * playground's. The package's test file calls {@link describeExampleMounts} once with the
 * directory that holds its component folders.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { join } from 'node:path';

import { setupHappyDom } from '@lostgradient/testing';
import { flushSync, mount, tick, unmount } from 'svelte';

type ExampleFile = { component: string; scenario: string; path: string };

/** Every `<component>/examples/<scenario>.example.svelte` under `componentsRoot`, sorted. */
export async function listPackageExamples(componentsRoot: string): Promise<ExampleFile[]> {
  const files: ExampleFile[] = [];
  for await (const relativePath of new Bun.Glob('*/examples/*.example.svelte').scan({
    cwd: componentsRoot,
  })) {
    const [component, , fileName] = relativePath.split('/');
    files.push({
      component: component!,
      scenario: fileName!.replace(/\.example\.svelte$/u, ''),
      path: join(componentsRoot, relativePath),
    });
  }
  return files.toSorted((left, right) =>
    `${left.component}/${left.scenario}`.localeCompare(`${right.component}/${right.scenario}`),
  );
}

/**
 * Register a mount test for every example under `componentsRoot`. Call it at the top level of a
 * test file, before any test runs: it installs happy-dom and discovers the files with a top-level
 * await of its own.
 */
export async function describeExampleMounts(componentsRoot: string): Promise<void> {
  setupHappyDom();
  const examples = await listPackageExamples(componentsRoot);
  const cleanups: (() => void)[] = [];

  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
    flushSync();
    document.body.replaceChildren();
  });

  describe('every example mounts', () => {
    it('finds examples', () => {
      expect(examples.length).toBeGreaterThan(0);
    });

    for (const { component, scenario, path } of examples) {
      it(`${component}/${scenario} mounts with its default props`, async () => {
        const module = (await import(path)) as { default: Parameters<typeof mount>[0] };
        const target = document.createElement('div');
        document.body.appendChild(target);
        const instance = mount(module.default, { target });
        cleanups.push(() => void unmount(instance));
        flushSync();
        await tick();
        expect(target.childNodes.length).toBeGreaterThan(0);
      });
    }
  });
}
