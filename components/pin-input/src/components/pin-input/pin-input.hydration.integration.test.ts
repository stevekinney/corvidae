/// <reference lib="dom" />
/**
 * COR-3460: a code typed into PinInput's server HTML is still there, and submits, after hydration.
 */
import { describe, expect, mock, test } from 'bun:test';
import { tick } from 'svelte';

import {
  hydrateServerHtml,
  renderSvelteOnServer,
  requiredInstance,
  setupHappyDom,
} from '@lostgradient/testing';

setupHappyDom();

const { default: PinInput } = await import('./pin-input.svelte');

const props = { id: 'code', label: 'Code', name: 'code', value: '12' };
// Server rendering spawns a Bun process, so it runs once at module scope, off bun's per-test clock.
const html = await renderSvelteOnServer(
  new URL('./pin-input.svelte', import.meta.url).pathname,
  props,
);

/** Hydrates the server HTML in a form, after typing `typed` into it. */
async function hydrateTyped(typed: string | undefined, onValueChange = (_value: string) => {}) {
  const form = document.createElement('form');
  const entries = () =>
    [...new FormData(form)].map(([key, value]) => [
      key,
      typeof value === 'string' ? value : value.name,
    ]);
  let served: string[][] = [];
  const hydrated = hydrateServerHtml(PinInput, html, { ...props, onValueChange }, (container) => {
    form.append(container);
    document.body.append(form);
    const input = requiredInstance(form.querySelector('input'), HTMLInputElement);
    if (typed !== undefined) input.value = typed;
    served = entries();
  });
  await tick();
  return {
    entries,
    served,
    async cleanup() {
      await hydrated.cleanup();
      form.remove();
    },
  };
}

describe('PinInput hydration', () => {
  test('shows and submits a prefilled code from server HTML', async () => {
    const result = await hydrateTyped(undefined);
    try {
      expect(result.served).toEqual([['code', '12']]);
      expect(result.entries()).toEqual([['code', '12']]);
    } finally {
      await result.cleanup();
    }
  });

  test('keeps a code typed before hydration', async () => {
    const onValueChange = mock((_value: string) => {});
    const result = await hydrateTyped('987654', onValueChange);
    try {
      expect(result.entries()).toEqual([['code', '987654']]);
      expect(onValueChange.mock.calls).toEqual([['987654']]);
    } finally {
      await result.cleanup();
    }
  });
});
