import { fireEvent, render } from '@testing-library/svelte';
import { afterEach, describe, expect, test } from 'bun:test';
import { tick } from 'svelte';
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
afterEach(cleanupNumberInput);

describe('Stepper buttons and keyboard', () => {
  test('Increment button fires onValueChange(value+step)', () => {
    const calls: Array<number | null> = [];
    const { container } = render(NumberInput, {
      props: {
        id: 'n',
        value: 1,
        step: 2,
        locale: 'en-US',
        onValueChange: (v: number | null) => calls.push(v),
      },
    });
    getIncrement(container).click();
    expect(calls).toEqual([3]);
  });

  test('a unit menu takes the steppers’ place, and picking a unit leaves the number alone', async () => {
    const units: string[] = [];
    const values: Array<number | null> = [];
    const { container } = render(NumberInput, {
      props: {
        id: 'n',
        label: 'Blur',
        value: 4,
        locale: 'en-US',
        units: [{ value: 'px' }, { value: 'rem' }],
        unit: 'px',
        onUnitChange: (next: string) => units.push(next),
        onValueChange: (next: number | null) => values.push(next),
      },
    });
    expect(container.querySelectorAll('button')).toHaveLength(0);
    const menu = container.querySelector('select')!;
    expect(menu.getAttribute('aria-label')).toBe('Blur unit');
    await fireEvent.change(menu, { target: { value: 'rem' } });
    expect(units).toEqual(['rem']);
    expect(values).toEqual([]);
    expect(getInput(container).value).toBe('4');
  });

  // An iPhone's decimal keypad has no minus key.
  test('a range that reaches below zero asks for a keyboard with a minus key', async () => {
    const { container, rerender } = render(NumberInput, {
      props: { id: 'n', value: 0, min: -10, locale: 'en-US' },
    });
    expect(getInput(container).getAttribute('inputmode')).toBe('text');
    await rerender({ min: 0 });
    expect(getInput(container).getAttribute('inputmode')).toBe('decimal');
  });

  test('Increment disabled at max', () => {
    const { container } = render(NumberInput, {
      props: { id: 'n', value: 10, max: 10, locale: 'en-US' },
    });
    expect(getIncrement(container).disabled).toBe(true);
  });

  test('Decrement fires onValueChange(value-step), disabled at min', () => {
    const calls: Array<number | null> = [];
    const { container } = render(NumberInput, {
      props: {
        id: 'n',
        value: 5,
        locale: 'en-US',
        onValueChange: (v: number | null) => calls.push(v),
      },
    });
    getDecrement(container).click();
    expect(calls).toEqual([4]);

    const { container: c2 } = render(NumberInput, {
      props: { id: 'm', value: 0, min: 0, locale: 'en-US' },
    });
    expect(getDecrement(c2).disabled).toBe(true);
  });

  test('ArrowUp / ArrowDown match increment / decrement', async () => {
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
    await fireEvent.keyDown(input, { key: 'ArrowUp' });
    await fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(calls).toEqual([6, 5]);
  });

  test('PageUp / PageDown = ±10×step', async () => {
    const calls: Array<number | null> = [];
    const { container } = render(NumberInput, {
      props: {
        id: 'n',
        value: 0,
        step: 2,
        locale: 'en-US',
        onValueChange: (v: number | null) => calls.push(v),
      },
    });
    const input = getInput(container);
    await fireEvent.keyDown(input, { key: 'PageUp' });
    await fireEvent.keyDown(input, { key: 'PageDown' });
    expect(calls).toEqual([20, 0]);
  });

  test('Home → min when finite; End → max when finite', async () => {
    const calls: Array<number | null> = [];
    const { container } = render(NumberInput, {
      props: {
        id: 'n',
        value: 5,
        min: 1,
        max: 9,
        locale: 'en-US',
        onValueChange: (v: number | null) => calls.push(v),
      },
    });
    const input = getInput(container);
    await fireEvent.keyDown(input, { key: 'Home' });
    await fireEvent.keyDown(input, { key: 'End' });
    expect(calls).toEqual([1, 9]);
  });

  test('Home / End no-op when bound is infinite', async () => {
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
    await fireEvent.keyDown(input, { key: 'Home' });
    await fireEvent.keyDown(input, { key: 'End' });
    expect(calls).toEqual([]);
  });

  test('Home/End sync editor buffer while focused — no stale-buffer revert on blur', async () => {
    const calls: Array<number | null> = [];
    const { container } = render(NumberInput, {
      props: {
        id: 'n',
        value: 5,
        min: 1,
        max: 9,
        locale: 'en-US',
        onValueChange: (v: number | null) => calls.push(v),
      },
    });
    const input = getInput(container);
    await focus(input);
    // Press Home — should commit to min AND update the editor buffer.
    await fireEvent.keyDown(input, { key: 'Home' });
    await tick();
    expect(input.value).toBe('1');
    // Blur re-parses the buffer; if buffer was stale this would revert to 5.
    await blur(input);
    expect(calls.at(-1)).toBe(1);

    // Now test End.
    await focus(input);
    await fireEvent.keyDown(input, { key: 'End' });
    await tick();
    expect(input.value).toBe('9');
    await blur(input);
    expect(calls.at(-1)).toBe(9);
  });

  test('Step from focused display, not stale value', async () => {
    const calls: Array<number | null> = [];
    const { container } = render(NumberInput, {
      props: {
        id: 'n',
        value: 0,
        locale: 'en-US',
        onValueChange: (v: number | null) => calls.push(v),
      },
    });
    const input = getInput(container);
    await focus(input);
    await type(input, '12');
    await fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(calls).toEqual([13]);
  });

  test('Refocus after stepper click', () => {
    const { container } = render(NumberInput, {
      props: { id: 'n', value: 1, locale: 'en-US' },
    });
    const input = getInput(container);
    getIncrement(container).click();
    expect(document.activeElement).toBe(input);
  });
});

describe('Stepper aria-labels include field + step magnitude', () => {
  test('with label and explicit step', () => {
    const { container } = render(NumberInput, {
      props: { id: 'n', value: 1, label: 'Quantity', step: 5, locale: 'en-US' },
    });
    expect(getIncrement(container).getAttribute('aria-label')).toBe('Increment Quantity by 5');
    expect(getDecrement(container).getAttribute('aria-label')).toBe('Decrement Quantity by 5');
  });

  test('without label falls back to magnitude-only label', () => {
    const { container } = render(NumberInput, {
      props: { id: 'n', value: 1, locale: 'en-US' },
    });
    expect(getIncrement(container).getAttribute('aria-label')).toBe('Increment by 1');
    expect(getDecrement(container).getAttribute('aria-label')).toBe('Decrement by 1');
  });
});

describe('Stepper while focused (editorBuffer sync regression)', () => {
  test('two consecutive ArrowUp presses while focused both advance value and visible text', async () => {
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
    await fireEvent.keyDown(input, { key: 'ArrowUp' });
    await fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(calls).toEqual([6, 7]);
    expect(input.value).toBe('7');
  });

  test('Stepper button click syncs visible text after focus restored', async () => {
    // After a stepper click the component refocuses the input. The visible
    // text matches the committed value once focus is back.
    const { container } = render(NumberInput, {
      props: { id: 'n', value: 5, locale: 'en-US' },
    });
    const input = getInput(container);
    getIncrement(container).click();
    await tick();
    expect(input.value).toBe('6');
  });
});

describe('isInternalValueChange stale-flag regression', () => {
  test('malformedError clears when parent writes a valid number after a malformed blur', async () => {
    // Regression: when blur commits null (malformed input), isInternalValueChange
    // was set but never cleared for the unfocused case, so the validity-sync
    // effect's !isInternalValueChange guard was always false and malformedError
    // was never cleared by a subsequent external value change.
    const { container, rerender } = render(NumberInput, {
      props: { id: 'n', value: 5, locale: 'en-US' },
    });
    const input = getInput(container);
    await focus(input);
    await type(input, 'notanumber');
    await blur(input);
    await tick();
    expect(input.getAttribute('aria-invalid')).toBe('true');

    // Parent writes a valid value — malformedError must clear.
    await rerender({ id: 'n', value: 42, locale: 'en-US' });
    await tick();
    expect(input.getAttribute('aria-invalid')).toBeNull();
  });
});

describe('Stepper at its bound and disabled frame', () => {
  test('an off stepper takes the disabled glyph colour and paints no fill, and a disabled number draws a dashed edge', async () => {
    const css = await Bun.file(new URL('./number-input.css', import.meta.url)).text();
    const rule = css.match(/\.cinder-number-input__stepper:disabled \{[^}]*\}/)?.[0] ?? '';
    expect(rule).toContain('background: transparent;');
    expect(rule).toContain('color: var(--cinder-text-disabled);');
    expect(rule).not.toContain('opacity');
    expect(css).toMatch(
      /\.cinder-input-group:has\(> \.cinder-number-input__input:disabled\) \{\s*border-style: dashed;/,
    );
    // The dividers inside the frame are dashed with it, matching the unit select beside a duration.
    expect(css).toMatch(
      /\.cinder-input-group:has\(> \.cinder-number-input__input:disabled\) \.cinder-number-input__stepper \{\s*border-inline-start-style: dashed;/,
    );
  });
});

describe('Stepper corner', () => {
  // Loupe audit round three, 2026-12-16: the round-two disabled fill is a square box on the last
  // stepper, so it painted over the group's rounded right corner and broke the edge of the field.
  // The increment stepper takes the group's radius less its border. Layout does not resolve here,
  // so the declaration is read from the stylesheet.
  test('the increment stepper rounds its outer corners so a fill stays inside the frame', async () => {
    const css = await Bun.file(new URL('./number-input.css', import.meta.url)).text();
    const rule = css.match(/\.cinder-number-input__stepper--increment \{[^}]*\}/)?.[0] ?? '';
    expect(rule).toContain(
      '--_end-radius: calc(var(--cinder-control-radius) - var(--cinder-border-width));',
    );
    expect(rule).toContain('--_start-radius: 0;');
    expect(rule).toContain(
      'border-radius: var(--_start-radius) var(--_end-radius) var(--_end-radius) var(--_start-radius);',
    );
    // Bun lowers logical corner radii to `:lang()` selectors, so the right-to-left corners are the
    // physical values swapped under `[dir='rtl']`.
    expect(css).toMatch(
      /stepper--increment:where\(\s*:is\(\[dir='rtl'\], \[dir='rtl'\] \*\)[^{]*\) \{\s*border-radius: var\(--_end-radius\) var\(--_start-radius\)/,
    );
  });
});
