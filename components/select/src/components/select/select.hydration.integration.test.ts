/// <reference lib="dom" />
/**
 * Hydration contract for Select.
 *
 * Select wires aria/description ids derived from `id` and renders a native
 * `<select>` with one `<option>` per entry. The hydrated client must reuse the
 * exact ids the server emitted so ARIA wiring and the option list stay intact.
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

const { default: Select } = await import('./select.svelte');
const sourcePath = new URL('./select.svelte', import.meta.url).pathname;

const options = [
  { value: 'a', label: 'Option A' },
  { value: 'b', label: 'Option B' },
  { value: 'c', label: 'Option C' },
];
const fruitProps = { id: 'fruit', value: 'b', label: 'Fruit', options };
const sizedProps = {
  id: 'sized',
  value: 'a',
  label: 'Sized',
  description: 'Pick one',
  error: 'Required',
  options,
};
const listProps = { ...fruitProps, presentation: 'listbox' as const, name: 'fruit' };
await prepareSvelteServerSource(sourcePath);
// Server rendering spawns a Bun process, so it runs once at module scope, off bun's per-test clock.
const [fruitHtml, sizedHtml, listHtml] = await Promise.all([
  renderSvelteOnServer(sourcePath, fruitProps),
  renderSvelteOnServer(sourcePath, sizedProps),
  renderSvelteOnServer(sourcePath, listProps),
]);

/** Hydrates the served list after a person chose `chosen`, or nothing. */
async function hydrateList(chosen?: string) {
  const reports: string[] = [];
  const result = hydrateServerHtml(
    Select,
    listHtml,
    {
      ...listProps,
      onValueChange: (value: string) => reports.push(`change ${value}`),
      onValueChangeRequest: (value: string) => void reports.push(`request ${value}`),
    },
    (container) => {
      if (chosen === undefined) return;
      container.querySelector<HTMLInputElement>(`[type="radio"][value="${chosen}"]`)!.checked =
        true;
    },
  );
  await tick();
  await tick();
  return { ...result, reports };
}

describe('Select listbox hydration', () => {
  test('a named list is served as one group of radios, closed', () => {
    document.body.innerHTML = listHtml;
    const radios = [...document.querySelectorAll<HTMLInputElement>('#fruit-panel [name="fruit"]')];
    expect(radios.map((radio) => [radio.value, radio.checked])).toEqual([
      ['a', false],
      ['b', true],
      ['c', false],
    ]);
    expect(document.querySelector('#fruit')!.getAttribute('popovertarget')).toBe('fruit-panel');
    expect(document.querySelector('[role="listbox"], [role="option"]')).toBeNull();
    document.body.innerHTML = '';
  });

  for (const [chosen, sent, reports] of [
    [undefined, 'b', []],
    ['c', 'c', ['request c', 'change c']],
  ] as const) {
    test(`hydrates without warnings and sends "${sent}" after ${chosen ?? 'no choice'}`, async () => {
      const result = await hydrateList(chosen);
      try {
        expect(result.warnings).toEqual([]);
        expect(result.reports).toEqual([...reports]);
        const named = [...result.container.querySelectorAll<HTMLInputElement>('[name="fruit"]')];
        expect(named.map((input) => [input.type, input.value])).toEqual([['hidden', sent]]);
        expect(result.container.querySelector('#fruit')!.textContent).toContain(
          `Option ${sent.toUpperCase()}`,
        );
      } finally {
        await result.cleanup();
      }
    });
  }
});

describe('Select hydration', () => {
  test('hydrates without warnings and preserves the native select id', async () => {
    const result = hydrateServerHtml(Select, fruitHtml, fruitProps);
    // Hydration effects flush in a microtask; yield once so assertions see the settled DOM.
    await tick();

    try {
      const select = result.container.querySelector<HTMLSelectElement>('select#fruit');
      expect(select).not.toBeNull();
      expect(result.container.querySelectorAll('option')).toHaveLength(3);

      const hydrationWarnings = result.warnings.filter((w) =>
        w.toLowerCase().includes('hydration'),
      );
      expect(hydrationWarnings).toEqual([]);
    } finally {
      await result.cleanup();
    }
  });

  test('description and error ids survive hydration consistently', async () => {
    const result = hydrateServerHtml(Select, sizedHtml, sizedProps);
    // Hydration effects flush in a microtask; yield once so assertions see the settled DOM.
    await tick();

    try {
      const select = result.container.querySelector<HTMLSelectElement>('select#sized');
      const describedBy = select?.getAttribute('aria-describedby') ?? '';
      expect(describedBy).toContain('sized');
      // Every referenced description/error node exists in the hydrated tree.
      for (const referencedId of describedBy.split(/\s+/).filter(Boolean)) {
        expect(result.container.querySelector(`#${referencedId}`)).not.toBeNull();
      }
    } finally {
      await result.cleanup();
    }
  });
});
