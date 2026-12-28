/// <reference lib="dom" />
/**
 * COR-3672: `SchemaForm` collects its answers with a script, so the server HTML holds Submit
 * disabled until the form has mounted. A form mounted only in the browser is never held.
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

const { default: SchemaForm } = await import('./schema-form.svelte');
const { render } = await import('@testing-library/svelte');

const sourcePath = new URL('./schema-form.svelte', import.meta.url).pathname;
await prepareSvelteServerSource(sourcePath);

const schema = {
  type: 'object',
  properties: { name: { type: 'string' } },
} as const;
const enabled = { id: 'enabled', schema, value: { name: 'Ada' } };
const disabled = { ...enabled, id: 'disabled', disabled: true };
const buttonless = { ...enabled, id: 'buttonless', submitVisible: false };
// Server rendering spawns a Bun process, so it runs once at module scope, off bun's per-test clock.
const [enabledHtml, disabledHtml, buttonlessHtml] = await Promise.all([
  renderSvelteOnServer(sourcePath, enabled),
  renderSvelteOnServer(sourcePath, disabled),
  renderSvelteOnServer(sourcePath, buttonless),
]);

const submitOf = (root: ParentNode) =>
  root.querySelector<HTMLButtonElement>('button[type="submit"]');
const served = (html: string) => {
  const container = document.createElement('div');
  container.innerHTML = html;
  return submitOf(container);
};

async function hydrated(html: string, props: typeof enabled) {
  const result = hydrateServerHtml(SchemaForm, html, props);
  await tick();
  expect(result.warnings.filter((warning) => /hydration/i.test(warning))).toEqual([]);
  return result;
}

describe('SchemaForm before its script runs', () => {
  test('the server holds Submit disabled and hydration releases it', async () => {
    expect(served(enabledHtml)?.disabled).toBe(true);
    const result = await hydrated(enabledHtml, enabled);
    try {
      expect(submitOf(result.container)?.disabled).toBe(false);
    } finally {
      await result.cleanup();
    }
  });

  test('a form the caller disabled stays disabled after hydration', async () => {
    expect(served(disabledHtml)?.disabled).toBe(true);
    const result = await hydrated(disabledHtml, disabled);
    try {
      expect(submitOf(result.container)?.disabled).toBe(true);
    } finally {
      await result.cleanup();
    }
  });

  test('a hydrated form still holds Submit while it submits', async () => {
    const result = await hydrated(enabledHtml, enabled);
    try {
      result.container.querySelector('form')?.requestSubmit();
      await tick();
      expect(submitOf(result.container)?.disabled).toBe(true);
    } finally {
      await result.cleanup();
    }
  });

  test('a form with no button of its own serves a hidden disabled default button', async () => {
    const button = served(buttonlessHtml);
    expect([button?.disabled, button?.hidden]).toEqual([true, true]);
    // Without this, Firefox may serve it enabled again after a reload.
    expect(button?.getAttribute('autocomplete')).toBe('off');
    const result = await hydrated(buttonlessHtml, buttonless);
    try {
      expect(result.container.querySelectorAll('button[type="submit"]').length).toBe(0);
    } finally {
      await result.cleanup();
    }
  });

  test('a form mounted in the browser never shows a disabled Submit', () => {
    const observer = new MutationObserver(() => {});
    observer.observe(document.body, {
      subtree: true,
      attributes: true,
      attributeFilter: ['disabled'],
    });
    const { container, unmount } = render(SchemaForm, { props: { schema, id: 'client' } });
    const changed = observer
      .takeRecords()
      .filter((record) => record.target === submitOf(container));
    observer.disconnect();
    expect(submitOf(container)?.disabled).toBe(false);
    // A count: printing a failed comparison of DOM records walks the whole test document.
    expect(changed.length).toBe(0);
    unmount();
  });
});
