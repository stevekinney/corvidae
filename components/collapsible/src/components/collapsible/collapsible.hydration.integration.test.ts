/// <reference lib="dom" />
/**
 * Server HTML and hydration for Collapsible (COR-3463): closed content is served, and hydrating does
 * not undo what a person opened or closed on the unhydrated page.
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

const { default: Harness } = await import('./collapsible-hydration-harness.svelte');
const sourcePath = new URL('./collapsible-hydration-harness.svelte', import.meta.url).pathname;
await prepareSvelteServerSource(sourcePath);
// Server rendering spawns a Bun process, so it runs once at module scope, off bun's per-test clock.
const [closedHtml, openHtml, disabledHtml] = await Promise.all([
  renderSvelteOnServer(sourcePath, {}),
  renderSvelteOnServer(sourcePath, { initialOpen: true }),
  renderSvelteOnServer(sourcePath, { disabled: true }),
]);

async function hydrated(html: string, props: Record<string, unknown>) {
  const result = hydrateServerHtml(Harness, html, props);
  await tick();
  const read = (testId: string) =>
    result.container.querySelector(`[data-testid="${testId}"]`)?.textContent;
  const details = result.container.querySelector('details');
  if (!details) throw new Error('Expected a details element');
  return { ...result, read, details };
}

/** The server HTML as a person left it: the browser's own toggle only moves the `open` attribute. */
const personOpened = (html: string) => html.replace('<details', '<details open=""');
const personClosed = (html: string) =>
  html.replace(/(<details\b[^>]*?) open(="")?(?=[\s>])/u, '$1');

describe('Collapsible server HTML', () => {
  test('holds closed content inside a closed details', () => {
    expect(closedHtml).toContain('panel body');
    expect(closedHtml).toContain('<details');
    expect(closedHtml).toContain('<summary');
    expect(closedHtml).not.toMatch(/<details\b[^>]*\sopen\b/u);
    expect(closedHtml).not.toContain('aria-expanded');
    expect(openHtml).toMatch(/<details\b[^>]*\sopen\b/u);
  });

  test('serves a disabled trigger as aria-disabled and out of the tab order', () => {
    expect(disabledHtml).toMatch(/<summary\b[^>]*aria-disabled="true"/u);
    expect(disabledHtml).toMatch(/<summary\b[^>]*tabindex="-1"/u);
  });
});

describe('Collapsible hydration', () => {
  test('an untouched closed page hydrates closed, without warnings or callbacks', async () => {
    const page = await hydrated(closedHtml, {});
    try {
      expect(page.details.open).toBe(false);
      expect(page.read('toggle-readout')).toBe('');
      expect(page.warnings.filter((warning) => warning.includes('hydration'))).toEqual([]);
    } finally {
      await page.cleanup();
    }
  });

  test('keeps what a person opened and tells the caller', async () => {
    const page = await hydrated(personOpened(closedHtml), {});
    try {
      expect(page.details.open).toBe(true);
      expect(page.read('open-readout')).toBe('open');
      expect(page.read('toggle-readout')).toBe('true');
    } finally {
      await page.cleanup();
    }
  });

  test('keeps what a person closed and tells the caller', async () => {
    const page = await hydrated(personClosed(openHtml), { initialOpen: true });
    try {
      expect(page.details.open).toBe(false);
      expect(page.read('open-readout')).toBe('closed');
      expect(page.read('toggle-readout')).toBe('false');
    } finally {
      await page.cleanup();
    }
  });
});
