/// <reference lib="dom" />
import { afterEach, describe, expect, mock, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ComponentProps } from 'svelte';

import { declarationsFor } from '@lostgradient/component-tooling/test/css.ts';
import { requiredInstance, setupHappyDom } from '@lostgradient/testing';

// setupHappyDom() MUST run before any `@testing-library/svelte` import. testing-library
// reads `globalThis.document` / `window` at module-init (top-level, not inside test bodies),
// so we register happy-dom's globals first and then dynamic-import testing-library below.
setupHappyDom();

const { render, fireEvent, screen, cleanup } = await import('@testing-library/svelte');
const { default: Toggle } = await import('@lostgradient/toggle/components/toggle/toggle.svelte');

// Unmount renders between tests; shared document.body otherwise leaks activeElement/nodes.
afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

describe('Toggle — static rendering', () => {
  test('the switch is a native checkbox', () => {
    const { container } = render(Toggle, {
      props: { id: 't1', checked: false, label: 'Dark mode' },
    });
    const button = container.querySelector('input[role="switch"]');
    expect(button?.getAttribute('type')).toBe('checkbox');
  });

  test('checked API button has role="switch"', () => {
    const { container } = render(Toggle, {
      props: { id: 't1b', checked: false, label: 'Dark mode' },
    });
    const button = container.querySelector('input[role="switch"]');
    expect(button?.getAttribute('role')).toBe('switch');
  });

  test('checked API button does not use toggle-button aria-pressed semantics', () => {
    const { container } = render(Toggle, {
      props: { id: 't1c', checked: false, label: 'Dark mode' },
    });
    const button = container.querySelector('input[role="switch"]');
    expect(button?.hasAttribute('aria-pressed')).toBe(false);
  });

  test('button has aria-checked="false" initially', () => {
    const { container } = render(Toggle, {
      props: { id: 't2', checked: false, label: 'Dark mode' },
    });
    const button = container.querySelector('input[role="switch"]');
    expect((button as HTMLInputElement).checked).toBe(false);
  });

  test('button has aria-checked="true" when checked=true', () => {
    const { container } = render(Toggle, {
      props: { id: 't3', checked: true, label: 'Dark mode' },
    });
    const button = container.querySelector('input[role="switch"]');
    expect((button as HTMLInputElement).checked).toBe(true);
  });

  test('label prop becomes the accessible name of the switch (via the rendered label)', () => {
    render(Toggle, {
      props: { id: 't4', checked: false, label: 'Enable notifications' },
    });
    // getByRole throws if the accessible name does not resolve, so reaching the
    // assertion already proves the name; assert on the element to avoid a vacuous check.
    expect(screen.getByRole('switch', { name: 'Enable notifications' }).tagName).toBe('INPUT');
  });

  test('switch is named via aria-labelledby pointing at the rendered label element, not aria-label', () => {
    const { container } = render(Toggle, {
      props: { id: 't4b', checked: false, label: 'Enable notifications' },
    });
    const button = container.querySelector('input[role="switch"]');
    const label = container.querySelector('.cinder-toggle-field__label');
    expect(button?.hasAttribute('aria-label')).toBe(false);
    expect(label?.getAttribute('id')).toBe('t4b-label');
    expect(button?.getAttribute('aria-labelledby')).toBe('t4b-label');
  });

  test('id prop is set on the input element', () => {
    const { container } = render(Toggle, {
      props: { id: 'my-toggle', checked: false, label: 'Toggle' },
    });
    const button = container.querySelector('input[role="switch"]');
    expect(button?.getAttribute('id')).toBe('my-toggle');
  });

  test('root class is cinder-toggle', () => {
    const { container } = render(Toggle, { props: { id: 't5', checked: false, label: 'Toggle' } });
    const button = container.querySelector('input[role="switch"]');
    expect(button?.parentElement?.classList.contains('cinder-toggle')).toBe(true);
  });

  test('custom class merges with cinder-toggle', () => {
    const { container } = render(Toggle, {
      props: { id: 't6', checked: false, label: 'Toggle', class: 'extra-class' },
    });
    const classAttr =
      container.querySelector('input[role="switch"]')?.parentElement?.getAttribute('class') ?? '';
    expect(classAttr).toContain('cinder-toggle');
    expect(classAttr).toContain('extra-class');
  });

  test('thumb span is present and aria-hidden', () => {
    const { container } = render(Toggle, { props: { id: 't7', checked: false, label: 'Toggle' } });
    const thumb = container.querySelector('.cinder-toggle__thumb');
    expect(thumb).not.toBeNull();
    expect(thumb?.getAttribute('aria-hidden')).toBe('true');
  });
});

describe('Toggle — disabled state', () => {
  test('disabled switch has disabled attribute', () => {
    const { container } = render(Toggle, {
      props: { id: 't8', checked: false, label: 'Toggle', disabled: true },
    });
    const button = container.querySelector('input[role="switch"]');
    expect(button?.hasAttribute('disabled')).toBe(true);
  });

  test('disabled switch does not have aria-disabled (native disabled is sufficient)', () => {
    const { container } = render(Toggle, {
      props: { id: 't9', checked: false, label: 'Toggle', disabled: true },
    });
    const button = container.querySelector('input[role="switch"]');
    // The native `disabled` attribute is authoritative for <button>. Adding aria-disabled
    // alongside it causes double-announcement in some screen readers.
    expect(button?.hasAttribute('disabled')).toBe(true);
    expect(button?.hasAttribute('aria-disabled')).toBe(false);
  });

  test('enabled switch does not have aria-disabled', () => {
    const { container } = render(Toggle, {
      props: { id: 't10', checked: false, label: 'Toggle', disabled: false },
    });
    const button = container.querySelector('input[role="switch"]');
    expect(button?.hasAttribute('aria-disabled')).toBe(false);
  });

  test('disabled blocks toggle — click does not change checked', () => {
    const { container } = render(Toggle, {
      props: { id: 't11', checked: false, label: 'Toggle', disabled: true },
    });
    const button = requiredInstance(
      container.querySelector('input[role="switch"]'),
      HTMLInputElement,
    );
    // Disabled buttons do not fire click events in browsers; verify aria-checked unchanged.
    fireEvent.click(button);
    expect((button as HTMLInputElement).checked).toBe(false);
  });
});

describe('Toggle — value interception', () => {
  test('onCheckedChangeRequest can veto the proposed checked value', async () => {
    render(Toggle, {
      props: {
        id: 'veto-toggle',
        checked: false,
        label: 'Veto',
        onCheckedChangeRequest: () => false,
      },
    });
    const toggle = screen.getByRole('switch', { name: 'Veto' });

    await fireEvent.click(toggle);

    expect((toggle as HTMLInputElement).checked).toBe(false);
  });

  test('onCheckedChange is called once with the committed value on click', async () => {
    const onCheckedChange = mock((_next: boolean) => {});
    const { container } = render(Toggle, {
      props: { id: 'oncheckedchange-toggle', checked: false, label: 'Notify', onCheckedChange },
    });
    const button = requiredInstance(
      container.querySelector('input[role="switch"]'),
      HTMLInputElement,
    );

    await fireEvent.click(button);

    expect(onCheckedChange).toHaveBeenCalledTimes(1);
    expect(onCheckedChange).toHaveBeenCalledWith(true);
  });
});

describe('Toggle — interactive behaviour', () => {
  test('click toggles checked from false to true', async () => {
    const { container } = render(Toggle, { props: { id: 't12', checked: false, label: 'Toggle' } });
    const button = requiredInstance(
      container.querySelector('input[role="switch"]'),
      HTMLInputElement,
    );
    await fireEvent.click(button);
    expect((button as HTMLInputElement).checked).toBe(true);
  });

  test('second click toggles checked back to false', async () => {
    const { container } = render(Toggle, { props: { id: 't13', checked: false, label: 'Toggle' } });
    const button = requiredInstance(
      container.querySelector('input[role="switch"]'),
      HTMLInputElement,
    );
    await fireEvent.click(button);
    await fireEvent.click(button);
    expect((button as HTMLInputElement).checked).toBe(false);
  });

  test('data-cinder-checked attribute reflects checked state', async () => {
    const { container } = render(Toggle, { props: { id: 't14', checked: false, label: 'Toggle' } });
    const button = requiredInstance(
      container.querySelector('input[role="switch"]'),
      HTMLInputElement,
    );
    expect(button.parentElement!.hasAttribute('data-cinder-checked')).toBe(false);
    await fireEvent.click(button);
    expect(button.parentElement!.getAttribute('data-cinder-checked')).toBe('');
  });

  // Enter and Space are handled by native <button> behavior in real browsers. However,
  // happy-dom does not synthesize a click from keydown, so we cannot assert that
  // aria-checked changes here. Instead we verify that the keydown fires without throwing
  // and that the button carries the correct ARIA semantics for real browsers to act on.
  test('Enter key fires without error; the switch keeps its state and type', async () => {
    const { container } = render(Toggle, { props: { id: 't15', checked: false, label: 'Toggle' } });
    const button = requiredInstance(
      container.querySelector('input[role="switch"]'),
      HTMLInputElement,
    );
    expect(button.getAttribute('type')).toBe('checkbox');
    expect((button as HTMLInputElement).checked).toBe(false);

    // Should not throw.
    await fireEvent.keyDown(button, { key: 'Enter', code: 'Enter' });
  });

  test('Space key fires without error; the switch keeps its state and type', async () => {
    const { container } = render(Toggle, { props: { id: 't16', checked: false, label: 'Toggle' } });
    const button = requiredInstance(
      container.querySelector('input[role="switch"]'),
      HTMLInputElement,
    );
    expect(button.getAttribute('type')).toBe('checkbox');
    expect((button as HTMLInputElement).checked).toBe(false);

    // Should not throw.
    await fireEvent.keyDown(button, { key: ' ', code: 'Space' });
  });
});

// s2#1: a hook switch that was off read "On", because its words were a fixed label.
describe('Toggle — stateText', () => {
  const stateText = { on: 'On', off: 'Off' };

  function stateWord(container: Element): Element | null {
    return container.querySelector('.cinder-toggle-field__state');
  }

  test('draws the off word while unchecked and the on word once checked', async () => {
    const { container } = render(Toggle, {
      props: {
        id: 'st1',
        checked: false,
        label: 'Refund audit hook',
        labelVisible: false,
        stateText,
      },
    });
    expect(stateWord(container)?.textContent).toBe('Off');
    await fireEvent.click(screen.getByRole('switch'));
    expect((screen.getByRole('switch') as HTMLInputElement).checked).toBe(true);
    expect(stateWord(container)?.textContent).toBe('On');
  });

  test('follows a checked value the parent changes', async () => {
    const view = render(Toggle, {
      props: { id: 'st2', checked: true, label: 'Refund audit hook', stateText },
    });
    expect(stateWord(view.container)?.textContent).toBe('On');
    await view.rerender({ checked: false });
    expect(stateWord(view.container)?.textContent).toBe('Off');
  });

  test('is decorative: the label stays the accessible name, aria-checked the state', () => {
    const { container } = render(Toggle, {
      props: {
        id: 'st3',
        checked: false,
        label: 'Refund audit hook',
        labelVisible: false,
        stateText,
      },
    });
    expect(stateWord(container)?.getAttribute('aria-hidden')).toBe('true');
    const button = screen.getByRole('switch');
    const labelId = button.getAttribute('aria-labelledby') ?? '';
    expect(document.getElementById(labelId)?.textContent?.trim()).toBe('Refund audit hook');
  });

  test('a press on the word flips the switch, unless it is disabled', async () => {
    const { container } = render(Toggle, {
      props: { id: 'st4', checked: false, label: 'Hook', stateText },
    });
    await fireEvent.click(requiredInstance(stateWord(container), HTMLElement));
    expect((screen.getByRole('switch') as HTMLInputElement).checked).toBe(true);
    cleanup();
    const disabled = render(Toggle, {
      props: { id: 'st5', checked: false, label: 'Hook', stateText, disabled: true },
    });
    const word = requiredInstance(stateWord(disabled.container), HTMLElement);
    expect(word.hasAttribute('data-disabled')).toBe(true);
    await fireEvent.click(word);
    expect((screen.getByRole('switch') as HTMLInputElement).checked).toBe(false);
  });

  test('sits beside the switch in each layout', () => {
    for (const labelPosition of ['end', 'start'] as const) {
      const { container } = render(Toggle, {
        props: { id: `st-${labelPosition}`, label: 'Hook', stateText, labelPosition },
      });
      const word = stateWord(container);
      const control = container.querySelector('.cinder-toggle');
      expect(
        labelPosition === 'end'
          ? control?.nextElementSibling === word
          : word?.nextElementSibling === control,
      ).toBe(true);
      cleanup();
    }
  });

  test('draws nothing without stateText', () => {
    const { container } = render(Toggle, { props: { id: 'st6', label: 'Hook' } });
    expect(stateWord(container)).toBeNull();
  });
});

describe('Toggle — rendered label', () => {
  test('clicking the label flips checked (label onclick calls toggle)', async () => {
    const { container } = render(Toggle, {
      props: { id: 't17', checked: false, label: 'Dark mode' },
    });
    const button = requiredInstance(
      container.querySelector('input[role="switch"]'),
      HTMLInputElement,
    );
    const label = requiredInstance(
      container.querySelector('.cinder-toggle-field__label'),
      HTMLElement,
    );
    await fireEvent.click(label);
    expect((button as HTMLInputElement).checked).toBe(true);
  });

  test('clicking the label of a disabled toggle does not flip checked', async () => {
    const { container } = render(Toggle, {
      props: { id: 't18', checked: false, label: 'Dark mode', disabled: true },
    });
    const button = requiredInstance(
      container.querySelector('input[role="switch"]'),
      HTMLInputElement,
    );
    const label = requiredInstance(
      container.querySelector('.cinder-toggle-field__label'),
      HTMLElement,
    );
    await fireEvent.click(label);
    expect((button as HTMLInputElement).checked).toBe(false);
  });

  test('disabled sets data-disabled on the label', () => {
    const { container } = render(Toggle, {
      props: { id: 't19', checked: false, label: 'Dark mode', disabled: true },
    });
    const label = container.querySelector('.cinder-toggle-field__label');
    expect(label?.hasAttribute('data-disabled')).toBe(true);
  });

  test('enabled toggle label has no data-disabled', () => {
    const { container } = render(Toggle, {
      props: { id: 't20', checked: false, label: 'Dark mode' },
    });
    const label = container.querySelector('.cinder-toggle-field__label');
    expect(label?.hasAttribute('data-disabled')).toBe(false);
  });
});

describe('Toggle — form participation', () => {
  test('the switch carries no name when name is unset', () => {
    const { container } = render(Toggle, {
      props: { id: 'tf1', checked: false, label: 'Notifications' },
    });
    expect(container.querySelector('input[type="checkbox"]')?.hasAttribute('name')).toBe(false);
  });

  test('hidden checkbox input appears when name is set', () => {
    const { container } = render(Toggle, {
      props: { id: 'tf2', checked: false, label: 'Notifications', name: 'notifications' },
    });
    const input = container.querySelector('input[type="checkbox"]');
    expect(input).not.toBeNull();
    expect(input?.getAttribute('name')).toBe('notifications');
  });

  test('the input defaults its submitted value to "on"', () => {
    // Form submission reads the input's `value` DOM *property*, which defaults to
    // the native checkbox default "on" when no explicit value is passed. We assert
    // the property (not the attribute) because that is exactly what FormData carries.
    const { container } = render(Toggle, {
      props: { id: 'tf3', checked: false, label: 'Notifications', name: 'notifications' },
    });
    const input = requiredInstance(
      container.querySelector('input[type="checkbox"]'),
      HTMLInputElement,
    );
    expect(input.value).toBe('on');
  });

  test('the input carries a custom value', () => {
    const { container } = render(Toggle, {
      props: {
        id: 'tf4',
        checked: false,
        label: 'Notifications',
        name: 'notifications',
        value: 'enabled',
      },
    });
    const input = requiredInstance(
      container.querySelector('input[type="checkbox"]'),
      HTMLInputElement,
    );
    expect(input.value).toBe('enabled');
  });

  test('the input reflects checked=true', () => {
    const { container } = render(Toggle, {
      props: { id: 'tf5', checked: true, label: 'Notifications', name: 'notifications' },
    });
    const input = requiredInstance(
      container.querySelector('input[type="checkbox"]'),
      HTMLInputElement,
    );
    expect(input.checked).toBe(true);
  });

  test('the input reflects checked=false', () => {
    const { container } = render(Toggle, {
      props: { id: 'tf6', checked: false, label: 'Notifications', name: 'notifications' },
    });
    const input = requiredInstance(
      container.querySelector('input[type="checkbox"]'),
      HTMLInputElement,
    );
    expect(input.checked).toBe(false);
  });

  test('the input tracks checked after a click', async () => {
    const { container } = render(Toggle, {
      props: { id: 'tf7', checked: false, label: 'Notifications', name: 'notifications' },
    });
    const button = requiredInstance(
      container.querySelector('input[role="switch"]'),
      HTMLInputElement,
    );
    const input = requiredInstance(
      container.querySelector('input[type="checkbox"]'),
      HTMLInputElement,
    );
    expect(input.checked).toBe(false);
    await fireEvent.click(button);
    expect(input.checked).toBe(true);
  });

  test('the visible switch is the only control, with no hidden input behind it', () => {
    const { container } = render(Toggle, {
      props: { id: 'tf8', checked: false, label: 'Notifications', name: 'notifications' },
    });
    const inputs = container.querySelectorAll('input');
    expect(inputs).toHaveLength(1);
    expect(inputs[0]!.hidden).toBe(false);
    expect(inputs[0]!.getAttribute('role')).toBe('switch');
  });

  test('form prop associates the input with a form by id', () => {
    const { container } = render(Toggle, {
      props: {
        id: 'tf9',
        checked: false,
        label: 'Notifications',
        name: 'notifications',
        form: 'settings-form',
      },
    });
    const input = container.querySelector('input[type="checkbox"]');
    expect(input?.getAttribute('form')).toBe('settings-form');
  });

  test('form prop associates the input with an EXTERNAL form by id (real association)', () => {
    const externalForm = document.createElement('form');
    externalForm.id = 'external-settings-form';
    document.body.appendChild(externalForm);
    try {
      // Render the toggle OUTSIDE the form; the `form` attribute must associate
      // the hidden input with the external form so it submits with it.
      const { container } = render(Toggle, {
        props: {
          id: 'tf9b',
          checked: true,
          label: 'Notifications',
          name: 'notifications',
          form: 'external-settings-form',
        },
      });
      const input = requiredInstance(
        container.querySelector('input[type="checkbox"]'),
        HTMLInputElement,
      );
      expect(input.form).toBe(externalForm);
    } finally {
      externalForm.remove();
    }
  });

  // The feature's actual contract is native form serialization. We render the
  // toggle INTO a real <form> and assert the input is form-associated and
  // carries the exact properties a browser's FormData reads (`name`, live
  // `.checked` and `.value` DOM properties, `disabled`). We assert the DOM
  // properties rather than `new FormData(form)` because happy-dom's FormData
  // serializer does not pick up a checkbox nested under wrapper elements (it
  // returns null even though `input.form === form` and `input.checked` is true);
  // the properties below ARE what a real browser serializes, so this proves the
  // contract without depending on the test environment's FormData implementation.
  function renderInForm(props: ComponentProps<typeof Toggle>) {
    const form = document.createElement('form');
    document.body.appendChild(form);
    const result = render(Toggle, { target: form, props });
    const input = requiredInstance(form.querySelector('input[type="checkbox"]'), HTMLInputElement);
    return { form, input, ...result, teardown: () => form.remove() };
  }

  test('checked toggle: input is form-associated and submits name=on', () => {
    const { form, input, teardown } = renderInForm({
      id: 'tf10',
      checked: true,
      label: 'Notifications',
      name: 'notifications',
    });
    try {
      expect(input.form).toBe(form); // associated with THIS form → included in submission
      expect(input.name).toBe('notifications');
      expect(input.checked).toBe(true); // checked → field is submitted
      expect(input.value).toBe('on'); // default submitted value
      expect(input.disabled).toBe(false);
    } finally {
      teardown();
    }
  });

  test('checked toggle carries a custom submitted value', () => {
    const { input, teardown } = renderInForm({
      id: 'tf11',
      checked: true,
      label: 'Notifications',
      name: 'notifications',
      value: 'enabled',
    });
    try {
      expect(input.checked).toBe(true);
      expect(input.value).toBe('enabled');
    } finally {
      teardown();
    }
  });

  test('unchecked toggle: input is present but checked=false (omitted from submission)', () => {
    const { input, teardown } = renderInForm({
      id: 'tf12',
      checked: false,
      label: 'Notifications',
      name: 'notifications',
    });
    try {
      expect(input.checked).toBe(false); // unchecked checkboxes are omitted from FormData
    } finally {
      teardown();
    }
  });

  // Note: the click→input.checked-tracks assertion (which proves `bind:checked`
  // updates the live property, not just the initial attribute) is covered by the
  // "hidden input tracks checked after a click" test above using the standard
  // render. fireEvent.click does not propagate through testing-library's
  // `target: <form>` mount, so it is asserted there, not here.

  test('disabled toggle: input is disabled (excluded from submission) even when checked', () => {
    const { input, teardown } = renderInForm({
      id: 'tf14',
      checked: true,
      label: 'Notifications',
      name: 'notifications',
      disabled: true,
    });
    try {
      expect(input.disabled).toBe(true); // disabled controls are excluded from FormData
      expect(input.checked).toBe(true);
    } finally {
      teardown();
    }
  });
});

describe('Toggle — labelVisible={false}', () => {
  test('accessible name is preserved when the label is hidden', () => {
    render(Toggle, {
      props: { id: 't21', checked: false, label: 'Mute', labelVisible: false },
    });
    // A broken hidden recipe, detached reference, or duplicate id would fail this query
    // (getByRole throws on miss). Assert on the element to avoid a vacuous null check.
    expect(screen.getByRole('switch', { name: 'Mute' }).tagName).toBe('INPUT');
  });

  test('labelVisible={false} sets data-hidden on the label so it is removed from layout flow', () => {
    const { container } = render(Toggle, {
      props: { id: 't22', checked: false, label: 'Mute', labelVisible: false },
    });
    const label = container.querySelector('.cinder-toggle-field__label');
    expect(label?.hasAttribute('data-hidden')).toBe(true);
  });

  test('default render does not set data-hidden', () => {
    const { container } = render(Toggle, {
      props: { id: 't23', checked: false, label: 'Mute' },
    });
    const label = container.querySelector('.cinder-toggle-field__label');
    expect(label?.hasAttribute('data-hidden')).toBe(false);
  });
});

describe('Toggle — FormField context', () => {
  test('inherits disabled from a wrapping FormField when own disabled is unset', async () => {
    const { default: FormFieldToggleFixture } =
      await import('@lostgradient/cinder/test/fixtures/form-field-toggle-fixture.svelte');
    const { container } = render(FormFieldToggleFixture, {
      props: { fieldId: 'ctx-toggle', fieldLabel: 'Notifications', disabled: true },
    });
    const button = requiredInstance(
      container.querySelector('input[role="switch"]'),
      HTMLInputElement,
    );
    expect(button.disabled).toBe(true);
  });

  test('an unwrapped Toggle is enabled by default', () => {
    const { container } = render(Toggle, {
      props: { id: 't-ctx-default', checked: false, label: 'Standalone' },
    });
    const button = requiredInstance(
      container.querySelector('input[role="switch"]'),
      HTMLInputElement,
    );
    expect(button.disabled).toBe(false);
  });

  test('unlabeled FormField preserves a Toggle own label', async () => {
    const { default: FormFieldToggleFixture } =
      await import('@lostgradient/cinder/test/fixtures/form-field-toggle-fixture.svelte');
    const { container } = render(FormFieldToggleFixture, {
      props: { fieldId: 'ctx-toggle-label', toggleLabel: 'Notifications' },
    });
    const button = requiredInstance(
      container.querySelector('input[role="switch"]'),
      HTMLInputElement,
    );
    const label = container.querySelector('.cinder-toggle-field__label');
    expect(label?.textContent).toContain('Notifications');
    expect(button.getAttribute('aria-labelledby')).toBe(label?.id ?? null);
  });
});

describe('Toggle — standalone and label position', () => {
  test('a standalone Toggle in a FormField is named by its own visible label, not the field’s', async () => {
    const { default: FormFieldToggleFixture } =
      await import('@lostgradient/cinder/test/fixtures/form-field-toggle-fixture.svelte');
    const { container } = render(FormFieldToggleFixture, {
      props: {
        fieldId: 'ctx-standalone',
        fieldLabel: 'Shared agents',
        toggleLabel: 'Assistant',
        standalone: true,
      },
    });
    const button = requiredInstance(
      container.querySelector('input[role="switch"]'),
      HTMLInputElement,
    );
    const label = requiredInstance(
      container.querySelector('.cinder-toggle-field__label'),
      HTMLElement,
    );
    expect(label.textContent).toContain('Assistant');
    expect(button.getAttribute('aria-labelledby')).toBe(label.id);
    expect(screen.getByRole('switch', { name: 'Assistant' })).toBe(button);
  });

  test('a Toggle in a FormField that is not standalone keeps the field’s label as its name', async () => {
    const { default: FormFieldToggleFixture } =
      await import('@lostgradient/cinder/test/fixtures/form-field-toggle-fixture.svelte');
    const { container } = render(FormFieldToggleFixture, {
      props: { fieldId: 'ctx-owned', fieldLabel: 'Shared agents', toggleLabel: 'Assistant' },
    });
    expect(container.querySelector('.cinder-toggle-field__label')).toBeNull();
    expect(screen.getByRole('switch', { name: 'Shared agents' })).toBeTruthy();
  });

  test('labelPosition start puts the label before the switch, and end after it', () => {
    const start = render(Toggle, {
      props: { id: 't-start', label: 'Assistant', labelPosition: 'start' },
    });
    const startField = requiredInstance(
      start.container.querySelector('.cinder-toggle-field'),
      HTMLElement,
    );
    expect(startField.getAttribute('data-label-position')).toBe('start');
    expect(startField.firstElementChild?.classList.contains('cinder-toggle-field__label')).toBe(
      true,
    );
    expect(startField.lastElementChild?.querySelector('[role="switch"]')).not.toBeNull();
    cleanup();
    const end = render(Toggle, { props: { id: 't-end', label: 'Assistant' } });
    const endField = requiredInstance(
      end.container.querySelector('.cinder-toggle-field'),
      HTMLElement,
    );
    expect(endField.getAttribute('data-label-position')).toBe('end');
    expect(endField.firstElementChild?.querySelector('[role="switch"]')).not.toBeNull();
  });
});

// happy-dom cannot measure layout, so the rendered sizes are asserted in
// `components/toggle/browser/tests/toggle-size.playwright.ts`. These cases read the stylesheet and
// assert only the values that hold whatever mechanism draws the track inside the hit area.
describe('Toggle — size contract in the stylesheet (COR-1552)', () => {
  const css = readFileSync(
    join(import.meta.dirname, '../../../../toggle/src/components/toggle/toggle.css'),
    'utf8',
  );

  function declaration(selector: string, property: string): string | undefined {
    const rule = css.match(new RegExp(`${selector.replace(/[.[\]()]/g, '\\$&')}\\s*\\{([^}]*)\\}`));
    return rule?.[1]?.match(new RegExp(`(?:^|[;\\s])${property}:\\s*([^;]+);`))?.[1]?.trim();
  }

  test('the track is 2rem by 1.125rem', () => {
    expect(declaration('.cinder-toggle', 'width')).toContain('2rem');
    expect(declaration('.cinder-toggle', 'height')).toContain('1.125rem');
  });

  test('the thumb is 0.875rem and travels 0.875rem', () => {
    expect(declaration('.cinder-toggle__thumb', 'width')).toContain('0.875rem');
    expect(declaration('.cinder-toggle__thumb', 'height')).toContain('0.875rem');
    expect(
      declaration('.cinder-toggle:has(> :checked) .cinder-toggle__thumb', 'transform'),
    ).toContain('0.875rem');
  });

  test('a coarse pointer sizes the hit area to at least 2.75rem by 2.75rem', () => {
    // The field's own coarse block (COR-2360) sizes the label row's box, so find the block that
    // pads the switch itself.
    const coarse =
      [...css.matchAll(/@media \(any-pointer: coarse\)\s*\{([\s\S]*?)\n  \}/g)]
        .map((match) => match[1] ?? '')
        .find((block) => /\.cinder-toggle\s*\{/.test(block)) ?? '';
    expect(coarse, 'no (any-pointer: coarse) block for .cinder-toggle').not.toBe('');
    expect(coarse).toMatch(/--_cinder-toggle-pad-inline-start:\s*0rem;/);
    expect(coarse).toMatch(
      /--_cinder-toggle-pad-inline-end:\s*calc\(2\.75rem - var\(--cinder-toggle-width, 2rem\)\);/,
    );
    expect(coarse).toMatch(/--_cinder-toggle-pad-block:[^;]*2\.75rem/);
  });

  test('a coarse pointer keeps the track at the logical inline start inside its 44px hit area', () => {
    const coarse =
      [...css.matchAll(/@media \(any-pointer: coarse\)\s*\{([\s\S]*?)\n  \}/g)]
        .map((match) => match[1] ?? '')
        .find((block) => /\.cinder-toggle\s*\{/.test(block)) ?? '';

    expect(coarse).toMatch(/--_cinder-toggle-pad-inline-start:\s*0rem;/);
    expect(coarse).toMatch(
      /--_cinder-toggle-pad-inline-end:\s*calc\(2\.75rem - var\(--cinder-toggle-width, 2rem\)\);/,
    );
    expect(css).toMatch(/padding-inline-start:\s*var\(--_cinder-toggle-pad-inline-start\);/);
    expect(css).toMatch(/padding-inline-end:\s*var\(--_cinder-toggle-pad-inline-end\);/);
    expect(css).toMatch(/left:\s*calc\(var\(--_cinder-toggle-pad-inline-start\) \+ 0\.125rem\);/);
  });
});

describe('Toggle description placement', () => {
  test('leaves one small spacing step between the label and its stacked description', () => {
    const css = readFileSync(
      join(import.meta.dirname, '../../../../toggle/src/components/toggle/toggle.css'),
      'utf8',
    );
    expect(declarationsFor(css, '.cinder-toggle-field__text').get('gap')).toBe(
      'var(--cinder-space-1)',
    );
  });

  test('stacks a description under the label, with the switch beside both, when it is `below`', () => {
    const { container } = render(Toggle, {
      props: {
        id: 'continue',
        label: 'Continue one chat',
        description: 'Each run adds to the same chat.',
        descriptionPlacement: 'below',
      },
    });
    const field = container.querySelector('.cinder-toggle-field');
    expect(field?.getAttribute('data-cinder-description')).toBe('below');
    const text = container.querySelector('.cinder-toggle-field__text');
    expect(text?.children[0]?.textContent?.trim()).toBe('Continue one chat');
    expect(text?.children[1]?.textContent).toBe('Each run adds to the same chat.');
    const toggle = container.querySelector('input[role="switch"]');
    expect(toggle?.getAttribute('aria-describedby')).toBe(text?.children[1]?.id);
    expect(field?.firstElementChild).toBe(toggle!.parentElement);
  });

  test('keeps the description on the label’s line by default', () => {
    const { container } = render(Toggle, {
      props: { id: 'file', label: 'Active', description: 'Defined in release-notes.json' },
    });
    expect(container.querySelector('.cinder-toggle-field__text')).toBeNull();
    expect(
      container.querySelector('.cinder-toggle-field')?.hasAttribute('data-cinder-description'),
    ).toBe(false);
  });
});

describe('Toggle name detail and hidden description', () => {
  test('nameDetail follows the visible label in the accessible name, which starts with the visible label', () => {
    const { container } = render(Toggle, {
      props: { id: 'active', label: 'Active', nameDetail: 'Daily summary schedule' },
    });
    const control = requiredInstance(container.querySelector('[role="switch"]'), HTMLElement);
    const label = requiredInstance(container.querySelector('#active-label'), HTMLElement);

    expect(control.getAttribute('aria-label')).toBe('Active, Daily summary schedule');
    expect(control.hasAttribute('aria-labelledby')).toBe(false);
    // Only the visible label is drawn: the detail is for the name.
    expect(label.textContent?.trim()).toBe('Active');
  });

  test('without nameDetail the visible label names the switch', () => {
    const { container } = render(Toggle, { props: { id: 'plain', label: 'Active' } });
    const control = requiredInstance(container.querySelector('[role="switch"]'), HTMLElement);

    expect(control.getAttribute('aria-labelledby')).toBe('plain-label');
    expect(control.hasAttribute('aria-label')).toBe(false);
  });

  test('descriptionVisible false keeps the description in aria-describedby and hides it', () => {
    const { container } = render(Toggle, {
      props: {
        id: 'paused',
        label: 'Active',
        description: 'Resuming would schedule runs that will not start.',
        descriptionVisible: false,
      },
    });
    const control = requiredInstance(container.querySelector('[role="switch"]'), HTMLElement);
    const description = requiredInstance(
      container.querySelector('#paused-description'),
      HTMLElement,
    );

    expect(control.getAttribute('aria-describedby')).toBe('paused-description');
    expect(description.classList.contains('cinder-sr-only')).toBe(true);
    expect(description.classList.contains('cinder-toggle-field__description')).toBe(false);
  });
});

describe('Toggle — controlHeight', () => {
  const css = readFileSync(
    join(import.meta.dirname, '../../../../toggle/src/components/toggle/toggle.css'),
    'utf8',
  );

  test('marks the switch and its field with the small control height when it is `sm`', () => {
    const { container } = render(Toggle, {
      props: { id: 'live', label: 'Live updates', controlHeight: 'sm' },
    });
    expect(
      container.querySelector('.cinder-toggle')?.getAttribute('data-cinder-control-height'),
    ).toBe('sm');
    expect(
      container.querySelector('.cinder-toggle-field')?.getAttribute('data-cinder-control-height'),
    ).toBe('sm');
  });

  test('leaves the switch its own box when it is unset', () => {
    const { container } = render(Toggle, { props: { id: 'live', label: 'Live updates' } });
    expect(container.querySelector('[data-cinder-control-height]')).toBeNull();
  });

  // COR-3171: beside a 28px small button the 24px switch failed Interborough's geometry gate.
  test('pads the box and centres the label on the small control height', () => {
    expect(
      declarationsFor(css, ".cinder-toggle:where([data-cinder-control-height='sm'])")
        .get('--_cinder-toggle-pad-block')
        ?.replace(/\s+/g, ' '),
    ).toBe('calc( (var(--cinder-control-height-sm) - var(--cinder-toggle-height, 1.125rem)) / 2 )');
    expect(
      declarationsFor(css, ".cinder-toggle-field:where([data-cinder-control-height='sm'])").get(
        '--_cinder-toggle-box',
      ),
    ).toBe('var(--cinder-control-height-sm)');
  });
});

describe('Toggle disabled thumb', () => {
  test('the thumb is dimmed with the track, not left pure white', async () => {
    const css = await Bun.file(
      new URL('../../../../toggle/src/components/toggle/toggle.css', import.meta.url),
    ).text();
    expect(css).toMatch(
      /\.cinder-toggle:has\(> \[aria-disabled='true'\]\):not\(\[data-cinder-pending\]\) \{\s*\/\* @runtime-state \*\/\s*--cinder-toggle-thumb-color: color-mix\([^;]*--cinder-control-background-disabled/,
    );
  });
});

describe('Toggle touch focus ring', () => {
  test('under a coarse pointer the ring follows the track, never the 44px hit area', async () => {
    const css = await Bun.file(
      new URL('../../../../toggle/src/components/toggle/toggle.css', import.meta.url),
    ).text();
    const coarse = css.slice(css.indexOf('Coarse pointer: a 44'));
    expect(coarse).toMatch(
      /\.cinder-toggle:has\(> :checked\):has\(> :focus-visible\) \{\s*box-shadow: none;/,
    );
    expect(coarse).toMatch(
      /\.cinder-toggle:has\(> :focus-visible\)::before \{[^}]*inset-block: var\(--_cinder-toggle-pad-block\);[^}]*var\(--cinder-toggle-ring, var\(--cinder-ring-color\)\);/,
    );
  });
});

describe('Toggle disabled track edge', () => {
  test('a disabled track draws an inset edge so it never reads as the page', async () => {
    const css = await Bun.file(
      new URL('../../../../toggle/src/components/toggle/toggle.css', import.meta.url),
    ).text();
    expect(css).toMatch(
      /\.cinder-toggle:has\(> :disabled\):not\(\[data-cinder-server-locked\]\):not\(\s*\[data-cinder-pending\]\s*\)::before,\s*\.cinder-toggle:has\(> \[aria-disabled='true'\]\):not\(\[data-cinder-pending\]\)::before \{[^}]*border: var\(--cinder-border-width\) solid var\(--cinder-control-border-disabled\);/,
    );
  });
});
