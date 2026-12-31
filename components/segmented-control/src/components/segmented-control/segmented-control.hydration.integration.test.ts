/// <reference lib="dom" />
/**
 * COR-3655: a named `SegmentedControl` is native radios or checkboxes until it mounts. A form nobody
 * touched sends the same thing before and after, a chosen option that is disabled included.
 */
import { describe, expect, jest, test } from 'bun:test';
import { tick } from 'svelte';

import {
  hydrateServerHtml,
  prepareSvelteServerSource,
  renderSvelteOnServer,
  setupHappyDom,
} from '@lostgradient/testing';

setupHappyDom();

const { default: Fixture } = await import('./segmented-control-hydration.fixture.svelte');

const sourcePath = new URL('./segmented-control-hydration.fixture.svelte', import.meta.url)
  .pathname;
await prepareSvelteServerSource(sourcePath);

const days = [{ value: 'mon' }, { value: 'tue' }];
const views = [{ value: 'list' }, { value: 'board' }];
const plans = [{ value: 'old', disabled: true }, { value: 'new' }];
const served = {
  orphan: { options: days, multiple: true, chosen: ['mon', 'legacy'] },
  view: { options: views, chosen: ['list'] },
  plan: { options: plans, chosen: ['old'] },
  several: { options: plans, multiple: true, chosen: ['old', 'new'] },
  held: { options: plans, chosen: ['old'], disabled: true },
};
// Server rendering spawns a Bun process, so it runs once at module scope, off bun's per-test clock.
const html = Object.fromEntries(
  await Promise.all(
    Object.entries(served).map(
      async ([name, props]) => [name, await renderSvelteOnServer(sourcePath, props)] as const,
    ),
  ),
) as Record<keyof typeof served, string>;

/** The entries a form holding this markup sends. */
function sent(root: ParentNode): string[] {
  const form = root.querySelector('form');
  return form ? new FormData(form).getAll('plan').map(String) : [];
}

function servedEntries(markup: string): string[] {
  const container = document.createElement('div');
  container.innerHTML = markup;
  return sent(container);
}

describe('SegmentedControl before its script runs', () => {
  test('a chosen option that is disabled is sent', () => {
    expect(servedEntries(html.plan)).toEqual(['old']);
    expect(servedEntries(html.several)).toEqual(['old', 'new']);
  });

  test('a disabled control sends nothing', () => {
    expect(servedEntries(html.held)).toEqual([]);
  });

  test('only a multiple choice disables its chosen disabled option', () => {
    const disabledIn = (markup: string) => {
      const container = document.createElement('div');
      container.innerHTML = markup;
      return container.querySelector('label > input[value="old"]')?.hasAttribute('disabled');
    };
    expect(disabledIn(html.several)).toBe(true);
    // The chosen radio is its group's one Tab stop.
    expect(disabledIn(html.plan)).toBe(false);
  });

  test('mounting replaces no element and changes no role', async () => {
    for (const name of ['view', 'plan', 'several', 'held'] as const) {
      let before: Element[] = [];
      let tags: (string | null)[] = [];
      const read = (elements: Element[]) =>
        elements.map((element) => `${element.localName} ${element.getAttribute('role')}`);
      const result = hydrateServerHtml(Fixture, html[name], served[name], (container) => {
        before = Array.from(container.querySelectorAll('label, input'));
        tags = read(before);
      });
      try {
        await tick();
        const after = Array.from(result.container.querySelectorAll('label, input'));
        expect(after.length).toBe(before.length);
        expect(after.every((element, index) => element === before[index])).toBe(true);
        expect(read(after)).toEqual(tags as string[]);
      } finally {
        await result.cleanup();
      }
    }
  });

  test('a value with no option is kept when another option of a multiple choice changes', async () => {
    const result = hydrateServerHtml(Fixture, html.orphan, served.orphan, (container) => {
      container.querySelector<HTMLInputElement>('input[value="tue"]')?.click();
    });
    try {
      await tick();
      expect(sent(result.container).sort()).toEqual(['legacy', 'mon', 'tue']);
    } finally {
      await result.cleanup();
    }
  });

  test('a chosen value with no option is kept', async () => {
    const result = hydrateServerHtml(Fixture, html.orphan, served.orphan);
    try {
      await tick();
      expect(sent(result.container)).toEqual(['mon', 'legacy']);
    } finally {
      await result.cleanup();
    }
  });

  test('a value the client starts with is kept, and no change is reported', async () => {
    const onValueChange = jest.fn();
    const result = hydrateServerHtml(Fixture, html.view, {
      options: views,
      chosen: ['board'],
      onValueChange,
    });
    try {
      await tick();
      expect(sent(result.container)).toEqual(['board']);
      expect(onValueChange).toHaveBeenCalledTimes(0);
    } finally {
      await result.cleanup();
    }
  });
});
