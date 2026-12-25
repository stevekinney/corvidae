/// <reference lib="dom" />
/**
 * COR-3460: PhoneInput's server HTML shows a prefilled number under its own country, and what a
 * person enters into it is still there, and submits, after hydration.
 */
import { describe, expect, test } from 'bun:test';
import { tick } from 'svelte';

import {
  hydrateServerHtml,
  renderSvelteOnServer,
  requiredInstance,
  setupHappyDom,
} from '@lostgradient/testing';

setupHappyDom();

const { default: PhoneInput } = await import('./phone-input.svelte');

const props = {
  id: 'phone',
  label: 'Phone',
  name: 'phone',
  value: '+442079460958',
  countries: ['US' as const, 'GB' as const],
};
// Server rendering spawns a Bun process, so it runs once at module scope, off bun's per-test clock.
const html = await renderSvelteOnServer(
  new URL('./phone-input.svelte', import.meta.url).pathname,
  props,
);

/** Hydrates the server HTML in a form, after `enter` has used it as a person would. */
async function hydrateEntered(enter: (form: HTMLFormElement) => void = () => {}) {
  const form = document.createElement('form');
  const entries = () =>
    [...new FormData(form)].map(([key, value]) => [
      key,
      typeof value === 'string' ? value : value.name,
    ]);
  let served: string[][] = [];
  const hydrated = hydrateServerHtml(PhoneInput, html, props, (container) => {
    form.append(container);
    document.body.append(form);
    enter(form);
    served = entries();
  });
  await tick();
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

describe('PhoneInput hydration', () => {
  test('shows a prefilled number under its own country in server HTML', async () => {
    const result = await hydrateEntered();
    try {
      expect(result.served).toEqual([
        ['phone.country', 'GB'],
        ['phone.national', '020 7946 0958'],
      ]);
      expect(result.entries()).toEqual([...result.served, ['phone', '+442079460958']]);
    } finally {
      await result.cleanup();
    }
  });

  test('keeps a country and number entered before hydration', async () => {
    const result = await hydrateEntered((form) => {
      requiredInstance(form.querySelector('select'), HTMLSelectElement).value = 'US';
      requiredInstance(form.querySelector('input[type="tel"]'), HTMLInputElement).value =
        '4155550132';
    });
    try {
      expect(result.entries()).toEqual([
        ['phone.country', 'US'],
        ['phone.national', '(415) 555-0132'],
        ['phone', '+14155550132'],
      ]);
    } finally {
      await result.cleanup();
    }
  });
});
