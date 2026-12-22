/// <reference lib="dom" />
import * as matchers from '@testing-library/jest-dom/matchers';
import { describe, expect, mock, spyOn, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { parse, type AtRule } from 'postcss';

import { stripCinderComponentsLayer } from '@lostgradient/component-tooling/test/css.ts';
import { requiredInstance, setupHappyDom } from '@lostgradient/testing';

// Extend Bun's expect with @testing-library/jest-dom matchers (e.g. toBeDisabled, toBeVisible).
// The cast to `Parameters<typeof expect.extend>[0]` satisfies Bun's extend signature while
// preserving the full jest-dom matcher set at runtime.
expect.extend(matchers as Parameters<typeof expect.extend>[0]);

// setupHappyDom() MUST run before any `@testing-library/svelte` import. testing-library
// reads `globalThis.document` / `window` at module-init (top-level, not inside test bodies),
// so we register happy-dom's globals first and then dynamic-import testing-library below.
setupHappyDom();

const { render, fireEvent } = await import('@testing-library/svelte');
const { default: Select } = await import('@lostgradient/select/components/select/select.svelte');
const { default: FormFieldSelectFixture } =
  await import('@lostgradient/select/test/fixtures/form-field-select-fixture.svelte');

const defaultOptions = [
  { value: 'a', label: 'Option A' },
  { value: 'b', label: 'Option B' },
  { value: 'c', label: 'Option C' },
];

function readSelectStyles(): string {
  // Strip the @layer wrapper: happy-dom does not apply layer-nested rules to
  // getComputedStyle. Inner declarations are unchanged.
  return ['native-select', 'select']
    .map((name) =>
      stripCinderComponentsLayer(
        readFileSync(
          new URL(`../../../../select/src/components/select/${name}.css`, import.meta.url),
          'utf8',
        ),
      ),
    )
    .join('\n');
}

function idsIn(container: Element): string[] {
  return Array.from(container.querySelectorAll('[id]'), (element) => element.id);
}

describe('Select', () => {
  test('marks a quiet filled boundary on native and listbox presentations', () => {
    const native = render(Select, {
      props: {
        id: 'quiet-native-select',
        value: 'one',
        options: [{ value: 'one', label: 'One' }],
        appearance: 'filled',
        quietBorder: true,
      },
    });
    expect(native.container.querySelector('select')?.hasAttribute('data-cinder-quiet-border')).toBe(
      true,
    );
    native.unmount();

    const listbox = render(Select, {
      props: {
        id: 'quiet-listbox-select',
        value: 'one',
        options: [{ value: 'one', label: 'One' }],
        presentation: 'listbox',
        appearance: 'filled',
        quietBorder: true,
      },
    });
    expect(
      listbox.container
        .querySelector('[role="combobox"]')
        ?.hasAttribute('data-cinder-quiet-border'),
    ).toBe(true);
  });

  test('a coarse pointer draws each size at its own height, under the 44px control step', () => {
    const rootValues = new Map<string, string>();
    const collect = (file: URL, inCoarseBlock: boolean): void => {
      parse(readFileSync(file, 'utf8')).walkRules(':root', (rule) => {
        const media = rule.parent?.type === 'atrule' ? (rule.parent as AtRule).params : undefined;
        if (inCoarseBlock ? media !== '(pointer: coarse)' : media !== undefined) return;
        rule.walkDecls(/^--/, (declaration) => {
          rootValues.set(declaration.prop, declaration.value);
        });
      });
    };
    // The cascade a coarse pointer sees: the tokens, the foundation, then the coarse block.
    collect(new URL(import.meta.resolve('@lostgradient/tokens/tokens-base.css')), false);
    collect(new URL(import.meta.resolve('@lostgradient/foundation/foundation.css')), false);
    collect(new URL(import.meta.resolve('@lostgradient/foundation/foundation.css')), true);

    const resolve = (value: string): string =>
      value.replace(/var\((--[\w-]+)\)/g, (_match, name: string) => {
        const next = rootValues.get(name);
        if (next === undefined) throw new Error(`${name} is not declared`);
        return resolve(next);
      });
    const heights = ['.cinder-select.select-size-small', '.cinder-select'].concat(
      '.cinder-select.select-size-large',
    );
    const stylesheet = parse(readSelectStyles());
    const drawn = heights.map((selector) => {
      let height: string | undefined;
      stylesheet.walkRules((rule) => {
        if (rule.selector !== selector) return;
        rule.walkDecls('min-height', (declaration) => {
          height = declaration.value;
        });
      });
      if (height === undefined) throw new Error(`${selector} declares no min-height`);
      return resolve(height);
    });

    expect(resolve('var(--cinder-control-height-md)')).toBe('44px');
    expect(drawn).toEqual(['1.75rem', '2rem', '2.5rem']);
  });

  test('a tap on the span around a native select, its hit area, opens the list', async () => {
    const { container } = render(Select, {
      props: { id: 'hit-area', label: 'Section', options: defaultOptions, value: 'a' },
    });
    const select = requiredInstance(container.querySelector('select'), HTMLSelectElement);
    const control = requiredInstance(select.parentElement, HTMLElement);
    const showPicker = mock(() => {});
    select.showPicker = showPicker;

    // A tap on the select itself is the platform's own; only the span around it forwards.
    await fireEvent.click(select);
    expect(showPicker).not.toHaveBeenCalled();

    await fireEvent.click(control);
    expect(showPicker).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(select);
  });

  test.each([
    ['readonly', { readonly: true }],
    ['disabled', { disabled: true }],
  ])('the hit area of a %s select opens nothing', async (name, state) => {
    const { container } = render(Select, {
      props: { id: `hit-area-${name}`, label: 'Section', options: defaultOptions, ...state },
    });
    const select = requiredInstance(container.querySelector('select'), HTMLSelectElement);
    const showPicker = mock(() => {});
    select.showPicker = showPicker;
    await fireEvent.click(requiredInstance(select.parentElement, HTMLElement));
    expect(showPicker).not.toHaveBeenCalled();
  });
  test('a native pick the request hook refuses is put back on the control', async () => {
    const onValueChange = mock((_value: string) => {});
    const { container } = render(Select, {
      props: {
        id: 'native-refuse',
        label: 'Section',
        options: defaultOptions,
        value: 'a',
        onValueChange,
        onValueChangeRequest: () => 'a',
      },
    });
    const select = requiredInstance(container.querySelector('select'), HTMLSelectElement);
    select.value = 'c';
    await fireEvent.change(select);
    expect(select.value).toBe('a');
    expect(onValueChange).not.toHaveBeenCalled();
  });

  test('renders <select id={id}> with one <option> per option in options array', () => {
    const { container } = render(Select, {
      props: { id: 'test-select', value: 'a', options: defaultOptions },
    });
    const selectEl = container.querySelector('select#test-select');
    expect(selectEl).not.toBeNull();
    // Non-null assertion is safe: the expect above would have thrown if selectEl were null.
    const optionEls = Array.from(selectEl!.querySelectorAll('option'));
    expect(optionEls.length).toBe(3);
    expect(optionEls[0]!.getAttribute('value')).toBe('a');
    expect(optionEls[0]!.textContent).toBe('Option A');
    expect(optionEls[1]!.getAttribute('value')).toBe('b');
    expect(optionEls[2]!.getAttribute('value')).toBe('c');
  });

  test('a native select draws its placeholder as a first option nobody can choose', () => {
    const { container } = render(Select, {
      props: { id: 'placeholder-native', options: defaultOptions, placeholder: 'Choose a target' },
    });
    const select = container.querySelector('select') as HTMLSelectElement;
    const first = select.options[0] as HTMLOptionElement;

    expect(select.options).toHaveLength(defaultOptions.length + 1);
    expect(first.textContent).toBe('Choose a target');
    expect(first.value).toBe('');
    expect(first.disabled).toBe(true);
    expect(first.hidden).toBe(true);
    expect(select.value).toBe('');
    expect(select.selectedOptions[0]).toBe(first);
  });

  test('a native select with a value selects it and a select without a placeholder adds no option', () => {
    const withValue = render(Select, {
      props: { id: 'placeholder-value', options: defaultOptions, value: 'b', placeholder: 'Pick' },
    });
    expect((withValue.container.querySelector('select') as HTMLSelectElement).value).toBe('b');

    const plain = render(Select, { props: { id: 'no-placeholder', options: defaultOptions } });
    expect(plain.container.querySelectorAll('select')[0]?.options).toHaveLength(
      defaultOptions.length,
    );
  });

  test('renders without a value prop (undefined unselected sentinel does not crash)', () => {
    // `value` is now optional (was required) — `$bindable()` yields undefined when
    // omitted. Rendering with no initial selection must not throw, and the native
    // <select> falls back to its first option.
    const { container } = render(Select, {
      props: { id: 'no-value-select', options: defaultOptions },
    });
    const selectEl = requiredInstance(
      container.querySelector('select#no-value-select'),
      HTMLSelectElement,
    );
    expect(selectEl).not.toBeNull();
    expect(Array.from(selectEl.querySelectorAll('option')).length).toBe(3);
    // Native <select> with no explicit selection reports the first option's value.
    expect(selectEl.value).toBe('a');
  });

  test('<select> value matches initial bound value', () => {
    const { container } = render(Select, {
      props: { id: 'test-select', value: 'b', options: defaultOptions },
    });
    const selectEl = requiredInstance(container.querySelector('select'), HTMLSelectElement);
    expect(selectEl.value).toBe('b');
  });

  test('<select> is actually disabled when disabled=true', () => {
    const { container } = render(Select, {
      props: { id: 'test-select', value: 'a', options: defaultOptions, disabled: true },
    });
    const selectEl = requiredInstance(container.querySelector('select'), HTMLSelectElement);
    // toBeDisabled() from @testing-library/jest-dom checks the native disabled attribute.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (expect(selectEl) as any).toBeDisabled();
  });

  test('label prop creates <label for={id}>', () => {
    const { container } = render(Select, {
      props: { id: 'labeled-select', value: 'a', options: defaultOptions, label: 'Choose one' },
    });
    const labelEl = container.querySelector('label[for="labeled-select"]');
    expect(labelEl).not.toBeNull();
    expect(labelEl!.textContent?.trim()).toBe('Choose one');
  });

  test('labelVisible={false} keeps the label available to assistive technology while hiding it visually', () => {
    const { container } = render(Select, {
      props: {
        id: 'hidden-label-select',
        value: 'a',
        options: defaultOptions,
        label: 'Choose one',
        labelVisible: false,
      },
    });
    const labelEl = container.querySelector('label[for="hidden-label-select"]');
    expect(labelEl).not.toBeNull();
    expect(labelEl!.textContent?.trim()).toBe('Choose one');
    expect(labelEl!.classList.contains('cinder-sr-only')).toBe(true);
  });

  test('on user change event, bound value updates', async () => {
    const { container } = render(Select, {
      props: { id: 'test-select', value: 'a', options: defaultOptions },
    });
    const selectEl = requiredInstance(container.querySelector('select'), HTMLSelectElement);
    await fireEvent.change(selectEl, { target: { value: 'c' } });
    expect(selectEl.value).toBe('c');
  });

  test('empty options: dev warning emitted and data-cinder-empty="true" on select', () => {
    const warnSpy = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { container } = render(Select, {
        props: { id: 'empty-select', value: '', options: [] },
      });
      const selectEl = container.querySelector('select#empty-select');
      expect(selectEl).not.toBeNull();
      expect(selectEl!.getAttribute('data-cinder-empty')).toBe('true');
      expect(warnSpy).toHaveBeenCalledWith(
        '[cinder/Select] options is empty — pass at least one option.',
      );
    } finally {
      warnSpy.mockRestore();
    }
  });

  test('unmatched value: dev warning emitted while retaining the native select', () => {
    const warnSpy = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { container } = render(Select, {
        props: { id: 'unmatched-select', value: 'missing', options: defaultOptions },
      });
      const selectEl = requiredInstance(
        container.querySelector('select#unmatched-select'),
        HTMLSelectElement,
      );
      expect(selectEl).not.toBeNull();
      expect(selectEl.selectedIndex).toBe(-1);
      expect(warnSpy).toHaveBeenCalledWith(
        '[cinder/Select] value "missing" does not match any option — pass a value from options or omit it.',
      );
    } finally {
      warnSpy.mockRestore();
    }
  });
});

describe('Select field-control contract', () => {
  test('description renders a <p> and is referenced by aria-describedby', () => {
    const { container } = render(Select, {
      props: { id: 'sel', value: 'a', options: defaultOptions, description: 'Pick carefully' },
    });
    const selectEl = container.querySelector('select');
    const descEl = container.querySelector('#sel-description');
    expect(descEl).not.toBeNull();
    expect(descEl!.textContent).toBe('Pick carefully');
    expect(selectEl!.getAttribute('aria-describedby')).toContain('sel-description');
  });

  test('error renders a <p> with aria-live="polite" and sets aria-invalid="true" on <select>', () => {
    const { container } = render(Select, {
      props: { id: 'sel', value: 'a', options: defaultOptions, error: 'Required field' },
    });
    const selectEl = container.querySelector('select');
    const errEl = container.querySelector('#sel-error');
    expect(errEl).not.toBeNull();
    expect(errEl!.textContent).toBe('Required field');
    expect(errEl!.getAttribute('aria-live')).toBe('polite');
    expect(selectEl!.getAttribute('aria-invalid')).toBe('true');
    expect(selectEl!.getAttribute('aria-describedby')).toContain('sel-error');
  });

  test('both description and error present: aria-describedby contains both ids in order', () => {
    const { container } = render(Select, {
      props: {
        id: 'sel',
        value: 'a',
        options: defaultOptions,
        description: 'Hint text',
        error: 'Error text',
      },
    });
    const selectEl = container.querySelector('select');
    const describedBy = selectEl!.getAttribute('aria-describedby') ?? '';
    const descIndex = describedBy.indexOf('sel-description');
    const errIndex = describedBy.indexOf('sel-error');
    expect(descIndex).toBeGreaterThanOrEqual(0);
    expect(errIndex).toBeGreaterThanOrEqual(0);
    expect(descIndex).toBeLessThan(errIndex);
  });

  test('required prop sets the native required attribute on <select>', () => {
    const { container } = render(Select, {
      props: { id: 'sel', value: 'a', options: defaultOptions, required: true },
    });
    const selectEl = container.querySelector('select');
    expect(selectEl!.hasAttribute('required')).toBe(true);
  });

  test('no description / no error: aria-describedby is absent (not empty string)', () => {
    const { container } = render(Select, {
      props: { id: 'sel', value: 'a', options: defaultOptions },
    });
    const selectEl = container.querySelector('select');
    expect(selectEl!.hasAttribute('aria-describedby')).toBe(false);
  });

  test('no error: aria-invalid is absent (not set to "false")', () => {
    const { container } = render(Select, {
      props: { id: 'sel', value: 'a', options: defaultOptions },
    });
    const selectEl = container.querySelector('select');
    expect(selectEl!.hasAttribute('aria-invalid')).toBe(false);
  });

  test('consumer-supplied aria-describedby is composed with component-generated ids', () => {
    const { container } = render(Select, {
      props: {
        id: 'sel',
        value: 'a',
        options: defaultOptions,
        description: 'Hint',
        'aria-describedby': 'external-tooltip',
      },
    });
    const selectEl = container.querySelector('select');
    const describedBy = selectEl!.getAttribute('aria-describedby') ?? '';
    expect(describedBy).toContain('sel-description');
    expect(describedBy).toContain('external-tooltip');
    expect(describedBy.indexOf('sel-description')).toBeLessThan(
      describedBy.indexOf('external-tooltip'),
    );
  });

  test('consumer-supplied aria-describedby alone (no description prop) is forwarded', () => {
    const { container } = render(Select, {
      props: {
        id: 'sel',
        value: 'a',
        options: defaultOptions,
        'aria-describedby': 'external-hint',
      },
    });
    const selectEl = container.querySelector('select');
    expect(selectEl!.getAttribute('aria-describedby')).toBe('external-hint');
  });

  test('consumer aria-invalid is preserved when no error prop is set', () => {
    const { container } = render(Select, {
      props: {
        id: 'sel',
        value: 'a',
        options: defaultOptions,
        'aria-invalid': 'true' as const,
      },
    });
    const selectEl = container.querySelector('select');
    expect(selectEl!.getAttribute('aria-invalid')).toBe('true');
  });

  test('error prop aria-invalid="true" wins over consumer aria-invalid="false"', () => {
    const { container } = render(Select, {
      props: {
        id: 'sel',
        value: 'a',
        options: defaultOptions,
        error: 'Bad value',
        'aria-invalid': 'false' as const,
      },
    });
    const selectEl = container.querySelector('select');
    expect(selectEl!.getAttribute('aria-invalid')).toBe('true');
  });

  test('empty options branch still carries aria-invalid and aria-describedby when error is set', () => {
    const warnSpy = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { container } = render(Select, {
        props: { id: 'empty-sel', value: '', options: [], error: 'Load failed' },
      });
      const selectEl = container.querySelector('select');
      expect(selectEl!.getAttribute('data-cinder-empty')).toBe('true');
      expect(selectEl!.getAttribute('aria-invalid')).toBe('true');
      expect(selectEl!.getAttribute('aria-describedby')).toContain('empty-sel-error');
    } finally {
      warnSpy.mockRestore();
    }
  });

  test('does not duplicate the shared collapsed-when-errorless rule locally', () => {
    // CIN-315 review follow-up: that rule now lives once in the shared
    // `_form-field-error.css` partial (see its own test), imported by the
    // required `cinder/styles` base — Select no longer carries its own copy.
    expect(readSelectStyles()).not.toContain(
      '.cinder-select-field__error:not([data-cinder-error])',
    );
  });
});

describe('Select context inheritance from FormField', () => {
  test('inherits FormField state when local description and error are absent', () => {
    const { container } = render(FormFieldSelectFixture, {
      props: {
        fieldId: 'ctx-select',
        fieldLabel: 'Select label',
        fieldDescription: 'Field helper',
        fieldError: 'Field error',
        fieldRequired: true,
        fieldDisabled: true,
      },
    });

    const select = requiredInstance(container.querySelector('select'), HTMLSelectElement);
    expect(select.getAttribute('aria-describedby')).toBe('ctx-select-description ctx-select-error');
    expect(select.getAttribute('aria-invalid')).toBe('true');
    expect(select.required).toBe(true);
    expect(select.disabled).toBe(true);
    expect(idsIn(container).filter((id) => id === 'ctx-select-error')).toHaveLength(1);
  });

  test('local Select description and error use distinct ids and compose with FormField context', () => {
    const { container } = render(FormFieldSelectFixture, {
      props: {
        fieldId: 'ctx-select',
        fieldLabel: 'Select label',
        fieldDescription: 'Field helper',
        fieldError: 'Field error',
        selectDescription: 'Select helper',
        selectError: 'Select error',
      },
    });

    const select = requiredInstance(container.querySelector('select'), HTMLSelectElement);
    expect(select.getAttribute('aria-describedby')).toBe(
      'ctx-select-select-description ctx-select-select-error ctx-select-description ctx-select-error',
    );
    expect(select.getAttribute('aria-invalid')).toBe('true');
    expect(container.querySelector('#ctx-select-select-description')?.textContent).toContain(
      'Select helper',
    );
    expect(container.querySelector('#ctx-select-select-error')?.textContent).toContain(
      'Select error',
    );
    expect(idsIn(container).filter((id) => id === 'ctx-select-error')).toHaveLength(1);
    expect(idsIn(container).filter((id) => id === 'ctx-select-select-error')).toHaveLength(1);
  });

  test('explicit Select required and disabled false override FormField context', () => {
    const { container } = render(FormFieldSelectFixture, {
      props: {
        fieldId: 'ctx-select',
        fieldLabel: 'Select label',
        fieldRequired: true,
        fieldDisabled: true,
        selectRequired: false,
        selectDisabled: false,
      },
    });

    const select = requiredInstance(container.querySelector('select'), HTMLSelectElement);
    expect(select.required).toBe(false);
    expect(select.disabled).toBe(false);
  });
});

describe('Select clipped value (s2#4)', () => {
  test('a native select too narrow for its value ends it in an ellipsis', () => {
    expect(readSelectStyles()).toMatch(
      /\.cinder-select:not\(\[data-cinder-presentation='listbox'\]\) \{\s*overflow: hidden;\s*white-space: nowrap;\s*text-overflow: ellipsis;\s*\}/,
    );
  });
});

describe('Select chevron indicator', () => {
  test('renders exactly one aria-hidden chevron element after the <select> for non-empty options', () => {
    const { container } = render(Select, {
      props: { id: 'cv', value: 'a', options: defaultOptions },
    });
    const chevrons = container.querySelectorAll('.cinder-select-field__chevron');
    expect(chevrons.length).toBe(1);
    expect(chevrons[0]!.getAttribute('aria-hidden')).toBe('true');
    const controlWrapper = container.querySelector('.cinder-select-field__control');
    expect(controlWrapper).not.toBeNull();
    expect(controlWrapper!.querySelector('select')).not.toBeNull();
    expect(controlWrapper!.querySelector('.cinder-select-field__chevron')).not.toBeNull();
  });

  test('renders exactly one aria-hidden chevron element for the empty-options branch', () => {
    const warnSpy = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { container } = render(Select, {
        props: { id: 'cv-empty', value: '', options: [] },
      });
      const chevrons = container.querySelectorAll('.cinder-select-field__chevron');
      expect(chevrons.length).toBe(1);
      expect(chevrons[0]!.getAttribute('aria-hidden')).toBe('true');
    } finally {
      warnSpy.mockRestore();
    }
  });
});

describe('Select — error live region', () => {
  test('the error live region is mounted before any error is set (CIN-315: FormFieldFrame defaults to errorMountedOnDemand=false)', () => {
    const { container } = render(Select, {
      props: {
        id: 'no-error-yet-select',
        value: 'a',
        label: 'Choose',
        options: [
          { value: 'a', label: 'A' },
          { value: 'b', label: 'B' },
        ],
      },
    });
    expect(container.querySelector('.cinder-select-field__error')).not.toBeNull();
  });
});

describe('Select — required marker', () => {
  test('renders the shared required marker on a standalone Select', () => {
    const { container } = render(Select, {
      props: {
        id: 'req-select',
        value: 'a',
        label: 'Choose',
        required: true,
        options: [
          { value: 'a', label: 'A' },
          { value: 'b', label: 'B' },
        ],
      },
    });
    const marker = container.querySelector('.cinder-_required-marker');
    expect(marker).not.toBeNull();
    expect(marker?.getAttribute('aria-hidden')).toBe('true');
    expect(marker?.textContent).toBe('');
  });
});

describe('Select — docked listbox sheet geometry', () => {
  test('lets the docked panel restore the shared floating surface viewport width', () => {
    const styles = readSelectStyles();
    const docked =
      /\.cinder-select__panel\.cinder-popover\[data-cinder-sheet='docked'\]\s*\{([^}]*)\}/.exec(
        styles,
      )?.[1];
    expect(docked).toContain('max-inline-size: none');
  });
});

describe('Select — accent tone', () => {
  test('marks the field only when the tone is accent, and the accent colours the value', () => {
    const accent = render(Select, {
      props: { id: 'tone-accent', label: 'Agent', options: defaultOptions, tone: 'accent' },
    });
    expect(
      accent.container.querySelector('.cinder-select-field')?.getAttribute('data-cinder-tone'),
    ).toBe('accent');
    accent.unmount();

    const plain = render(Select, {
      props: { id: 'tone-default', label: 'Agent', options: defaultOptions },
    });
    expect(
      plain.container.querySelector('.cinder-select-field')?.hasAttribute('data-cinder-tone'),
    ).toBe(false);

    const styles = readSelectStyles();
    const block = styles.slice(
      styles.indexOf(".cinder-select-field[data-cinder-tone='accent'] .cinder-select {"),
    );
    expect(block.slice(0, block.indexOf('}'))).toContain('color: var(--cinder-accent-text)');
  });
});

describe('Select — ghost variant', () => {
  test('a native ghost select carries the variant on the control and its field', () => {
    const { container } = render(Select, {
      props: { id: 'ghost-native', label: 'Agent', options: defaultOptions, variant: 'ghost' },
    });
    expect(container.querySelector('select')?.classList.contains('select-variant-ghost')).toBe(
      true,
    );
    expect(
      container.querySelector('.cinder-select-field')?.classList.contains('select-variant-ghost'),
    ).toBe(true);
  });

  test('the default variant is the bordered select', () => {
    const { container } = render(Select, {
      props: { id: 'bordered', label: 'Agent', options: defaultOptions },
    });
    expect(container.querySelector('select')?.classList.contains('select-variant-default')).toBe(
      true,
    );
  });

  test('ghost has no border or fill at rest, a neutral hover tint and the chevron kept', () => {
    const styles = readSelectStyles();
    const rest = styles.slice(styles.indexOf('.cinder-select.select-variant-ghost {'));
    const restBlock = rest.slice(0, rest.indexOf('}'));
    // A faint resting wash (not a fully bare trigger), so it still reads as pressable.
    expect(restBlock).toContain(
      'background-color: color-mix(in oklch, var(--cinder-border-ink), transparent 92%)',
    );
    expect(restBlock).toContain('border-color: transparent');
    expect(styles).toContain('.cinder-select.select-variant-ghost:hover:not(:disabled)');
    expect(styles).toContain(".cinder-select.select-variant-ghost[aria-expanded='true']");
    expect(styles).toContain('color-mix(in oklch, var(--cinder-border-ink), transparent 84%)');
    // The chevron is repositioned, never removed.
    expect(styles).toContain('.cinder-select.select-variant-ghost + .cinder-select-field__chevron');
    expect(styles).not.toMatch(/ghost'\] \+ \.cinder-select-field__chevron \{[^}]*display:\s*none/);
  });

  test('a ghost select can shrink inside a flex row and caps its trigger at the field, so a composer at phone width never overflows (row 02u)', () => {
    const styles = readSelectStyles();
    const fieldBlock = styles
      .slice(styles.indexOf('.cinder-select-field.select-variant-ghost {'))
      .split('}')[0];
    expect(fieldBlock).toContain('min-inline-size: 0');
    expect(fieldBlock).toContain('max-inline-size: 100%');
    const controlBlock = styles
      .slice(styles.indexOf('.cinder-select-field.select-variant-ghost .cinder-select {'))
      .split('}')[0];
    expect(controlBlock).toContain('max-inline-size: 100%');
    expect(controlBlock).toContain('min-inline-size: 0');
  });

  // COR-2489: on Home's Start a chat the quiet Select's text started 11px inside the field edge (its
  // 10px inline padding and a var(--cinder-border-width) transparent border), out of line with the text above it.
  test('a ghost select that leads its row has a zero text inset: the pull-back is its padding and border', () => {
    const styles = readSelectStyles();
    const rest = styles.slice(styles.indexOf('.cinder-select.select-variant-ghost {'));
    const restBlock = rest.slice(0, rest.indexOf('}'));
    const leadingPadding = /padding-inline:\s*(var\(--cinder-pad-control\))\s/.exec(restBlock)?.[1];
    expect(leadingPadding).toBe('var(--cinder-pad-control)');
    // Every select is drawn inside a 1px border, transparent on the ghost.
    const base = styles.slice(styles.indexOf('.cinder-select {'));
    expect(base.slice(0, base.indexOf('}'))).toContain(
      'border: var(--cinder-border-width) solid var(--cinder-control-border)',
    );

    const flush =
      /\.cinder-select-field\.select-variant-ghost\[data-cinder-flush\]\s+\.cinder-select-field__control \{([^}]*)\}/.exec(
        styles,
      )?.[1];
    expect(flush).toContain(`margin-inline-start: calc(-1 * (${leadingPadding} + 1px));`);
    // Opt-in, and the control moves, not the field, so a label or a message keeps the edge and a
    // ghost select after another control keeps its place.
    expect(styles).not.toMatch(
      /\.cinder-select-field\.select-variant-ghost(:first-child)? \{[^}]*margin-inline-start/,
    );
  });

  test('flush marks only a ghost select, and is off by default', () => {
    const flush = render(Select, {
      props: {
        id: 'flush',
        label: 'Agent',
        options: defaultOptions,
        variant: 'ghost',
        flush: true,
      },
    });
    expect(
      flush.container.querySelector('.cinder-select-field')?.hasAttribute('data-cinder-flush'),
    ).toBe(true);
    flush.unmount();
    const plain = render(Select, {
      props: { id: 'plain', label: 'Agent', options: defaultOptions, variant: 'ghost' },
    });
    expect(
      plain.container.querySelector('.cinder-select-field')?.hasAttribute('data-cinder-flush'),
    ).toBe(false);
    plain.unmount();
    const bordered = render(Select, {
      props: { id: 'bordered', label: 'Agent', options: defaultOptions, flush: true },
    });
    expect(
      bordered.container.querySelector('.cinder-select-field')?.hasAttribute('data-cinder-flush'),
    ).toBe(false);
  });

  test('the ghost focus ring wraps the whole control through the shared ring, border transparent', () => {
    const styles = readSelectStyles();
    expect(styles).toContain('box-shadow: var(--_cinder-focus-ring-shadow)');
    // The shared focus rule keeps the border transparent so the ring never stacks on it.
    const focus = styles.slice(styles.indexOf('.cinder-select:focus-visible {'));
    expect(focus.slice(0, focus.indexOf('}'))).toContain('border-color: transparent');
  });
});

describe('Select — onValueChange on the native presentation', () => {
  test('is called with the new value alongside a consumer onchange', async () => {
    const onValueChange = spyOn({ call: (_value: string) => {} }, 'call');
    const onchange = spyOn({ call: () => {} }, 'call');
    const { container } = render(Select, {
      props: {
        id: 'native-change',
        label: 'Agent',
        options: defaultOptions,
        onValueChange,
        onchange,
      },
    } as never);
    const select = requiredInstance(container.querySelector('select'), HTMLSelectElement);
    select.value = 'b';
    await fireEvent.change(select);
    expect(onValueChange).toHaveBeenCalledWith('b');
    expect(onchange).toHaveBeenCalledTimes(1);
  });
});

describe('Select label height (row 74d)', () => {
  test('the label takes the form-field label line height, so a Select beside an Input lines up', () => {
    const rule = /\.cinder-select-field__label \{([^}]*)\}/s.exec(readSelectStyles())?.[1] ?? '';
    expect(rule).not.toContain('line-height');
  });
});

describe('Select read-only presentation', () => {
  test('draws the value as plain text with no border, fill or chevron', () => {
    const styles = readSelectStyles();
    const rule = styles.match(
      /\.cinder-select\[aria-readonly='true'\]:not\(:disabled\):not\(\[aria-disabled='true'\]\)\s*\{([^}]*)\}/,
    );
    expect(rule).not.toBeNull();
    expect(rule![1]).toContain('background-color: transparent');
    expect(rule![1]).toContain('border-color: transparent');
    expect(styles).toMatch(
      /\[aria-readonly='true'\]:not\(:disabled\):not\(\[aria-disabled='true'\]\)\s*\+ \.cinder-select-field__chevron\s*\{\s*display: none;/,
    );
  });

  test('keeps the label at normal weight', () => {
    expect(readSelectStyles()).toMatch(
      /\.cinder-select-field__label\s*\{\s*font-weight: var\(--cinder-font-normal\);/,
    );
  });
});

describe('Select — width', () => {
  function widthOf(props: Record<string, unknown>): string | null | undefined {
    const { container, unmount } = render(Select, {
      props: { id: 'width-select', label: 'Agent', options: defaultOptions, ...props },
    });
    const width = container
      .querySelector('.cinder-select-field')
      ?.getAttribute('data-cinder-width');
    unmount();
    return width;
  }

  test('marks the field root with how wide it is, fill by default', () => {
    expect(widthOf({})).toBe('fill');
    expect(widthOf({ width: 'fill' })).toBe('fill');
    expect(widthOf({ width: 'auto' })).toBe('auto');
  });

  test('marks the root the same way in the listbox presentation', () => {
    expect(widthOf({ presentation: 'listbox' })).toBe('fill');
    expect(widthOf({ presentation: 'listbox', width: 'auto' })).toBe('auto');
  });
});

describe('Select listbox trigger overflow', () => {
  test('the trigger text row clips so a long value ends in its ellipsis at a large text size', () => {
    const css = readSelectStyles();
    const rule = /\.cinder-select__text \{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(rule).toContain('min-inline-size: 0');
    // Only the inline axis is clipped: `overflow: hidden` also clipped the block axis, which cut
    // the value off at a large text size (UI-223).
    expect(rule).toContain('overflow-x: clip');
    expect(rule).toContain('overflow-y: visible');
    expect(rule).not.toMatch(/overflow:\s*hidden/);
  });
});

describe('Select loading and placeholder', () => {
  for (const presentation of ['native', 'listbox'] as const) {
    test(`loading disables the ${presentation} control, marks it busy and flags the field for the spinner`, () => {
      const { container } = render(Select, {
        props: {
          id: `loading-${presentation}`,
          label: 'Model',
          presentation,
          placeholder: 'Loading models',
          options: [],
          loading: true,
        },
      });
      const control = container.querySelector(`#loading-${presentation}`)!;
      expect(control.hasAttribute('disabled')).toBe(true);
      expect(control.getAttribute('aria-busy')).toBe('true');
      expect(
        container.querySelector('.cinder-select-field')?.hasAttribute('data-cinder-loading'),
      ).toBe(true);
    });
  }

  test('a select that is not loading is neither busy nor flagged', () => {
    const { container } = render(Select, {
      props: { id: 'idle', label: 'Model', options: defaultOptions },
    });
    const control = container.querySelector('#idle')!;
    expect(control.hasAttribute('aria-busy')).toBe(false);
    expect(control.hasAttribute('disabled')).toBe(false);
    expect(
      container.querySelector('.cinder-select-field')?.hasAttribute('data-cinder-loading'),
    ).toBe(false);
  });

  test('a native select showing its empty-value placeholder reads in the muted placeholder colour', () => {
    const styles = readSelectStyles();
    expect(styles).toMatch(
      /\.cinder-select:not\(\[data-cinder-presentation='listbox'\]\):has\(option\[value=''\]:checked\)\s*\{\s*color:\s*var\(--cinder-text-muted\);/,
    );
    expect(styles).toMatch(/\.cinder-select option\s*\{\s*color:\s*var\(--cinder-text-default\);/);
  });
});

describe('Select round-three layout pins', () => {
  // A prefix or mark taller than the value's line, at a large text size, made the row spill past
  // its own box (UI-223). The row is at least as tall as its tallest part.
  test('the trigger text row is at least as tall as its content', async () => {
    const css = await Bun.file(
      new URL('../../../../select/src/components/select/select.css', import.meta.url),
    ).text();
    expect(css).toMatch(/\.cinder-select__text\s*\{[^}]*min-block-size:\s*max-content;/);
  });
});
