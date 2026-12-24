/// <reference lib="dom" />
/**
 * Server HTML and hydration for Accordion (COR-3463): closed content is served, a single-open group
 * shares a native name, and hydrating keeps the item a person opened.
 */
import { describe, expect, test } from 'bun:test';
import { tick } from 'svelte';

import {
  hydrateServerHtml,
  prepareSvelteServerSource,
  renderSvelteOnServer,
  setupHappyDom,
} from '@lostgradient/testing';

setupHappyDom();

const { default: Harness } = await import('./accordion-hydration-harness.svelte');
const sourcePath = new URL('./accordion-hydration-harness.svelte', import.meta.url).pathname;
await prepareSvelteServerSource(sourcePath);
// Server rendering spawns a Bun process, so it runs once at module scope, off bun's per-test clock.
const [singleHtml, multipleHtml] = await Promise.all([
  renderSvelteOnServer(sourcePath, { initialIds: ['first'] }),
  renderSvelteOnServer(sourcePath, { multiple: true }),
]);

/** Sets the `open` attribute of each `<details>`, as the browser's own toggles would leave it. */
function asLeft(html: string, open: boolean[]): string {
  let index = 0;
  return html.replace(/<details\b[^>]*>/gu, (tag) => {
    const bare = tag.replace(/ open(="")?(?=[\s>])/u, '');
    return open[index++] ? bare.replace('<details', '<details open=""') : bare;
  });
}

async function hydrated(html: string, props: Record<string, unknown>) {
  const result = hydrateServerHtml(Harness, html, props);
  await tick();
  return {
    ...result,
    items: [...result.container.querySelectorAll('details')],
    expanded: () => result.container.querySelector('[data-testid="expanded-readout"]')?.textContent,
  };
}

const names = (html: string) =>
  [...html.matchAll(/<details\b[^>]*?\sname="([^"]+)"/gu)].map((match) => match[1]);

describe('Accordion server HTML', () => {
  test('holds every closed answer', () => {
    for (const body of ['first body', 'second body', 'third body']) {
      expect(multipleHtml).toContain(body);
    }
  });

  test('a single-open accordion shares one name and a multiple one has none', () => {
    expect(names(singleHtml)).toHaveLength(3);
    expect(new Set(names(singleHtml)).size).toBe(1);
    expect(names(multipleHtml)).toEqual([]);
  });
});

describe('Accordion hydration', () => {
  test('keeps the item a person opened in place of the served one', async () => {
    const page = await hydrated(asLeft(singleHtml, [false, true]), { initialIds: ['first'] });
    try {
      expect(page.items.map((item) => item.open)).toEqual([false, true, false]);
      expect(page.expanded()).toBe('second');
      expect(page.warnings.filter((warning) => warning.includes('hydration'))).toEqual([]);
    } finally {
      await page.cleanup();
    }
  });

  test('keeps several items a person opened in a multiple accordion', async () => {
    const page = await hydrated(asLeft(multipleHtml, [true, true]), { multiple: true });
    try {
      expect(page.items.map((item) => item.open)).toEqual([true, true, false]);
      expect(page.expanded()).toBe('first,second');
    } finally {
      await page.cleanup();
    }
  });

  test('closes a disabled item that was opened without pointer or keyboard', async () => {
    const page = await hydrated(asLeft(multipleHtml, [false, false, true]), { multiple: true });
    try {
      expect(page.items[2]?.open).toBe(false);
      expect(page.expanded()).toBe('');
    } finally {
      await page.cleanup();
    }
  });
});
