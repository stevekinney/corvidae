/// <reference lib="dom" />
/**
 * Server HTML and hydration for MegaMenu (COR-3469): what a person opened on the unhydrated page
 * stays open when the script arrives, the second submenu entry included.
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

const { default: MegaMenu } = await import('./mega-menu.svelte');
const sourcePath = new URL('./mega-menu.svelte', import.meta.url).pathname;
const link = (id: string) => ({ id, label: id, href: `#${id}` });
const entry = (id: string) => ({ id, label: id, sections: [{ id, links: [link(id)] }] });
const props = {
  items: [{ id: 'products', label: 'Products', submenu: [entry('frontend'), entry('backend')] }],
};
await prepareSvelteServerSource(sourcePath);
// Server rendering spawns a Bun process, so it runs once at module scope, off bun's per-test clock.
const served = await renderSvelteOnServer(sourcePath, props);

/** Which `<details>` are open, the section first. */
const open = (container: HTMLElement) =>
  Array.from(container.querySelectorAll('details'), (details) => details.open);

/** The server HTML as a person left it: the section open, on its second submenu entry. */
function personChoseSecondEntry(): string {
  const page = document.createElement('div');
  page.innerHTML = served;
  const [section, first, second] = page.querySelectorAll('details');
  section!.setAttribute('open', '');
  first!.removeAttribute('open');
  second!.setAttribute('open', '');
  return page.innerHTML;
}

describe('MegaMenu hydration', () => {
  test('serves every section closed and the first submenu entry open', async () => {
    const page = hydrateServerHtml(MegaMenu, served, props);
    try {
      await tick();
      expect(open(page.container)).toEqual([false, true, false]);
      expect(page.warnings.filter((warning) => warning.includes('hydration'))).toEqual([]);
    } finally {
      await page.cleanup();
    }
  });

  test('keeps the section and the second submenu entry a person opened', async () => {
    const page = hydrateServerHtml(MegaMenu, personChoseSecondEntry(), props);
    try {
      await tick();
      await tick();
      expect(open(page.container)).toEqual([true, false, true]);
    } finally {
      await page.cleanup();
    }
  });
});
