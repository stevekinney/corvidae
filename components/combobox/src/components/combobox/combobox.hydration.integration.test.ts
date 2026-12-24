/// <reference lib="dom" />
/**
 * Hydration contract for Combobox.
 *
 * The combobox input keeps its role/state wiring stable across hydration. The
 * popup-specific attributes (`aria-controls`, `aria-activedescendant`) are only
 * emitted while the listbox exists.
 */
import { describe, expect, mock, test } from 'bun:test';
import { tick } from 'svelte';

import { hydrateServerHtml, renderSvelteOnServer, setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { default: Combobox } = await import('./combobox.svelte');
const sourcePath = new URL('./combobox.svelte', import.meta.url).pathname;

const fruits = [
  { value: 'apple', label: 'Apple' },
  { value: 'apricot', label: 'Apricot' },
  { value: 'banana', label: 'Banana' },
];
const fruitProps = { id: 'fruit', label: 'Fruit', options: fruits };
// Server rendering spawns a Bun process, so it runs once at module scope, off bun's per-test clock.
const fruitHtml = await renderSvelteOnServer(sourcePath, fruitProps);
const chosenProps = { ...fruitProps, name: 'fruit', value: 'banana' };
const customProps = { ...chosenProps, customValueAllowed: true as const };
const [chosenHtml, customHtml] = await Promise.all([
  renderSvelteOnServer(sourcePath, chosenProps),
  renderSvelteOnServer(sourcePath, { ...chosenProps, customValueAllowed: true }),
]);

/** Hydrates `html` in a form after replacing the input's text, as a person typing would. */
async function hydrateTyped(
  html: string,
  props: typeof chosenProps & { customValueAllowed?: boolean; onValueChange?: () => void },
  typed: string | undefined,
) {
  const form = document.createElement('form');
  let served: [string, string][] = [];
  const entries = () =>
    [...new FormData(form)].map(([key, value]) => [
      key,
      typeof value === 'string' ? value : value.name,
    ]);
  const hydrated = hydrateServerHtml(Combobox, html, props, (container) => {
    form.append(container);
    document.body.append(form);
    if (typed !== undefined) form.querySelector('input')!.value = typed;
    served = entries() as [string, string][];
  });
  await tick();
  await tick();
  return {
    form,
    served,
    entries,
    input: form.querySelector('input')!,
    async cleanup() {
      await hydrated.cleanup();
      form.remove();
    },
  };
}

describe('Combobox hydration with a value', () => {
  test('server HTML shows the chosen label and submits it as name.text', async () => {
    const result = await hydrateTyped(chosenHtml, chosenProps, undefined);
    try {
      expect(result.served).toEqual([['fruit.text', 'Banana']]);
      expect(result.entries()).toEqual([
        ['fruit.text', 'Banana'],
        ['fruit', 'banana'],
      ]);
    } finally {
      await result.cleanup();
    }
  });

  test('commits text typed before hydration that names an option', async () => {
    const onValueChange = mock(() => {});
    const result = await hydrateTyped(chosenHtml, { ...chosenProps, onValueChange }, 'Apple');
    try {
      expect(result.entries()).toEqual([
        ['fruit.text', 'Apple'],
        ['fruit', 'apple'],
      ]);
      expect(onValueChange.mock.calls as unknown[]).toEqual([['apple']]);
    } finally {
      await result.cleanup();
    }
  });

  test('keeps refused text on screen, invalid, and never sends the old value', async () => {
    const result = await hydrateTyped(chosenHtml, chosenProps, 'Appl');
    try {
      expect(result.input.value).toBe('Appl');
      expect(result.input.getAttribute('aria-invalid')).toBe('true');
      expect(result.input.validity.customError).toBe(true);
      expect(result.entries()).toEqual([
        ['fruit.text', 'Appl'],
        ['fruit', ''],
      ]);
      result.input.focus();
      result.input.blur();
      await tick();
      expect(result.input.value).toBe('Appl');
    } finally {
      await result.cleanup();
    }
  });

  test('clears the value when the text was cleared before hydration', async () => {
    const result = await hydrateTyped(chosenHtml, chosenProps, '');
    try {
      expect(result.input.value).toBe('');
      expect(result.entries()).toEqual([
        ['fruit.text', ''],
        ['fruit', ''],
      ]);
    } finally {
      await result.cleanup();
    }
  });

  test('commits any text typed before hydration when custom values are allowed', async () => {
    const result = await hydrateTyped(customHtml, customProps, 'Kiwi');
    try {
      expect(result.input.value).toBe('Kiwi');
      expect(result.entries()).toEqual([
        ['fruit.text', 'Kiwi'],
        ['fruit', 'Kiwi'],
      ]);
    } finally {
      await result.cleanup();
    }
  });
});

describe('Combobox hydration', () => {
  test('hydrates without warnings and keeps role="combobox"', async () => {
    const result = hydrateServerHtml(Combobox, fruitHtml, fruitProps);
    // Hydration effects flush in a microtask; yield once so assertions see the settled DOM.
    await tick();

    try {
      const input = result.container.querySelector('[role="combobox"]');
      expect(input).not.toBeNull();
      expect(input?.id).toBe('fruit');

      const hydrationWarnings = result.warnings.filter((w) =>
        w.toLowerCase().includes('hydration'),
      );
      expect(hydrationWarnings).toEqual([]);
    } finally {
      await result.cleanup();
    }
  });

  test('closed combobox omits popup references before and after hydration', async () => {
    const result = hydrateServerHtml(Combobox, fruitHtml, fruitProps);
    // Hydration effects flush in a microtask; yield once so assertions see the settled DOM.
    await tick();

    try {
      expect(result.ssrHtml).not.toContain('aria-controls=');
      const input = result.container.querySelector('[role="combobox"]');
      expect(input?.hasAttribute('aria-controls')).toBe(false);
      expect(input?.getAttribute('aria-expanded')).toBe('false');
    } finally {
      await result.cleanup();
    }
  });
});
