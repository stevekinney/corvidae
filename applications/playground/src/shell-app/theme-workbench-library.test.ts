/// <reference lib="dom" />
import { setupHappyDom, waitUntil } from '@lostgradient/testing';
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

  // The look went to whichever theme was open once the new one was ready, over that theme's colors.
  test('a ready-made theme never paints the theme you switched to while it opened', async () => {
    const workbench = new ThemeWorkbenchState();
    const controller = new ThemeBuilderController({ workbench, evaluator, persistence: null });
    await controller.start();
    const target = document.createElement('div');
    document.body.append(target);
    mounted = mount(ThemeWorkbenchLibrary, { target, props: { workbench, controller } });
    flushSync();
    const mine = controller.draft!.envelope.id;
    const before = JSON.stringify(controller.draft!.envelope.overrides);
    target.querySelector<HTMLButtonElement>('button[aria-label^="Theme:"]')!.click();
    flushSync();
    await tick();
    const look = [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find((item) =>
      item.textContent?.includes('Paperback'),
    )!;
    look.click();
    void controller.switchTheme(mine);
    const overrides = () =>
      JSON.stringify(controller.library.entries[mine]!.draft.envelope.overrides);
    await waitUntil(
      () =>
        overrides() !== before || document.body.textContent.includes('Paperback was not applied'),
      { message: 'the ready-made look to be dropped or applied' },
    );
    expect(overrides()).toBe(before);
    expect(controller.draft!.envelope.id).toBe(mine);
  });
});
