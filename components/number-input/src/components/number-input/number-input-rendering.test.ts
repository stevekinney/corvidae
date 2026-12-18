import { render } from '@testing-library/svelte';
import { afterEach, describe, expect, test } from 'bun:test';
import {
  blur,
  cleanupNumberInput,
  focus,
  getDecrement,
  getIncrement,
  getInput,
  type,
} from './number-input-test-helpers.ts';
import NumberInput from './number-input.svelte';
import type { NumberInputProps } from './number-input.types.ts';
afterEach(cleanupNumberInput);

test('renders a custom adornment before the steppers', () => {
  const { container } = render(NumberInput, {
    props: { id: 'amount', value: 12, adornment: 'USD' },
  });

  expect(container.querySelector('.cinder-number-input__adornment')?.textContent).toBe('USD');
});

describe('NumberInput unit and stepper order', () => {
  test('orders the steppers minus then plus', () => {
    const { container } = render(NumberInput, { props: { id: 'n', value: 2 } });
    const steppers = [...container.querySelectorAll('.cinder-number-input__stepper')];

    expect(steppers).toEqual([getDecrement(container), getIncrement(container)]);
  });

  test('places the unit right after the number, before the steppers, with the number set against it', async () => {
    const css = await Bun.file(new URL('./number-input.css', import.meta.url)).text();
    const { container } = render(NumberInput, {
      props: { id: 'n', value: 90, adornment: 'minutes' },
    });
    const adornment = container.querySelector('.cinder-number-input__adornment');

    expect(adornment?.nextElementSibling).toBe(getDecrement(container));
    expect(adornment?.parentElement?.previousElementSibling).toBe(getInput(container));
    // One alignment for every NumberInput: no end-aligned number remains, and a unit's text area
    // is sized to its value so the unit follows the digits.
    expect(css).not.toMatch(/text-align:\s*end/);
    expect(css).toMatch(
      /@supports \(field-sizing: content\)\s*\{[^@]*\.cinder-number-input__input\s*\{[^}]*field-sizing:\s*content;[^}]*inline-size:\s*auto;[^}]*flex:\s*0 1 auto;/,
    );
  });

  // The text area is only as wide as its digits, so the unit and the slack after it take the press.
  test('a press on the unit focuses the field, and does nothing while disabled', () => {
    const { container, unmount } = render(NumberInput, {
      props: { id: 'n', value: 90, adornment: 'days' },
    });
    const adornment = container.querySelector('.cinder-number-input__adornment');
    expect(document.activeElement).not.toBe(getInput(container));
    const press = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 });
    adornment?.dispatchEvent(press);
    expect(document.activeElement).toBe(getInput(container));
    expect(press.defaultPrevented).toBe(true);
    unmount();

    const disabled = render(NumberInput, {
      props: { id: 'n', value: 90, adornment: 'days', disabled: true },
    });
    disabled.container
      .querySelector('.cinder-number-input__adornment')
      ?.dispatchEvent(
        new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }),
      );
    expect(document.activeElement).not.toBe(getInput(disabled.container));
  });
});

describe('NumberInput basics', () => {
  test('sidecar includes Input styles and preserves the full stepper width', async () => {
    const [css, componentSource] = await Promise.all([
      Bun.file(new URL('./number-input.css', import.meta.url)).text(),
      Bun.file(new URL('./number-input.svelte', import.meta.url)).text(),
    ]);

    expect(css).toContain("@import '@lostgradient/input/components/input/input.css';");
    expect(css).toMatch(
      /\.cinder-input-group:has\(> \.cinder-number-input__input\)\s*> \.cinder-input-group__trailing\s*\{[^}]*max-inline-size:\s*none;/,
    );
    expect(css).toMatch(
      /\.cinder-input-group:has\(> \.cinder-number-input__input\)\s*> \.cinder-input-group__trailing\s*\{[^}]*gap:\s*0;[^}]*padding-inline:\s*0;/,
    );
    expect(css).toMatch(
      /\.cinder-number-input\[data-invalid\]\s+\.cinder-number-input__stepper\s*\{[^}]*border-inline-start-color:\s*var\(--cinder-control-border-invalid\);/,
    );
    expect(css).not.toMatch(
      /\.cinder-input-group:has\(> \.cinder-number-input__input\[aria-invalid='true'\]\)\s*\{/,
    );
    expect(componentSource).toContain("from '@lostgradient/input/components/input/index.ts';");
    expect(componentSource).not.toContain(
      "from '@lostgradient/input/components/input/input.svelte'",
    );
  });

  test('caps the field width by default with a zero-specificity rule', async () => {
    const [css, { container }] = await Promise.all([
      Bun.file(new URL('./number-input.css', import.meta.url)).text(),
      Promise.resolve(render(NumberInput, { props: { id: 'n', value: 2 } })),
    ]);

    expect(container.firstElementChild?.classList.contains('cinder-number-input-field')).toBe(true);
    expect(css).toMatch(/:where\(\.cinder-number-input-field\)\s*\{[^}]*max-inline-size:\s*10rem;/);
  });

  test('clips the group to its border and lets the text slot yield to the steppers', async () => {
    const css = await Bun.file(new URL('./number-input.css', import.meta.url)).text();

    // A disabled or at-limit stepper paints a chip; without the clip it covered the group's
    // right border and rounded corner whenever the content asked for more than the field's cap.
    expect(css).toMatch(
      /\.cinder-input-group:has\(> \.cinder-number-input__input\)\s*\{\s*overflow:\s*clip;\s*\}/,
    );
    expect(css).toMatch(
      /\.cinder-input-group:has\(> \.cinder-number-input__input\)\s*>\s*\.cinder-number-input__input\s*\{[^}]*flex:\s*1 1 0%;[^}]*min-inline-size:\s*0;/,
    );
  });

  test('names its own fixed width, so a parent can add it to the text the slot must show', async () => {
    const css = await Bun.file(new URL('./number-input.css', import.meta.url)).text();

    expect(css).toMatch(/--_cinder-number-input-stepper-size:\s*2\.25rem;/);
    expect(css).toMatch(
      /--_cinder-number-input-chrome:\s*calc\(\s*2\s*\*\s*var\(--_cinder-number-input-stepper-size\)\s*\+\s*2px\s*\+\s*var\(--cinder-space-3\)\s*\+\s*var\(--cinder-space-2\)\s*\);/,
    );
    // One figure for the stepper: the painted width and the sum both read it.
    expect(css).toMatch(
      /\.cinder-number-input__stepper\s*\{[^}]*inline-size:\s*var\(--_cinder-number-input-stepper-size\);/,
    );
    expect(css).not.toMatch(/inline-size:\s*2\.25rem/);
  });

  test("puts the placeholder's words on the field wrapper, and nothing when there is none", () => {
    const unset = render(NumberInput, {
      props: { id: 'unset', value: null, placeholder: 'Not set' },
    });
    expect(unset.container.firstElementChild?.getAttribute('data-cinder-placeholder-text')).toBe(
      'Not set',
    );

    const plain = render(NumberInput, { props: { id: 'plain', value: 2 } });
    expect(plain.container.firstElementChild?.hasAttribute('data-cinder-placeholder-text')).toBe(
      false,
    );
  });

  test('widens the cap for a field with a unit beside the number, so the digits keep their room', async () => {
    const [css, { container }] = await Promise.all([
      Bun.file(new URL('./number-input.css', import.meta.url)).text(),
      Promise.resolve(render(NumberInput, { props: { id: 'n', value: 365, adornment: 'days' } })),
    ]);

    expect(
      container.firstElementChild?.querySelector('.cinder-number-input__adornment'),
    ).not.toBeNull();
    expect(css).toMatch(
      /:where\(\.cinder-number-input-field:has\(\.cinder-number-input__adornment\)\)\s*\{[^}]*max-inline-size:\s*14rem;/,
    );
  });

  test('composes the editable control through Input', () => {
    const { container } = render(NumberInput, { props: { id: 'n', value: 2 } });

    expect(container.querySelector('.cinder-input-group')).not.toBeNull();
    expect(getInput(container).closest('.cinder-input-group')).not.toBeNull();
  });

  test('marks the outer field wrapper as a full-width layout participant', () => {
    const { container } = render(NumberInput, { props: { id: 'n', value: 2 } });
    const field = container.firstElementChild;

    expect(field?.classList.contains('cinder-input-field')).toBe(true);
    expect(field?.hasAttribute('data-cinder-full-width')).toBe(true);
  });

  test('forwards the native input attachment', () => {
    let attachedInput: HTMLInputElement | undefined;
    render(NumberInput, {
      props: {
        id: 'n',
        inputAttachment: (node: HTMLInputElement) => {
          attachedInput = node;
        },
      },
    });

    expect(attachedInput?.id).toBe('n');
  });

  test('keeps consumer layout classes on the root and the component hook on the frame', () => {
    const { container } = render(NumberInput, {
      props: {
        id: 'n',
        class: 'custom-number-input',
        style: 'accent-color: rebeccapurple',
      },
    });

    const input = getInput(container);
    expect(container.firstElementChild?.classList.contains('custom-number-input')).toBe(true);
    expect(container.querySelector('.cinder-input-group.cinder-number-input')).not.toBeNull();
    expect(container.querySelector('.cinder-input-group.custom-number-input')).toBeNull();
    expect(container.querySelector('.cinder-input-field.cinder-number-input')).toBeNull();
    expect(input.classList.contains('custom-number-input')).toBe(false);
    expect(input.getAttribute('style')).toContain('accent-color: rebeccapurple');
  });

  test('reactively forwards updated native attributes to Input', async () => {
    const { container, rerender } = render(NumberInput, {
      props: { id: 'n', placeholder: 'Initial' },
    });

    await rerender({ id: 'n', placeholder: 'Updated' });

    expect(getInput(container).getAttribute('placeholder')).toBe('Updated');
  });

  test('renders Lucide icons for the stepper controls', () => {
    const { container } = render(NumberInput, { props: { id: 'n', value: 2 } });

    expect(getIncrement(container).querySelector('svg.lucide-plus')).not.toBeNull();
    expect(getDecrement(container).querySelector('svg.lucide-minus')).not.toBeNull();
    expect(getIncrement(container).textContent?.trim()).toBe('');
    expect(getDecrement(container).textContent?.trim()).toBe('');
  });

  test('type surface excludes inherited defaultValue', () => {
    const excludesInheritedDefaultValue: 'defaultValue' extends keyof NumberInputProps
      ? false
      : true = true;

    expect(excludesInheritedDefaultValue).toBe(true);
  });

  test('renders with value formatted in en-US', () => {
    const { container } = render(NumberInput, {
      props: { id: 'n', value: 1234.5, locale: 'en-US' },
    });
    expect(getInput(container).value).toBe('1,234.5');
  });

  test('controlled value updates display', async () => {
    const { container, rerender } = render(NumberInput, {
      props: { id: 'n', value: 1, locale: 'en-US' },
    });
    expect(getInput(container).value).toBe('1');
    await rerender({ id: 'n', value: 42, locale: 'en-US' });
    expect(getInput(container).value).toBe('42');
  });

  test('per-keystroke does not commit `0.`', async () => {
    const calls: Array<number | null> = [];
    const { container } = render(NumberInput, {
      props: {
        id: 'n',
        value: null,
        locale: 'en-US',
        onValueChange: (v: number | null) => calls.push(v),
      },
    });
    const input = getInput(container);
    await focus(input);
    await type(input, '0.');
    expect(input.value).toBe('0.');
    expect(calls).toEqual([]);
  });

  test('bare `-` survives mid-typing without committing', async () => {
    const calls: Array<number | null> = [];
    const { container } = render(NumberInput, {
      props: { id: 'n', locale: 'en-US', onValueChange: (v: number | null) => calls.push(v) },
    });
    const input = getInput(container);
    await focus(input);
    await type(input, '-');
    expect(input.value).toBe('-');
    expect(calls).toEqual([]);
  });

  test('blur commits valid number and reformats', async () => {
    const calls: Array<number | null> = [];
    const { container } = render(NumberInput, {
      props: { id: 'n', locale: 'en-US', onValueChange: (v: number | null) => calls.push(v) },
    });
    const input = getInput(container);
    await focus(input);
    await type(input, '1234.5');
    await blur(input);
    expect(calls).toEqual([1234.5]);
    expect(input.value).toBe('1,234.5');
  });

  test('blur empty fires onValueChange(null)', async () => {
    const calls: Array<number | null> = [];
    const { container } = render(NumberInput, {
      props: {
        id: 'n',
        value: 5,
        locale: 'en-US',
        onValueChange: (v: number | null) => calls.push(v),
      },
    });
    const input = getInput(container);
    await focus(input);
    await type(input, '');
    await blur(input);
    expect(calls).toEqual([null]);
  });

  test('blur `0.` → 0', async () => {
    const calls: Array<number | null> = [];
    const { container } = render(NumberInput, {
      props: { id: 'n', locale: 'en-US', onValueChange: (v: number | null) => calls.push(v) },
    });
    const input = getInput(container);
    await focus(input);
    await type(input, '0.');
    await blur(input);
    expect(calls).toEqual([0]);
  });

  test('blur `.5` → 0.5', async () => {
    const calls: Array<number | null> = [];
    const { container } = render(NumberInput, {
      props: { id: 'n', locale: 'en-US', onValueChange: (v: number | null) => calls.push(v) },
    });
    const input = getInput(container);
    await focus(input);
    await type(input, '.5');
    await blur(input);
    expect(calls).toEqual([0.5]);
  });

  test('blur `+1` → 1', async () => {
    const calls: Array<number | null> = [];
    const { container } = render(NumberInput, {
      props: { id: 'n', locale: 'en-US', onValueChange: (v: number | null) => calls.push(v) },
    });
    const input = getInput(container);
    await focus(input);
    await type(input, '+1');
    await blur(input);
    expect(calls).toEqual([1]);
  });

  test('blur bare `-` → null', async () => {
    const calls: Array<number | null> = [];
    const { container } = render(NumberInput, {
      props: { id: 'n', locale: 'en-US', onValueChange: (v: number | null) => calls.push(v) },
    });
    const input = getInput(container);
    await focus(input);
    await type(input, '-');
    await blur(input);
    expect(calls).toEqual([null]);
  });
});

describe('NumberInput — required marker', () => {
  test('renders the shared required marker on a standalone NumberInput', () => {
    const { container } = render(NumberInput, {
      props: { id: 'req-number', value: null, label: 'Count', required: true },
    });
    const marker = container.querySelector('.cinder-_required-marker');
    expect(marker).not.toBeNull();
    expect(marker?.getAttribute('aria-hidden')).toBe('true');
    expect(marker?.textContent).toBe('');
  });
});
