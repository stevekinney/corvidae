/// <reference lib="dom" />
import { afterEach, describe, expect, mock, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { requiredInstance, setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { cleanup, fireEvent, render } = await import('@testing-library/svelte');
const { default: DurationField } = await import('./duration-field.svelte');
const { DURATION_UNITS, describeDuration, durationUnitFor, fromMilliseconds, toMilliseconds } =
  await import('./duration-units.ts');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

function numberOf(container: HTMLElement): HTMLInputElement {
  return requiredInstance(container.querySelector('input'), HTMLInputElement);
}

function unitOf(container: HTMLElement): HTMLSelectElement {
  return requiredInstance(container.querySelector('select'), HTMLSelectElement);
}

describe('DurationField', () => {
  test('the unit select spells its units out, as the fixed unit beside the number does', () => {
    const { container } = render(DurationField, {
      props: { id: 'timeout', label: 'Timeout', value: 90_000 },
    });
    const labels = [...unitOf(container).options].map((option) => option.textContent?.trim());
    expect(labels).toEqual(['milliseconds', 'seconds', 'minutes', 'hours']);
  });

  test('a unit with no name falls back to its short label', () => {
    const { container } = render(DurationField, {
      props: {
        id: 'timeout',
        label: 'Timeout',
        value: 1000,
        units: [
          { value: 's', label: 's', milliseconds: 1000 },
          { value: 'd', label: 'd', milliseconds: 86_400_000, name: 'days' },
        ],
      },
    });
    expect([...unitOf(container).options].map((option) => option.textContent?.trim())).toEqual([
      's',
      'days',
    ]);
  });

  test('shows a stored value in the largest unit that holds it whole', () => {
    const { container } = render(DurationField, {
      props: { id: 'timeout', label: 'Timeout', value: 90_000 },
    });
    expect(numberOf(container).value).toBe('90');
    expect(unitOf(container).value).toBe('s');
  });

  test('changing units keeps the duration and submits the displayed number and unit', async () => {
    const onValueChange = mock();
    const { container } = render(DurationField, {
      props: { id: 'timeout', name: 'timeout', value: 90_000, onValueChange },
    });
    const form = document.createElement('form');
    form.append(container);
    document.body.append(form);
    await fireEvent.change(unitOf(container), { target: { value: 'min' } });
    expect(numberOf(container).value).toBe('1.5');
    expect(onValueChange).not.toHaveBeenCalled();
    const submitted = new FormData(form);
    expect(submitted.get('timeout')).toBe('1.5');
    expect(submitted.get('timeout.unit')).toBe('min');
  });

  test('reports milliseconds when the number or the unit changes', async () => {
    const onValueChange = mock();
    const { container } = render(DurationField, {
      props: { id: 'timeout', label: 'Timeout', value: 30_000, onValueChange },
    });
    const input = numberOf(container);
    await fireEvent.input(input, { target: { value: '45' } });
    await fireEvent.blur(input);
    expect(onValueChange).toHaveBeenLastCalledWith(45_000);
  });

  test('reports nothing while typing by default, and each duration as it is typed with commitWhileTyping', async () => {
    const waiting = mock();
    const { container } = render(DurationField, {
      props: { id: 'timeout', label: 'Timeout', value: 30_000, onValueChange: waiting },
    });
    await fireEvent.focus(numberOf(container));
    await fireEvent.input(numberOf(container), { target: { value: '45' } });
    expect(waiting).not.toHaveBeenCalled();
    cleanup();

    const typed = mock();
    const { container: live } = render(DurationField, {
      props: {
        id: 'timeout',
        label: 'Timeout',
        value: 30_000,
        commitWhileTyping: true,
        onValueChange: typed,
      },
    });
    await fireEvent.focus(numberOf(live));
    await fireEvent.input(numberOf(live), { target: { value: '4' } });
    await fireEvent.input(numberOf(live), { target: { value: '45' } });
    expect(typed.mock.calls).toEqual([[4000], [45_000]]);
    // Emptying the number reports null, and the unit chosen stays for the next number.
    await fireEvent.input(numberOf(live), { target: { value: '' } });
    expect(typed).toHaveBeenLastCalledWith(null);
    expect(unitOf(live).value).toBe('s');
  });

  test('a unit chosen while typing counts the number that follows, and reports no value of its own', async () => {
    const typed = mock();
    const { container } = render(DurationField, {
      props: {
        id: 'timeout',
        label: 'Timeout',
        value: null,
        commitWhileTyping: true,
        onValueChange: typed,
      },
    });
    await fireEvent.change(unitOf(container), { target: { value: 'h' } });
    expect(typed).not.toHaveBeenCalled();
    await fireEvent.focus(numberOf(container));
    await fireEvent.input(numberOf(container), { target: { value: '2' } });
    expect(typed).toHaveBeenLastCalledWith(7_200_000);
  });

  test('a unit chosen and the number left without typing keeps the stored value', async () => {
    const typed = mock();
    const { container } = render(DurationField, {
      props: {
        id: 'timeout',
        label: 'Timeout',
        value: 60_000,
        commitWhileTyping: true,
        onValueChange: typed,
      },
    });
    // One minute, read in hours, is 0.017 on screen, and leaving the field must not store that.
    await fireEvent.change(unitOf(container), { target: { value: 'h' } });
    expect(numberOf(container).value).toBe('0.017');
    await fireEvent.focus(numberOf(container));
    await fireEvent.blur(numberOf(container));
    expect(typed).not.toHaveBeenCalled();
  });

  test('the number and the unit share the size', () => {
    const { container } = render(DurationField, {
      props: { id: 'timeout', label: 'Timeout', value: 1000, size: 'sm' },
    });
    expect(numberOf(container).getAttribute('data-cinder-size')).toBe('sm');
    expect(unitOf(container).classList.contains('select-size-small')).toBe(true);
  });

  test('a unit chosen by the person survives their own edit coming back', async () => {
    const { container, rerender } = render(DurationField, {
      props: { id: 'timeout', label: 'Timeout', value: 60_000 },
    });
    expect(unitOf(container).value).toBe('min');
    await fireEvent.change(unitOf(container), { target: { value: 's' } });
    expect(unitOf(container).value).toBe('s');
    expect(numberOf(container).value).toBe('60');
    // The same value arriving again keeps the chosen unit; a different one picks the unit anew.
    await rerender({ value: 60_000 });
    expect(unitOf(container).value).toBe('s');
    await rerender({ value: 7_200_000 });
    expect(unitOf(container).value).toBe('h');
  });

  test('a fixed unit is text inside the number frame, with no select (row W68 settings)', () => {
    const { container } = render(DurationField, {
      props: {
        id: 'claim-renew',
        label: 'Renew interval',
        value: 15_000,
        unit: 's',
        unitSelectable: false,
      },
    });
    expect(container.querySelector('select')).toBeNull();
    expect(numberOf(container).value).toBe('15');
    expect(container.querySelector('.cinder-number-input__adornment')?.textContent).toBe('seconds');
  });

  test('shows a placeholder for an empty duration in either unit mode without committing it', async () => {
    const onValueChange = mock();
    const { container, rerender } = render(DurationField, {
      props: {
        id: 'claim-renew',
        label: 'Renew interval',
        value: null,
        placeholder: '15',
        unit: 's',
        unitSelectable: false,
        onValueChange,
      },
    });
    const input = numberOf(container);
    expect(input.value).toBe('');
    expect(input.placeholder).toBe('15');
    await fireEvent.focus(input);
    await fireEvent.blur(input);
    expect(onValueChange).not.toHaveBeenCalled();

    await rerender({ unitSelectable: true });
    expect(numberOf(container).placeholder).toBe('15');
    await fireEvent.change(unitOf(container), { target: { value: 'min' } });
    expect(onValueChange).not.toHaveBeenCalled();
  });

  test('the unit select has its own id and name, apart from the number', () => {
    const { container } = render(DurationField, {
      props: { id: 'timeout', label: 'Timeout', value: 1000 },
    });
    expect(unitOf(container).id).toBe('timeout-unit');
    expect(numberOf(container).id).toBe('timeout');
    expect(container.querySelector('[for="timeout-unit"]')?.textContent).toContain('Timeout unit');
  });

  test('marks the number invalid with its error', () => {
    const { container } = render(DurationField, {
      props: { id: 'timeout', label: 'Timeout', value: 1000, error: 'Enter a duration.' },
    });
    expect(numberOf(container).getAttribute('aria-invalid')).toBe('true');
    expect(container.querySelector('#timeout-error')?.textContent?.trim()).toBe(
      'Enter a duration.',
    );
  });

  test('disables the number and the unit together', () => {
    const { container } = render(DurationField, {
      props: { id: 'timeout', label: 'Timeout', value: 1000, disabled: true },
    });
    expect(numberOf(container).disabled).toBe(true);
    expect(unitOf(container).disabled).toBe(true);
  });

  test('never clips the unit: its track is its content, and the select is no wider than its label needs', () => {
    const { container } = render(DurationField, {
      props: { id: 'narrow', label: 'Default time to live', value: 120_000, unit: 'min' },
    });
    const unit = unitOf(container);
    expect(unit.value).toBe('min');
    expect(unit.scrollWidth).toBeLessThanOrEqual(unit.clientWidth);
    // A unit that may shrink below its content is what clipped "min" to "m..": the unit keeps its
    // longest option's width and never shrinks, and the number is the one that gives way, down to
    // its floor, after which the unit wraps under it.
    const css = readFileSync(new URL('./duration-field.css', import.meta.url), 'utf8');
    expect(css).toMatch(
      />\s*:last-child:not\(:first-child\)\s*\{\s*flex:\s*0 0 auto;\s*inline-size:\s*max-content;/,
    );
    expect(css).toMatch(
      /\.cinder-duration-field:not\(\[data-cinder-fixed-unit\]\)\s*>\s*\.cinder-number-input-field\s*\{\s*flex:\s*1 1 min-content;\s*min-inline-size:\s*0;/,
    );
  });

  test("measures the number's floor from two digits and the placeholder's own words", () => {
    const css = readFileSync(new URL('./duration-field.css', import.meta.url), 'utf8');
    const sizer =
      /\.cinder-duration-field:not\(\[data-cinder-fixed-unit\]\)\s*>\s*\.cinder-number-input-field::after\s*\{([^}]*)\}/.exec(
        css,
      )?.[1] ?? '';
    expect(sizer).toMatch(/content:\s*'00\\A'\s+attr\(data-cinder-placeholder-text\);/);
    expect(sizer).toMatch(
      /padding-inline-end:\s*calc\(var\(--_cinder-number-input-chrome\)\s*\+\s*var\(--cinder-space-0-5\)\);/,
    );
    expect(sizer).toMatch(/block-size:\s*0;/);
    expect(sizer).toMatch(/visibility:\s*hidden;/);
    expect(sizer).toMatch(/white-space:\s*pre;/);
    // The number input's own size, touch floor included, so a 16px number is measured at 16px.
    expect(sizer).toMatch(
      /font-size:\s*max\(var\(--_cinder-input-text-size\), var\(--_cinder-field-text-floor\)\);/,
    );
    // No width of a text is typed in: an estimate is what gave "Not set" room to a field that
    // never says it, and wrapped a pair that fits.
    expect(css).not.toContain('--_cinder-duration-slot-floor');
    expect(css).not.toContain('--_cinder-duration-number-floor');
    expect(css).not.toMatch(/\.cinder-number-input__input\s*\{\s*min-inline-size/);
  });

  test('hands the placeholder to the number as the words its floor is measured from', () => {
    const unset = render(DurationField, {
      props: { id: 'limit', label: 'Limit', value: null, placeholder: 'Not set' },
    });
    const frame = unset.container.querySelector('.cinder-number-input-field');
    expect(frame?.getAttribute('data-cinder-placeholder-text')).toBe('Not set');
    expect(numberOf(unset.container).placeholder).toBe('Not set');
    cleanup();

    const plain = render(DurationField, { props: { id: 'wait', label: 'Wait', value: null } });
    expect(
      plain.container
        .querySelector('.cinder-number-input-field')
        ?.hasAttribute('data-cinder-placeholder-text'),
    ).toBe(false);
  });

  test('keeps the selectable unit directly after the capped number control on a wide row', () => {
    const css = readFileSync(new URL('./duration-field.css', import.meta.url), 'utf8');
    const fixture = readFileSync(
      new URL('./duration-field-alignment.fixture.svelte', import.meta.url),
      'utf8',
    );

    expect(css).toMatch(
      /\.cinder-duration-field\s*\{[\s\S]*?display:\s*flex;\s*flex-wrap:\s*wrap;\s*justify-content:\s*flex-start;/,
    );
    expect(css).toMatch(
      /\.cinder-duration-field\[data-cinder-fixed-unit\]\s*\{\s*display:\s*grid;\s*grid-template-columns:\s*minmax\(0,\s*1fr\);/,
    );
    expect(fixture).toContain('data-testid="wide"');
    expect(fixture).toContain('data-testid="squeezed"');
    expect(fixture).toContain('data-testid="fixed-unit"');
    expect(fixture).toContain('data-testid="large-number"');
    expect(fixture).toContain('data-testid="phone-card"');
    expect(fixture).toContain('data-testid="phone-card-not-set"');
    expect(fixture).toContain('data-testid="squeezed-not-set"');
  });
});

describe('duration units', () => {
  test('pick, convert and round', () => {
    expect(durationUnitFor(3_600_000)).toBe('h');
    expect(durationUnitFor(1500)).toBe('ms');
    expect(durationUnitFor(null)).toBe('ms');
    expect(fromMilliseconds(90_000, 'min')).toBe(1.5);
    expect(toMilliseconds(1.5, 'min', true)).toBe(90_000);
    expect(toMilliseconds(0.0005, 's', true)).toBe(1);
    expect(DURATION_UNITS.map((unit) => unit.name)).toEqual([
      'milliseconds',
      'seconds',
      'minutes',
      'hours',
    ]);
  });

  test('a custom unit list picks from its own units', () => {
    const units = [
      { value: 's', label: 's', milliseconds: 1000 },
      { value: 'd', label: 'd', milliseconds: 86_400_000 },
    ];
    expect(durationUnitFor(172_800_000, units)).toBe('d');
    expect(durationUnitFor(500, units)).toBe('s');
    expect(fromMilliseconds(172_800_000, 'd', units)).toBe(2);
  });
});

describe('describeDuration', () => {
  test.each([
    [1000, '1 second'],
    [30_000, '30 seconds'],
    [120_000, '2 minutes'],
    [90_000, '1 minute 30 seconds'],
    [3_600_000, '1 hour'],
    [5_400_000, '1 hour 30 minutes'],
    [250, '250 milliseconds'],
    [1, '1 millisecond'],
    [0, '0 seconds'],
  ])('%d ms reads %s', (milliseconds, words) => {
    expect(describeDuration(milliseconds)).toBe(words);
  });
});

describe('DurationField unit alignment (layout cannot run here)', () => {
  test('the unit aligns to the top of the number input, not the foot of its hint or error', async () => {
    const css = await Bun.file(new URL('./duration-field.css', import.meta.url)).text();
    const row = /\.cinder-duration-field \{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(row).toContain('align-items: flex-start');
    expect(row).not.toContain('align-items: flex-end');
    expect(css).toMatch(
      /:has\(\s*> \.cinder-number-input-field \.cinder-form-field__label:not\(\.cinder-sr-only\)\s*\)[^{]*\{[^}]*margin-block-start/,
    );
  });
});
