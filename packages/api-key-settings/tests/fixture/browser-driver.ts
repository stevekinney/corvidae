import type { CatalogTransport } from '@lostgradient/backchannel/client';
import { flushSync, mount, unmount } from 'svelte';
import Browser from './Browser.svelte';
import Page from './Page.svelte';
export { flushSync, unmount };
export function mountFixture(target: Element) {
  return mount(Browser, { target });
}
/** The page alone, over the answers a test gives. */
export function mountPage(target: Element, transport: CatalogTransport) {
  return mount(Page, { target, props: { transport } });
}
