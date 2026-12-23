/// <reference lib="dom" />
import { setupHappyDom } from '@lostgradient/testing';
import { afterEach, describe, expect, test } from 'bun:test';
import { flushSync, mount, tick, unmount } from 'svelte';

import { ThemeBuilderController } from './theme-builder-controller.svelte.ts';
import { evaluator } from './theme-builder-test-support.ts';
import ThemeWorkbenchLibrary from './theme-workbench-library.svelte';
import { ThemeWorkbenchState } from './theme-workbench-state.svelte.ts';

setupHappyDom();

let mounted: ReturnType<typeof mount> | null = null;
afterEach(() => {
  if (mounted !== null) void unmount(mounted);
  mounted = null;
  document.body.replaceChildren();
});

describe('the theme menu', () => {
  test('offers no empty Trash, and gives your themes the swatch ready-made ones have', async () => {
    const workbench = new ThemeWorkbenchState();
    const controller = new ThemeBuilderController({ workbench, evaluator, persistence: null });
    await controller.start();
    const target = document.createElement('div');
    document.body.append(target);
    mounted = mount(ThemeWorkbenchLibrary, { target, props: { workbench, controller } });
    flushSync();
    target.querySelector<HTMLButtonElement>('button[aria-label^="Theme:"]')!.click();
    flushSync();
    await tick();

    const items = [...document.querySelectorAll('[role^="menuitem"]')];
    const labels = items.map((item) => item.textContent?.trim() ?? '');
    expect(labels.some((label) => label.startsWith('Trash'))).toBe(false);
    expect(labels).toContain('Move to Trash…');
    const own = document.querySelector('[role="menuitemradio"] .look-swatch');
    expect(own).not.toBeNull();
  });
});
