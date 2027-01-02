/// <reference lib="dom" />
/**
 * Hydration contract for Combobox.
 *
 * The combobox input keeps its role/state wiring stable across hydration. The
 * popup-specific attributes (`aria-controls`, `aria-activedescendant`) are only
 * emitted while the listbox exists.
 */
import * as matchers from '@testing-library/jest-dom/matchers';
import { describe, expect, mock, test } from 'bun:test';
import { tick } from 'svelte';

import {
  hydrateServerHtml,
  renderSvelteOnServer,
  setupHappyDom,
  waitUntil,
} from '@lostgradient/testing';

setupHappyDom();
expect.extend(matchers);

const { reactiveProps } = await import('./reactive-props.fixture.svelte.ts');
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
const chosenHtml = await renderSvelteOnServer(sourcePath, chosenProps);
const customHtml = await renderSvelteOnServer(sourcePath, customProps);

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

const pickerProps = { ...chosenProps, presentation: 'picker' as const };
const pickerHtml = await renderSvelteOnServer(sourcePath, pickerProps);
const labelledPickerHtml = await renderSvelteOnServer(sourcePath, {
  id: 'country',
  name: 'country',
  options: fruits,
  presentation: 'picker',
  placeholder: 'Choose',
  'aria-label': 'Fallback',
  'aria-labelledby': 'country-status country-label',
});

describe('Combobox picker hydration', () => {
  test('the native fallback carries external label references before its fallback name', () => {
    document.body.innerHTML = `<span id="country-status">United States</span><span id="country-label">Country</span>${labelledPickerHtml}`;
    const fallback = document.querySelector<HTMLInputElement>('.cinder-_option-none');
    expect(fallback?.getAttribute('aria-labelledby')).toBe('country-status country-label');
    expect(fallback).toHaveAccessibleName('United States Country');
    expect(document.querySelector('#country-panel')).toHaveAccessibleName('United States Country');
    document.body.innerHTML = '';
  });

  test('a named list is served as one group of radios, closed and with no search', () => {
    document.body.innerHTML = pickerHtml;
    const radios = [...document.querySelectorAll<HTMLInputElement>('#fruit-panel [name="fruit"]')];
    expect(radios.map((radio) => [radio.value, radio.checked])).toEqual([
      ['apple', false],
      ['apricot', false],
      ['banana', true],
    ]);
    expect(document.querySelector('#fruit')!.getAttribute('popovertarget')).toBe('fruit-panel');
    expect(document.querySelector('[role="listbox"], [role="option"], #fruit-search')).toBeNull();
    document.body.innerHTML = '';
  });

  for (const [chosen, sent, reports] of [
    [undefined, 'banana', []],
    ['apple', 'apple', [['apple']]],
  ] as const) {
    test(`hydrates without warnings and sends "${sent}" after ${chosen ?? 'no choice'}`, async () => {
      const onValueChange = mock(() => {});
      const result = hydrateServerHtml(
        Combobox,
        pickerHtml,
        { ...pickerProps, onValueChange },
        (container) => {
          if (chosen === undefined) return;
          container.querySelector<HTMLInputElement>(`[type="radio"][value="${chosen}"]`)!.checked =
            true;
        },
      );
      await tick();
      await tick();
      try {
        expect(result.warnings).toEqual([]);
        expect(onValueChange.mock.calls as unknown[]).toEqual(reports.map((call) => [...call]));
        const named = [...result.container.querySelectorAll<HTMLInputElement>('[name="fruit"]')];
        expect(named.map((input) => [input.type, input.value])).toEqual([['hidden', sent]]);
      } finally {
        await result.cleanup();
      }
    });
  }
});

const emptyProps = { ...chosenProps, value: '', options: [] as typeof fruits };
const emptyHtml = await renderSvelteOnServer(sourcePath, emptyProps);
// A custom value is refused only where it names a disabled option.
const disabledProps = {
  ...customProps,
  value: '',
  options: [{ value: 'apple', label: 'Apple', disabled: true }],
};
const disabledHtml = await renderSvelteOnServer(sourcePath, disabledProps);

describe('Combobox text refused before hydration', () => {
  test('is accepted when its option arrives and is picked', async () => {
    const props = reactiveProps({ ...emptyProps });
    const result = await hydrateTyped(emptyHtml, props, 'Apple');
    try {
      expect(result.input.validity.customError).toBe(true);
      props.options = fruits;
      await tick();
      result.input.focus();
      await tick();
      pick(result.form, 'Apple');
      await tick();
      expectAccepted(result, 'Apple', 'apple');
    } finally {
      await result.cleanup();
    }
  });

  test('ends when another option is picked', async () => {
    await withRefused({ ...chosenProps }, chosenHtml, 'Appl', async (result) => {
      result.input.focus();
      await tick();
      pick(result.form, 'Apple');
      await tick();
      expectAccepted(result, 'Apple', 'apple');
    });
  });

  test('ends when a custom value is committed, the refused text included', async () => {
    await withRefused({ ...disabledProps }, disabledHtml, 'Apple', async (result, props) => {
      props.options = [];
      await tick();
      expectRefused(result, 'Apple');
      result.input.focus();
      await tick();
      result.input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await tick();
      expectAccepted(result, 'Apple', 'Apple');
    });
  });

  test('ends when the field is cleared', async () => {
    await withRefused({ ...chosenProps }, chosenHtml, 'Appl', async (result) => {
      await type(result.input, '');
      expectAccepted(result, '', '');
    });
  });

  test('ends when something else is typed', async () => {
    await withRefused({ ...chosenProps }, chosenHtml, 'Appl', async (result) => {
      await type(result.input, 'Ban');
      expect(result.input.getAttribute('aria-invalid')).toBeNull();
      // Still no option, so the ordinary unchosen-text rule holds, and blur puts it back.
      result.input.focus();
      result.input.blur();
      await tick();
      expectAccepted(result, '', '');
    });
  });

  test('ends on a form reset', async () => {
    await withRefused({ ...chosenProps }, chosenHtml, 'Appl', async (result) => {
      result.form.reset();
      await waitUntil(() => result.input.value === 'Banana');
      await tick();
      expectAccepted(result, 'Banana', 'banana');
    });
  });

  test('ends when the parent sets the value', async () => {
    await withRefused({ ...chosenProps }, chosenHtml, 'Appl', async (result, props) => {
      props.value = 'apricot';
      await tick();
      expectAccepted(result, 'Apricot', 'apricot');
    });
  });

  test('ends when the parent sets a value whose option has not arrived', async () => {
    await withRefused({ ...emptyProps }, emptyHtml, 'Appl', async (result, props) => {
      props.value = 'apple';
      await tick();
      expectAccepted(result, '', 'apple');
      props.options = fruits;
      await tick();
      expectAccepted(result, 'Apple', 'apple');
    });
  });

  test('ends, choosing the option, when one that matches the text arrives', async () => {
    const onValueChange = mock(() => {});
    await withRefused(
      { ...emptyProps, onValueChange },
      emptyHtml,
      'Apple',
      async (result, props) => {
        props.options = fruits;
        await tick();
        expectAccepted(result, 'Apple', 'apple');
        expect(onValueChange.mock.calls as unknown[]).toEqual([['apple']]);
      },
    );
  });

  test('stays while arriving options do not name the text, or name a disabled one', async () => {
    await withRefused({ ...emptyProps }, emptyHtml, 'Apple', async (result, props) => {
      for (const options of [fruits.slice(1), [{ ...fruits[0]!, disabled: true }], []]) {
        props.options = options;
        await tick();
        expectRefused(result, 'Apple');
      }
      result.input.focus();
      result.input.blur();
      await tick();
      expectRefused(result, 'Apple');
    });
  });
});

/** Hydrates with `typed` refused, on props the test can change, and cleans up. */
async function withRefused(
  initial: typeof chosenProps & { customValueAllowed?: boolean; onValueChange?: () => void },
  html: string,
  typed: string,
  check: (result: Awaited<ReturnType<typeof hydrateTyped>>, props: typeof initial) => Promise<void>,
): Promise<void> {
  const props = reactiveProps(initial);
  const result = await hydrateTyped(html, props, typed);
  try {
    expectRefused(result, typed);
    await check(result, props);
  } finally {
    await result.cleanup();
  }
}

/** The field keeps `text`, is invalid and sends no value. */
function expectRefused(result: Awaited<ReturnType<typeof hydrateTyped>>, text: string): void {
  expect(result.input.value).toBe(text);
  expect(result.input.getAttribute('aria-invalid')).toBe('true');
  expect(result.input.validity.customError).toBe(true);
  expect(result.entries()).toEqual([
    ['fruit.text', text],
    ['fruit', ''],
  ]);
}

/** Replaces the field's text as typing does. */
async function type(input: HTMLInputElement, text: string): Promise<void> {
  input.value = text;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await tick();
}

/** Presses the option labelled `label`, wherever the list is portalled. */
function pick(form: HTMLFormElement, label: string): void {
  const option = [...form.ownerDocument.querySelectorAll('[role="option"]')].find(
    (node) => node.textContent?.trim() === label,
  );
  option!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
}

/** The field shows `text`, raises no error and sends `value`. */
function expectAccepted(
  result: Awaited<ReturnType<typeof hydrateTyped>>,
  text: string,
  value: string,
): void {
  expect(result.input.value).toBe(text);
  expect(result.input.getAttribute('aria-invalid')).toBeNull();
  expect(result.input.validity.customError).toBe(false);
  expect(result.entries()).toEqual([
    ['fruit.text', text],
    ['fruit', value],
  ]);
}
