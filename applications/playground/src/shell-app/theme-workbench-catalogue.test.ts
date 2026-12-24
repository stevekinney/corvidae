/// <reference lib="dom" />
import { setupHappyDom } from '@lostgradient/testing';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, test } from 'bun:test';
import { flushSync, mount, unmount } from 'svelte';

import { ThemeBuilderController } from './theme-builder-controller.svelte.ts';
import { evaluator } from './theme-builder-test-support.ts';
import ThemeWorkbenchCatalogue from './theme-workbench-catalogue.svelte';
import { ThemeWorkbenchState } from './theme-workbench-state.svelte.ts';

setupHappyDom();

let mounted: ReturnType<typeof mount> | null = null;
afterEach(() => {
  if (mounted !== null) void unmount(mounted);
  mounted = null;
  document.body.replaceChildren();
});

async function render() {
  const workbench = new ThemeWorkbenchState();
  const controller = new ThemeBuilderController({ workbench, evaluator, persistence: null });
  await controller.start();
  const target = document.createElement('div');
  document.body.append(target);
  mounted = mount(ThemeWorkbenchCatalogue, {
    target,
    props: { workbench, controller, layout: 'desktop' as const },
  });
  flushSync();
  return { workbench, controller, target };
}

const chip = (target: HTMLElement, name: string): HTMLButtonElement =>
  [...target.querySelectorAll('button')].find((button) => button.textContent?.trim() === name)!;

describe('the token list', () => {
  test('drops the brand color introduction once the draft’s brand color differs', async () => {
    const { controller, target } = await render();
    expect(target.textContent).toContain('Start with your brand color');
    await controller.commit({
      kind: 'edit',
      label: 'Edit accent',
      edit: {
        kind: 'set-override',
        scope: 'light',
        path: 'accent.solid.$root',
        node: { $type: 'color', $value: { colorSpace: 'oklch', components: [0.6, 0.2, 0] } },
      },
    });
    flushSync();
    expect(target.textContent).not.toContain('Start with your brand color');
  });

  test('a filter that would show nothing is disabled, and search alone is cleared as a search', async () => {
    const { workbench, target } = await render();
    expect(chip(target, 'Changed').disabled).toBe(true);
    workbench.setFilter('no token is called this');
    flushSync();
    expect(chip(target, 'Clear search')).toBeDefined();
  });

  test('the token search is not corrected or capitalized by the keyboard', async () => {
    const { target } = await render();
    const search = target.querySelector('input[type="search"]')!;
    expect(search.getAttribute('autocorrect')).toBe('off');
    expect(search.getAttribute('autocapitalize')).toBe('off');
    expect(search.getAttribute('autocomplete')).toBe('off');
  });

  test('swatches are resolved afresh, in the preview’s color mode, after every change', async () => {
    const { workbench, target } = await render();
    const host = (): HTMLElement => target.querySelector<HTMLElement>('.resolver')!;
    await waitUntil(() => host().firstElementChild !== null, { message: 'the first swatches' });
    const before = host().firstElementChild;
    workbench.setContext({ colorMode: 'dark', motion: 'default' });
    flushSync();
    await waitUntil(() => host().firstElementChild !== before, { message: 'new swatches' });
    expect(host().style.colorScheme).toBe('dark');
  });
});
