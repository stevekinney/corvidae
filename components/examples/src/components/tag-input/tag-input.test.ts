/// <reference lib="dom" />
import { afterEach, describe, expect, mock, test } from 'bun:test';

import { declarationsFor } from '@lostgradient/component-tooling/test/css.ts';
import { requiredInstance, setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { cleanup, fireEvent, render, waitFor } = await import('@testing-library/svelte');
const { tick } = await import('svelte');
const { default: TagInput } =
  await import('@lostgradient/tag-input/components/tag-input/tag-input.svelte');
const { default: FormFieldTagInputFixture } =
  await import('@lostgradient/cinder/test/fixtures/form-field-tag-input-fixture.svelte');
const { default: TagInputFormFixture } =
  await import('@lostgradient/tag-input/test/fixtures/tag-input-form-fixture.svelte');
const { default: TagInputControlledFormFixture } =
  await import('@lostgradient/tag-input/test/fixtures/tag-input-controlled-form-fixture.svelte');

afterEach(() => cleanup());

function getInput(container: HTMLElement): HTMLInputElement {
  return requiredInstance(container.querySelector('.cinder-tag-input__input'), HTMLInputElement);
}

// Committed tags render as a plain list (implicit role="list") of listitems,
// not a listbox of options — see tag-input.svelte for why. These helpers keep
// the historical names but target the list / chip elements so existing
// count/text assertions stay meaningful across the model change.
function getListbox(container: HTMLElement): HTMLElement {
  return requiredInstance(container.querySelector('.cinder-tag-input__listbox'), HTMLElement);
}

function getOptions(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll('.cinder-tag-input__chip'));
}

// The focusable, keyboard-removable element per chip is the remove <button>.
// Keyboard tests assert focus / fire keydown against these, not the listitems.
function getRemoveButtons(container: HTMLElement): HTMLButtonElement[] {
  return Array.from(container.querySelectorAll('.cinder-tag-input__remove'));
}

function renderTagInputInForm(props: Record<string, unknown>) {
  const result = render(TagInputFormFixture, { props });
  const form = result.container.querySelector('form');
  if (!form) throw new Error('form fixture did not render a form');

  return {
    ...result,
    form,
    cleanup() {
      result.unmount();
    },
  };
}

async function submitForm(form: HTMLFormElement): Promise<SubmitEvent> {
  await tick();
  let submittedEvent: SubmitEvent | null = null;
  form.addEventListener(
    'submit',
    (event) => {
      submittedEvent = event;
    },
    { once: true },
  );
  await fireEvent.submit(form);
  if (!submittedEvent) throw new Error('submit event was not dispatched');
  return submittedEvent;
}

function hiddenValues(container: HTMLElement, name: string): string[] {
  return Array.from(
    container.querySelectorAll<HTMLInputElement>(`input[type="hidden"][name="${name}"]`),
  ).map((hiddenInput) => hiddenInput.value);
}

describe('TagInput rendering', () => {
  test('matches an empty medium Input height with even block inset', async () => {
    const css = await Bun.file(
      new URL('../../../../tag-input/src/components/tag-input/tag-input.css', import.meta.url),
    ).text();
    const control = /\.cinder-tag-input__control\s*\{([^}]*)\}/.exec(css);
    expect(control?.[1]).toContain('min-block-size: var(--cinder-control-height-md)');
    expect(control?.[1]).toContain(
      'padding: calc(var(--cinder-space-1) - var(--cinder-border-width)) var(--cinder-space-2)',
    );
  });

  test('one chip fits the empty field height, so adding the first tag does not grow the field', async () => {
    const css = await Bun.file(
      new URL('../../../../tag-input/src/components/tag-input/tag-input.css', import.meta.url),
    ).text();
    const chip = /\n  \.cinder-tag-input__chip \{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(chip).toContain('min-block-size: 1.5rem');
    expect(chip).not.toContain('padding-block');
  });

  test('the remove mark is an icon, not a multiplication sign', () => {
    const { container } = render(TagInput, { props: { value: ['Svelte'] } });
    const remove = container.querySelector('.cinder-tag-input__remove');
    expect(remove?.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(remove?.textContent?.trim()).toBe('');
  });

  test('renders committed tags as a list with the input after it in DOM order', () => {
    const { container } = render(TagInput, {
      props: { value: ['Svelte', 'Bun'] },
    });

    const control = container.querySelector('.cinder-tag-input__control');
    const listbox = getListbox(container);
    const input = getInput(container);

    expect(listbox).not.toBeNull();
    // The tag list is a plain list, NOT a listbox: it carries no role="listbox"
    // and its items carry no role="option"/aria-selected. Each tag is a real
    // listitem with a labeled remove button.
    expect(listbox.hasAttribute('role')).toBe(false);
    expect(container.querySelector('[role="listbox"]')).toBeNull();
    expect(container.querySelector('[role="option"]')).toBeNull();
    expect(getOptions(container)).toHaveLength(2);
    expect(control?.children[0]).toBe(listbox);
    expect(control?.children[1]).toBe(input);
  });

  test('hidden input mirrors committed tags when name is provided', () => {
    const { container } = render(TagInput, {
      props: { name: 'tags', value: ['Svelte', 'Bun'] },
    });

    const hiddenInputs = Array.from(
      container.querySelectorAll<HTMLInputElement>('input[type="hidden"][name="tags"]'),
    );
    expect(hiddenInputs.map((input) => input.value)).toEqual(['Svelte', 'Bun']);
  });

  test('the remove control is a real labeled button (reachable by pointer, voice, switch)', () => {
    const { container } = render(TagInput, {
      props: { value: ['Svelte'] },
    });

    const remove = container.querySelector('.cinder-tag-input__remove');
    // A real <button> with an accessible name — reachable by pointer, voice
    // control (Dragon, Voice Control), switch access, AND keyboard.
    expect(remove?.tagName.toLowerCase()).toBe('button');
    expect(remove?.getAttribute('aria-label')).toBe('Remove Svelte');
    // The button is a legal interactive child of a non-interactive listitem —
    // no nested-interactive, no aria-required-children (the list is not a
    // listbox). The first chip's button carries the roving tabindex.
    expect(remove?.getAttribute('tabindex')).toBe('0');

    const chip = getOptions(container)[0]!;
    expect(chip.getAttribute('role')).toBeNull();
    expect(chip.contains(remove)).toBe(true);
  });

  test('the first chip button is in the tab order; later chip buttons are roving (-1)', () => {
    const { container } = render(TagInput, {
      props: { value: ['Svelte', 'Bun'] },
    });
    const buttons = container.querySelectorAll<HTMLButtonElement>('.cinder-tag-input__remove');
    expect(buttons[0]?.getAttribute('tabindex')).toBe('0');
    expect(buttons[1]?.getAttribute('tabindex')).toBe('-1');
  });

  test('an empty tag input renders no remove buttons (roving index clamps to -1)', () => {
    const { container } = render(TagInput, { props: {} });
    // No tags → no buttons → no spurious tab stop. Guards the rovingChipIndex
    // clamp: a default of 0 with zero tags would be a dangling tab-stop index.
    expect(getOptions(container)).toHaveLength(0);
    expect(getRemoveButtons(container)).toHaveLength(0);
  });

  test('the tag list stays Tab-reachable after a controlled value shrinks below the focused index', async () => {
    // End-to-end guard for the stale-index scenario: focus is on a high chip
    // index, then the controlled value shrinks below it. The roving tab stop
    // must land on a surviving button (not vanish to all -1, which would make
    // the list Tab-unreachable). Two layers cooperate to guarantee this — the
    // rovingChipIndex `Math.min` clamp (synchronous) and the focusedChipIndex
    // reset $effect (after the DOM settles). This test asserts the user-facing
    // result; if BOTH guards regressed, it fails.
    const { container, rerender } = render(TagInput, { props: { value: ['A', 'B', 'C'] } });

    // Move the roving focus to the last chip's remove button (index 2).
    await fireEvent.focus(getRemoveButtons(container)[2]!);
    await tick();
    expect(getRemoveButtons(container)[2]!.getAttribute('tabindex')).toBe('0');

    // Controlled shrink to a single tag — index 2 no longer exists.
    await rerender({ value: ['A'] });
    await tick();

    const buttons = getRemoveButtons(container);
    expect(buttons).toHaveLength(1);
    // The surviving button must own the tab stop — the list is still reachable.
    expect(buttons[0]!.getAttribute('tabindex')).toBe('0');
  });

  test('readonly hides the remove control entirely and keeps the input read-only', () => {
    const { container } = render(TagInput, {
      props: { readonly: true, value: ['Svelte'] },
    });

    expect(getInput(container).readOnly).toBe(true);
    // In readonly mode the remove button is not rendered at all.
    expect(container.querySelector('.cinder-tag-input__remove')).toBeNull();
  });

  test('disabled hides the remove control entirely and keeps the input disabled', () => {
    const { container } = render(TagInput, {
      props: { disabled: true, value: ['Svelte'] },
    });

    expect(getInput(container).disabled).toBe(true);
    expect(container.querySelector('.cinder-tag-input__remove')).toBeNull();
  });

  test('standalone aria-label applies to both the input and the listbox', () => {
    const { container } = render(TagInput, {
      props: { 'aria-label': 'Tags', value: ['Svelte'] },
    } as any);

    expect(getInput(container).getAttribute('aria-label')).toBe('Tags');
    expect(getListbox(container).getAttribute('aria-label')).toBe('Tags');
  });

  test('standalone aria-labelledby applies to both the input and the listbox', () => {
    const { container } = render(TagInput, {
      props: { 'aria-labelledby': 'external-label', value: ['Svelte'] },
    } as any);

    expect(getInput(container).getAttribute('aria-labelledby')).toBe('external-label');
    expect(getListbox(container).getAttribute('aria-labelledby')).toBe('external-label');
  });
});

describe('TagInput commits tags', () => {
  test('Enter commits the pending tag and clears the input', async () => {
    const { container } = render(TagInput, { props: {} });
    const input = getInput(container);

    await fireEvent.input(input, { target: { value: 'Svelte' } });
    await fireEvent.keyDown(input, { key: 'Enter' });

    expect(getOptions(container)).toHaveLength(1);
    expect(getOptions(container)[0]?.textContent).toContain('Svelte');
    expect(input.value).toBe('');
  });

  test('delimiter key commits the pending tag', async () => {
    const { container } = render(TagInput, { props: { delimiter: ',' } });
    const input = getInput(container);

    await fireEvent.input(input, { target: { value: 'Bun' } });
    await fireEvent.keyDown(input, { key: ',' });

    expect(getOptions(container)).toHaveLength(1);
    expect(getOptions(container)[0]?.textContent).toContain('Bun');
    expect(input.value).toBe('');
  });

  test('RegExp delimiter strips stateful flags before repeated matching', async () => {
    const { container } = render(TagInput, { props: { delimiter: /[,;]/gy } });
    const input = getInput(container);

    await fireEvent.input(input, { target: { value: 'Bun' } });
    await fireEvent.keyDown(input, { key: ',' });
    await fireEvent.input(input, { target: { value: 'Svelte' } });
    await fireEvent.keyDown(input, { key: ',' });

    expect(getOptions(container)).toHaveLength(2);
    expect(getOptions(container)[0]?.textContent).toContain('Bun');
    expect(getOptions(container)[1]?.textContent).toContain('Svelte');
    expect(input.value).toBe('');
  });

  test('duplicate prevention blocks repeated tags', async () => {
    const { container } = render(TagInput, {
      props: { value: ['Svelte'] },
    });
    const input = getInput(container);

    await fireEvent.input(input, { target: { value: 'Svelte' } });
    await fireEvent.keyDown(input, { key: 'Enter' });

    expect(getOptions(container)).toHaveLength(1);
    expect(container.textContent).toContain('"Svelte" is already added.');
  });

  test('duplicate prevention compares trimmed values, not raw source strings', async () => {
    const { container } = render(TagInput, {
      props: { value: ['Svelte '] },
    });
    const input = getInput(container);

    await fireEvent.input(input, { target: { value: 'Svelte' } });
    await fireEvent.keyDown(input, { key: 'Enter' });

    expect(getOptions(container)).toHaveLength(1);
    expect(container.textContent).toContain('"Svelte" is already added.');
  });

  test('max cap blocks extra tags', async () => {
    const { container } = render(TagInput, {
      props: { value: ['Svelte', 'Bun'], max: 2 },
    });
    const input = getInput(container);

    await fireEvent.input(input, { target: { value: 'TypeScript' } });
    await fireEvent.keyDown(input, { key: 'Enter' });

    expect(getOptions(container)).toHaveLength(2);
    expect(container.textContent).toContain('You can add up to 2 tags.');
  });

  test('validate returning a string blocks invalid tags and surfaces the message', async () => {
    const { container } = render(TagInput, {
      props: {
        validate: (tag: string) => (tag.includes('@') ? true : 'Enter a valid email tag.'),
      },
    });
    const input = getInput(container);

    await fireEvent.input(input, { target: { value: 'invalid-tag' } });
    await fireEvent.keyDown(input, { key: 'Enter' });

    expect(getOptions(container)).toHaveLength(0);
    expect(container.textContent).toContain('Enter a valid email tag.');
  });

  test('bindable value emits onValueChange and mutates the rendered tags', async () => {
    const onValueChange = mock((_tags: string[]) => {});
    const { container } = render(TagInput, {
      props: { value: ['Svelte'], onValueChange },
    });
    const input = getInput(container);

    await fireEvent.input(input, { target: { value: 'Bun' } });
    await fireEvent.keyDown(input, { key: 'Enter' });

    expect(onValueChange).toHaveBeenCalledWith(['Svelte', 'Bun']);
    expect(getOptions(container)).toHaveLength(2);
    expect(getOptions(container)[1]?.textContent).toContain('Bun');
  });

  test('consumer onkeydown only runs for the input, not chip keyboard interaction', async () => {
    const onkeydown = mock((_event: KeyboardEvent) => {});
    const { container } = render(TagInput, {
      props: { value: ['Svelte'], onkeydown },
    });
    const input = getInput(container);

    await fireEvent.keyDown(input, { key: 'Backspace' });
    // Fire against the remove BUTTON — it owns the chip keydown handler in the
    // list model. Firing at the <li> would miss the handler entirely and pass
    // for the wrong reason (a false negative).
    const removeButton = getRemoveButtons(container)[0]!;
    await fireEvent.keyDown(removeButton, { key: 'Delete' });

    expect(onkeydown).toHaveBeenCalledTimes(1);
  });
});

describe('TagInput keyboard removal and navigation', () => {
  // Keyboard focus lands on the remove <button> of a chip (the focusable,
  // keyboard-removable element), so these assert against getRemoveButtons().
  test('Backspace on an empty input focuses the last chip, then removes it on a second Backspace', async () => {
    const { container } = render(TagInput, {
      props: { value: ['Svelte', 'Bun'] },
    });
    const input = getInput(container);

    await fireEvent.keyDown(input, { key: 'Backspace' });
    const lastButton = getRemoveButtons(container)[1]!;
    expect(document.activeElement).toBe(lastButton);

    await fireEvent.keyDown(lastButton, { key: 'Backspace' });
    expect(getOptions(container)).toHaveLength(1);
    expect(document.activeElement).toBe(getRemoveButtons(container)[0]!);
  });

  test('Delete on a focused chip removes it and returns focus to the input when it was the only chip', async () => {
    const { container } = render(TagInput, {
      props: { value: ['Svelte'] },
    });
    const input = getInput(container);

    await fireEvent.keyDown(input, { key: 'Backspace' });
    const button = getRemoveButtons(container)[0]!;
    expect(document.activeElement).toBe(button);

    await fireEvent.keyDown(button, { key: 'Delete' });
    expect(getOptions(container)).toHaveLength(0);
    expect(document.activeElement).toBe(input);
  });

  test('Arrow navigation from an empty input moves focus to the last chip when the caret is at position 0', async () => {
    const { container } = render(TagInput, {
      props: { value: ['Svelte', 'Bun'] },
    });
    const input = getInput(container);
    input.focus();
    input.setSelectionRange(0, 0);

    await fireEvent.keyDown(input, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(getRemoveButtons(container)[1]!);
  });

  test('Home, End, and ArrowRight follow the roving focus contract', async () => {
    const { container } = render(TagInput, {
      props: { value: ['Svelte', 'Bun', 'TypeScript'] },
    });
    const input = getInput(container);
    input.focus();
    input.setSelectionRange(0, 0);

    await fireEvent.keyDown(input, { key: 'ArrowLeft' });
    let buttons = getRemoveButtons(container);
    expect(document.activeElement).toBe(buttons[2]!);

    await fireEvent.keyDown(buttons[2]!, { key: 'Home' });
    buttons = getRemoveButtons(container);
    expect(document.activeElement).toBe(buttons[0]!);

    await fireEvent.keyDown(buttons[0]!, { key: 'End' });
    buttons = getRemoveButtons(container);
    expect(document.activeElement).toBe(buttons[2]!);

    await fireEvent.keyDown(buttons[2]!, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(input);
  });

  test('clicking the remove button removes the chip and focuses the previous chip', async () => {
    const { container } = render(TagInput, {
      props: { value: ['Svelte', 'Bun'] },
    });

    const removeButtons = getRemoveButtons(container);
    await fireEvent.click(removeButtons[1]!);

    expect(getOptions(container)).toHaveLength(1);
    expect(document.activeElement).toBe(getRemoveButtons(container)[0]!);
  });

  test('readonly blocks both commits and removals', async () => {
    const { container } = render(TagInput, {
      props: { readonly: true, value: ['Svelte', 'Bun'] },
    });
    const input = getInput(container);
    input.focus();

    await fireEvent.input(input, { target: { value: 'TypeScript' } });
    await fireEvent.keyDown(input, { key: 'Enter' });
    expect(getOptions(container)).toHaveLength(2);
    expect(input.value).toBe('');

    await fireEvent.keyDown(input, { key: 'Backspace' });
    expect(document.activeElement).toBe(input);

    // In readonly mode there is no remove control at all — nothing to focus and
    // no keyboard path to removal, so the tags are immutable.
    expect(container.querySelector('.cinder-tag-input__remove')).toBeNull();
    expect(getOptions(container)).toHaveLength(2);
  });
});

describe('TagInput form participation', () => {
  test('hidden input updates after commits and removals', async () => {
    const { container } = render(TagInput, {
      props: { name: 'tags', value: ['Svelte'] },
    });
    const input = getInput(container);

    await fireEvent.input(input, { target: { value: 'Bun' } });
    await fireEvent.keyDown(input, { key: 'Enter' });
    let hiddenInputs = Array.from(
      container.querySelectorAll<HTMLInputElement>('input[type="hidden"][name="tags"]'),
    );
    expect(hiddenInputs.map((hiddenInput) => hiddenInput.value)).toEqual(['Svelte', 'Bun']);

    await fireEvent.keyDown(input, { key: 'Backspace' });
    const lastButton = getRemoveButtons(container)[1]!;
    await fireEvent.keyDown(lastButton, { key: 'Delete' });

    hiddenInputs = Array.from(
      container.querySelectorAll<HTMLInputElement>('input[type="hidden"][name="tags"]'),
    );
    expect(hiddenInputs.map((hiddenInput) => hiddenInput.value)).toEqual(['Svelte']);
  });

  test('commitOnSubmit commits a valid uncontrolled draft before form submit handlers read hidden controls', async () => {
    const mount = renderTagInputInForm({
      name: 'tags',
      value: ['Svelte'],
      commitOnSubmit: true,
    });
    let submittedValues: string[] = [];
    mount.form.addEventListener('submit', (event) => {
      event.preventDefault();
      submittedValues = hiddenValues(mount.container, 'tags');
    });

    try {
      const input = getInput(mount.container);
      await fireEvent.input(input, { target: { value: 'Bun' } });

      const event = await submitForm(mount.form);

      expect(event.defaultPrevented).toBe(true);
      expect(submittedValues).toEqual(['Svelte', 'Bun']);
      expect(hiddenValues(mount.container, 'tags')).toEqual(['Svelte', 'Bun']);
      expect(getOptions(mount.container)).toHaveLength(2);
      expect(input.value).toBe('');
    } finally {
      mount.cleanup();
    }
  });

  test('commitOnSubmit preserves current behavior when it is not enabled', async () => {
    const mount = renderTagInputInForm({
      name: 'tags',
      value: ['Svelte'],
    });
    let submittedValues: string[] = [];
    mount.form.addEventListener('submit', (event) => {
      event.preventDefault();
      submittedValues = hiddenValues(mount.container, 'tags');
    });

    try {
      const input = getInput(mount.container);
      await fireEvent.input(input, { target: { value: 'Bun' } });

      await submitForm(mount.form);

      expect(submittedValues).toEqual(['Svelte']);
      expect(hiddenValues(mount.container, 'tags')).toEqual(['Svelte']);
      expect(getOptions(mount.container)).toHaveLength(1);
      expect(input.value).toBe('Bun');
    } finally {
      mount.cleanup();
    }
  });

  test('commitOnSubmit blocks an invalid draft and leaves existing form data unchanged', async () => {
    const mount = renderTagInputInForm({
      name: 'tags',
      commitOnSubmit: true,
      validate: (tag: string) => (tag.includes('@') ? true : 'Enter a valid email tag.'),
    });

    try {
      const input = getInput(mount.container);
      await fireEvent.input(input, { target: { value: 'invalid-tag' } });

      const event = await submitForm(mount.form);

      expect(event.defaultPrevented).toBe(true);
      expect(hiddenValues(mount.container, 'tags')).toEqual([]);
      expect(getOptions(mount.container)).toHaveLength(0);
      expect(input.value).toBe('invalid-tag');
      expect(mount.container.textContent).toContain('Enter a valid email tag.');
    } finally {
      mount.cleanup();
    }
  });

  test('commitOnSubmit blocks a duplicate draft and leaves existing form data unchanged', async () => {
    const mount = renderTagInputInForm({
      name: 'tags',
      value: ['Svelte'],
      commitOnSubmit: true,
    });

    try {
      const input = getInput(mount.container);
      await fireEvent.input(input, { target: { value: 'Svelte' } });

      const event = await submitForm(mount.form);

      expect(event.defaultPrevented).toBe(true);
      expect(hiddenValues(mount.container, 'tags')).toEqual(['Svelte']);
      expect(getOptions(mount.container)).toHaveLength(1);
      expect(input.value).toBe('Svelte');
      expect(mount.container.textContent).toContain('"Svelte" is already added.');
    } finally {
      mount.cleanup();
    }
  });

  test('commitOnSubmit blocks a draft over max and leaves existing form data unchanged', async () => {
    const mount = renderTagInputInForm({
      name: 'tags',
      value: ['Svelte'],
      max: 1,
      commitOnSubmit: true,
    });

    try {
      const input = getInput(mount.container);
      await fireEvent.input(input, { target: { value: 'Bun' } });

      const event = await submitForm(mount.form);

      expect(event.defaultPrevented).toBe(true);
      expect(hiddenValues(mount.container, 'tags')).toEqual(['Svelte']);
      expect(getOptions(mount.container)).toHaveLength(1);
      expect(input.value).toBe('Bun');
      expect(mount.container.textContent).toContain('You can add up to 1 tag.');
    } finally {
      mount.cleanup();
    }
  });

  test('commitOnSubmit does not commit or block disabled tag inputs', async () => {
    const mount = renderTagInputInForm({
      name: 'tags',
      value: ['Svelte'],
      disabled: true,
      commitOnSubmit: true,
    });

    try {
      const input = getInput(mount.container);
      await fireEvent.input(input, { target: { value: 'Bun' } });

      const event = await submitForm(mount.form);

      expect(event.defaultPrevented).toBe(false);
      expect(hiddenValues(mount.container, 'tags')).toEqual(['Svelte']);
      expect(mount.form.elements.namedItem('tags')).not.toBeNull();
      expect(getOptions(mount.container)).toHaveLength(1);
    } finally {
      mount.cleanup();
    }
  });

  test('commitOnSubmit does not commit or block readonly tag inputs', async () => {
    const mount = renderTagInputInForm({
      name: 'tags',
      value: ['Svelte'],
      readonly: true,
      commitOnSubmit: true,
    });

    try {
      const input = getInput(mount.container);
      await fireEvent.input(input, { target: { value: 'Bun' } });

      const event = await submitForm(mount.form);

      expect(event.defaultPrevented).toBe(false);
      expect(hiddenValues(mount.container, 'tags')).toEqual(['Svelte']);
      expect(mount.form.elements.namedItem('tags')).not.toBeNull();
      expect(getOptions(mount.container)).toHaveLength(1);
      expect(input.value).toBe('');
    } finally {
      mount.cleanup();
    }
  });

  test('commitOnSubmit supports controlled values when the parent updates onValueChange', async () => {
    const onsubmit = mock<(event: SubmitEvent) => void>((event) => event.preventDefault());
    const { container } = render(TagInputControlledFormFixture, {
      props: {
        name: 'tags',
        onsubmit,
      },
    });
    const form = requiredInstance(container.querySelector('form'), HTMLFormElement);
    const input = getInput(container);

    await fireEvent.input(input, { target: { value: 'Bun' } });
    const event = await submitForm(form);

    expect(event.defaultPrevented).toBe(true);
    expect(onsubmit).toHaveBeenCalledTimes(1);
    expect(hiddenValues(container, 'tags')).toEqual(['Svelte', 'Bun']);
    expect((form.elements.namedItem('tags') as RadioNodeList).length).toBe(2);
    expect(getOptions(container)).toHaveLength(2);
    expect(input.value).toBe('');
  });

  test('disabled tag inputs do not contribute hidden values to form data', () => {
    const mount = renderTagInputInForm({
      name: 'tags',
      disabled: true,
      value: ['Svelte', 'Bun'],
    });

    try {
      const hiddenInputs = Array.from(
        mount.container.querySelectorAll<HTMLInputElement>('input[type="hidden"][name="tags"]'),
      );
      expect(hiddenInputs).toHaveLength(2);
      expect(hiddenInputs.every((hiddenInput) => hiddenInput.disabled)).toBe(true);

      const formData = new FormData(mount.form);
      expect(formData.getAll('tags')).toEqual([]);
    } finally {
      mount.cleanup();
    }
  });

  test('uncontrolled reset restores value, clears draft text, clears inline error, and does not fire onValueChange', async () => {
    const onValueChange = mock((_tags: string[]) => {});
    const mount = renderTagInputInForm({
      name: 'tags',
      value: ['Svelte'],
      max: 1,
      onValueChange,
    });

    try {
      const input = getInput(mount.container);
      await fireEvent.input(input, { target: { value: 'Bun' } });
      await fireEvent.keyDown(input, { key: 'Enter' });

      expect(getOptions(mount.container)).toHaveLength(1);
      expect(mount.container.textContent).toContain('You can add up to 1 tag.');
      expect(onValueChange).not.toHaveBeenCalled();

      await fireEvent.input(input, { target: { value: 'Draft tag' } });
      mount.form.dispatchEvent(new Event('reset', { bubbles: true, cancelable: true }));
      await tick();

      expect(getOptions(mount.container)).toHaveLength(1);
      expect(getOptions(mount.container)[0]?.textContent).toContain('Svelte');
      expect(input.value).toBe('');
      expect(mount.container.textContent).not.toContain('You can add up to 1 tag.');
      const hiddenInputs = Array.from(
        mount.container.querySelectorAll<HTMLInputElement>('input[type="hidden"][name="tags"]'),
      );
      expect(hiddenInputs.map((hiddenInput) => hiddenInput.value)).toEqual(['Svelte']);
      expect(onValueChange).not.toHaveBeenCalled();
    } finally {
      mount.cleanup();
    }
  });

  test('canceled reset leaves committed tags and draft text unchanged', async () => {
    const onValueChange = mock((_tags: string[]) => {});
    const mount = renderTagInputInForm({
      name: 'tags',
      value: ['Svelte'],
      onValueChange,
    });

    try {
      const input = getInput(mount.container);
      await fireEvent.input(input, { target: { value: 'Bun' } });
      await fireEvent.keyDown(input, { key: 'Enter' });
      await fireEvent.input(input, { target: { value: 'Draft tag' } });

      mount.form.addEventListener('reset', (event) => event.preventDefault(), { once: true });
      mount.form.dispatchEvent(new Event('reset', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await tick();

      expect(getOptions(mount.container)).toHaveLength(2);
      expect(getOptions(mount.container)[0]?.textContent).toContain('Svelte');
      expect(getOptions(mount.container)[1]?.textContent).toContain('Bun');
      expect(input.value).toBe('Draft tag');
      const hiddenInputs = Array.from(
        mount.container.querySelectorAll<HTMLInputElement>('input[type="hidden"][name="tags"]'),
      );
      expect(hiddenInputs.map((hiddenInput) => hiddenInput.value)).toEqual(['Svelte', 'Bun']);
      expect(onValueChange).toHaveBeenCalledTimes(1);
    } finally {
      mount.cleanup();
    }
  });

  test('reset restores the mount-time tag value after local mutation', async () => {
    const onValueChange = mock((_tags: string[]) => {});
    const mount = renderTagInputInForm({
      name: 'tags',
      value: ['Svelte'],
      onValueChange,
    });

    try {
      const input = getInput(mount.container);
      await fireEvent.input(input, { target: { value: 'Bun' } });
      await fireEvent.keyDown(input, { key: 'Enter' });

      expect(onValueChange).toHaveBeenCalledWith(['Svelte', 'Bun']);
      expect(getOptions(mount.container)).toHaveLength(2);
      expect(getOptions(mount.container)[0]?.textContent).toContain('Svelte');
      expect(getOptions(mount.container)[1]?.textContent).toContain('Bun');

      await fireEvent.input(input, { target: { value: 'Draft tag' } });
      expect(input.value).toBe('Draft tag');

      mount.form.dispatchEvent(new Event('reset', { bubbles: true, cancelable: true }));
      await tick();

      expect(getOptions(mount.container)).toHaveLength(1);
      expect(getOptions(mount.container)[0]?.textContent).toContain('Svelte');
      expect(input.value).toBe('');
      const hiddenInputs = Array.from(
        mount.container.querySelectorAll<HTMLInputElement>('input[type="hidden"][name="tags"]'),
      );
      expect(hiddenInputs.map((hiddenInput) => hiddenInput.value)).toEqual(['Svelte']);
    } finally {
      mount.cleanup();
    }
  });
});

describe('TagInput FormField wiring', () => {
  test('listbox reads aria-labelledby from FormField while input reads aria-describedby', () => {
    const { container } = render(FormFieldTagInputFixture, {
      props: {
        fieldId: 'tag-field',
        fieldLabel: 'Tags',
        fieldDescription: 'Add technologies',
      },
    });

    expect(getListbox(container).getAttribute('aria-labelledby')).toBe('tag-field-label');
    expect(getInput(container).getAttribute('aria-describedby')).toBe('tag-field-description');
    expect(container.querySelector('.cinder-tag-input')?.hasAttribute('aria-describedby')).toBe(
      false,
    );
  });

  test('input inherits invalid state and required semantics from FormField without rendering native required', () => {
    const { container } = render(FormFieldTagInputFixture, {
      props: {
        fieldId: 'required-tags',
        fieldLabel: 'Tags',
        fieldError: 'Required',
        fieldRequired: true,
      },
    });

    const input = getInput(container);
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('aria-required')).toBe('true');
    expect(input.hasAttribute('required')).toBe(false);
    expect(container.querySelector('.cinder-tag-input')?.hasAttribute('data-invalid')).toBe(true);
  });

  test('disabled FormField context sets data-disabled on the root and disables the input', () => {
    const { container } = render(FormFieldTagInputFixture, {
      props: {
        fieldId: 'disabled-tags',
        fieldLabel: 'Tags',
        fieldDisabled: true,
      },
    });

    expect(container.querySelector('.cinder-tag-input')?.hasAttribute('data-disabled')).toBe(true);
    expect(getInput(container).disabled).toBe(true);
  });

  test('warns when the TagInput id differs from its wrapping FormField control id', () => {
    const originalWarn = console.warn;
    const warn = mock(() => {});
    console.warn = warn;

    try {
      render(FormFieldTagInputFixture, {
        props: {
          fieldId: 'tag-field',
          fieldLabel: 'Tags',
          tagInputId: 'tag-input',
        },
      });

      expect(warn).toHaveBeenCalledWith(
        '[cinder/TagInput] id mismatch: TagInput id="tag-input" but wrapping FormField expects controlId="tag-field". Set the same id on both.',
      );
    } finally {
      console.warn = originalWarn;
    }
  });

  test('warns when required is set with no wrapping FormField supplying required context', () => {
    const originalWarn = console.warn;
    const warn = mock(() => {});
    console.warn = warn;

    try {
      render(TagInput, { props: { id: 'standalone-required', required: true } });

      expect(warn).toHaveBeenCalledWith(
        "[cinder/TagInput] ignores the native 'required' prop; set required on the wrapping FormField instead.",
      );
    } finally {
      console.warn = originalWarn;
    }
  });

  test('does not warn when the wrapping FormField already supplies required context', () => {
    const originalWarn = console.warn;
    const warn = mock(() => {});
    console.warn = warn;

    try {
      render(FormFieldTagInputFixture, {
        props: {
          fieldId: 'required-context-tags',
          fieldLabel: 'Tags',
          fieldRequired: true,
          tagInputRequired: true,
        },
      });

      expect(warn).not.toHaveBeenCalledWith(
        "[cinder/TagInput] ignores the native 'required' prop; set required on the wrapping FormField instead.",
      );
    } finally {
      console.warn = originalWarn;
    }
  });
});

describe('TagInput ARIA live announcements', () => {
  test('announces "<tag> added." in the live region after committing via Enter', async () => {
    const { container } = render(TagInput, { id: 'live-add' });
    const input = requiredInstance(container.querySelector('input'), HTMLInputElement);

    await fireEvent.input(input, { target: { value: 'Svelte' } });
    await fireEvent.keyDown(input, { key: 'Enter' });

    // VisuallyHiddenLiveRegion sets its text on a timer of its own (blank, then set).
    await waitFor(() =>
      expect(container.querySelector('[role="status"]')?.textContent).toContain('Svelte added.'),
    );
  });

  test('announces "<tag> removed." after clicking the remove button', async () => {
    const { container } = render(TagInput, { id: 'live-remove', value: ['Svelte'] });

    const removeButton = requiredInstance(
      container.querySelector('.cinder-tag-input__remove'),
      HTMLElement,
    );
    expect(removeButton).not.toBeNull();

    await fireEvent.click(removeButton);

    await waitFor(() =>
      expect(container.querySelector('[role="status"]')?.textContent).toContain('Svelte removed.'),
    );
  });

  test('consecutive identical add announcements both fire via blank-then-set', async () => {
    // This test specifically exercises the blank-then-set reset path: the same
    // announcement string ("Svelte added.") must re-fire even when the live
    // region already contains that exact text from the previous commit. A naive
    // assignment of the same string would be a no-op for the AT; blank-then-set
    // is the only mechanism that guarantees re-announcement.
    const { container } = render(TagInput, { id: 'live-repeat', duplicateValuesAllowed: true });
    const input = requiredInstance(container.querySelector('input'), HTMLInputElement);

    // First add — live region should show "Svelte added."
    await fireEvent.input(input, { target: { value: 'Svelte' } });
    await fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() =>
      expect(container.querySelector('[role="status"]')?.textContent).toContain('Svelte added.'),
    );

    // Second add of the SAME value (duplicateValuesAllowed=true, no intervening removal).
    // The live region still holds "Svelte added." — the announcementSequence bump
    // re-runs the region's effect, which blanks the text to '' first so the
    // identical string re-triggers the AT.
    await fireEvent.input(input, { target: { value: 'Svelte' } });
    await fireEvent.keyDown(input, { key: 'Enter' });

    // Load-bearing assertion: after the second add (before the deferred setTimeout(0)
    // fires) the region must transition through the blank state. Without the
    // announcementSequence fix, the same-value $state assignment is a Svelte 5 no-op,
    // the effect never runs, and the content stays "Svelte added." — making THIS
    // assertion fail. That is what makes this a genuine regression guard.
    await tick();
    expect(container.querySelector('[role="status"]')?.textContent?.trim()).toBe('');

    // Once the deferred set runs the content must be back to "Svelte added." — proving the
    // identical message was genuinely re-announced.
    await waitFor(() =>
      expect(container.querySelector('[role="status"]')?.textContent).toContain('Svelte added.'),
    );
  });
});

describe('TagInput controlled value reconciliation (chip focus identity)', () => {
  test('a controlled prepend keeps the same DOM node and real focus on the focused chip', async () => {
    const { container, rerender } = render(TagInput, {
      props: { value: ['alpha', 'beta'] },
    });
    const betaButton = getRemoveButtons(container)[1]!;
    // `fireEvent.focus` only dispatches the event; it does not move real
    // `document.activeElement` in happy-dom. Call the native method so the
    // reconciliation effect's real-focus check has something genuine to see.
    betaButton.focus();
    await tick();
    expect(document.activeElement).toBe(betaButton);

    // Fresh array reference, prepended — a genuine controlled (parent-driven) write.
    await rerender({ value: ['new', 'alpha', 'beta'] });
    await tick();

    const buttonsAfter = getRemoveButtons(container);
    expect(buttonsAfter).toHaveLength(3);
    // Same physical DOM node still holds real browser focus.
    expect(document.activeElement).toBe(betaButton);
    expect(buttonsAfter[2]).toBe(betaButton);
    // The roving tab stop moved with it, to beta's new index.
    expect(buttonsAfter[2]?.getAttribute('tabindex')).toBe('0');
    expect(buttonsAfter[0]?.getAttribute('tabindex')).toBe('-1');
  });

  test('reordering keeps the focused chip identity so Delete removes the originally focused tag', async () => {
    const onValueChange = mock((_tags: string[]) => {});
    const { container, rerender } = render(TagInput, {
      props: { value: ['alpha', 'beta', 'gamma'], onValueChange },
    });
    const betaButton = getRemoveButtons(container)[1]!;
    betaButton.focus();
    await tick();

    // Reorder so beta moves from index 1 to index 2, with a brand-new array.
    await rerender({ value: ['gamma', 'alpha', 'beta'], onValueChange });
    await tick();

    const buttonsAfter = getRemoveButtons(container);
    expect(document.activeElement).toBe(betaButton);
    expect(buttonsAfter[2]).toBe(betaButton);

    // Delete on the still-focused button removes beta, not whatever tag now
    // sits at beta's *old* index.
    await fireEvent.keyDown(betaButton, { key: 'Delete' });
    expect(onValueChange).toHaveBeenCalledWith(['gamma', 'alpha']);
  });

  test('duplicate-count changes reuse ids left-to-right without a duplicate-key crash', async () => {
    const { container, rerender } = render(TagInput, {
      props: { value: ['alpha', 'beta'] },
    });
    const betaButton = getRemoveButtons(container)[1]!;
    betaButton.focus();
    await tick();

    await rerender({ value: ['new', 'alpha', 'beta'] });
    await tick();
    expect(document.activeElement).toBe(betaButton);

    // Collapse to two occurrences of the same value. Beta (real DOM focus) is
    // gone from the reconciled list; this must not throw a Svelte
    // each_key_duplicate error, and the surviving alpha occurrences render.
    await rerender({ value: ['alpha', 'alpha'] });
    await tick();

    expect(getOptions(container)).toHaveLength(2);
    // Beta held real DOM focus and disappeared, so focus moves to the input.
    expect(document.activeElement).toBe(getInput(container));
  });

  test('removing the focused chip leaves focus untouched when the user has focus elsewhere on the page', async () => {
    const outsideButton = document.createElement('button');
    outsideButton.textContent = 'Outside';
    document.body.appendChild(outsideButton);

    try {
      const { container, rerender } = render(TagInput, {
        props: { value: ['alpha', 'beta'] },
      });
      const betaButton = getRemoveButtons(container)[1]!;
      await fireEvent.focus(betaButton);
      // User moves focus away from the chip list entirely before the controlled update lands.
      outsideButton.focus();
      expect(document.activeElement).toBe(outsideButton);

      await rerender({ value: ['alpha'] });
      await tick();

      // Focus must stay exactly where the user left it — never redirected to the input.
      expect(document.activeElement).toBe(outsideButton);
    } finally {
      outsideButton.remove();
    }
  });

  test('reconciliation never calls onValueChange for prepend, reorder, or removal', async () => {
    const onValueChange = mock((_tags: string[]) => {});
    const { container, rerender } = render(TagInput, {
      props: { value: ['alpha', 'beta'], onValueChange },
    });
    await fireEvent.focus(getRemoveButtons(container)[1]!);

    await rerender({ value: ['new', 'alpha', 'beta'], onValueChange });
    await tick();
    await rerender({ value: ['beta', 'alpha', 'new'], onValueChange });
    await tick();
    await rerender({ value: ['alpha'], onValueChange });
    await tick();

    expect(onValueChange).not.toHaveBeenCalled();
  });

  test('hidden inputs keep controlled order, names, and values across a reorder', async () => {
    const { container, rerender } = render(TagInput, {
      props: { name: 'tags', value: ['alpha', 'beta', 'gamma'] },
    });
    await fireEvent.focus(getRemoveButtons(container)[1]!);

    await rerender({ name: 'tags', value: ['gamma', 'alpha', 'beta'] });
    await tick();

    expect(hiddenValues(container, 'tags')).toEqual(['gamma', 'alpha', 'beta']);
  });

  test('user-driven Backspace deletion still moves focus via focusAfterRemove(index - 1), unaffected by reconciliation', async () => {
    // Guards against a regression where the id-survival reconciliation effect
    // races with (or overrides) the existing internal-write focus handling.
    const { container } = render(TagInput, {
      props: { value: ['alpha', 'beta', 'gamma'] },
    });
    const middleButton = getRemoveButtons(container)[1]!;
    await fireEvent.keyDown(middleButton, { key: 'Backspace' });
    await tick();

    expect(getOptions(container)).toHaveLength(2);
    expect(document.activeElement).toBe(getRemoveButtons(container)[0]!);
  });
});

describe('TagInput CSS contract', () => {
  test('focus-within ring, invalid override, and forced-colors fallback stay encoded in the CSS', async () => {
    const css = await Bun.file(
      new URL('../../../../tag-input/src/components/tag-input/tag-input.css', import.meta.url),
    ).text();

    expect(css).toContain('.cinder-tag-input__control:focus-within');
    expect(css).toContain('outline: var(--cinder-ring-width) solid transparent;');
    expect(css).toContain('box-shadow:');
    expect(css).toContain('--_cinder-tag-input-ring: var(--cinder-status-danger-solid);');
    expect(css).toContain('@media (forced-colors: active)');
    expect(css).toContain('outline: var(--cinder-ring-width) solid Highlight;');
  });

  test('types at the size every other field types at, not the size of the page around it', async () => {
    const css = await Bun.file(
      new URL('../../../../tag-input/src/components/tag-input/tag-input.css', import.meta.url),
    ).text();
    const inputCss = await Bun.file(
      new URL('../../../../input/src/components/input/input.css', import.meta.url),
    ).text();
    const typed = declarationsFor(css, '.cinder-tag-input__input');
    // `.cinder-input` types at `--cinder-text-sm`, raised to the touch floor on a coarse pointer;
    // inheriting took the page's larger body size.
    const inputSize = /\.cinder-input \{[^}]*font-size: ([^;]+);/.exec(inputCss)?.[1];
    // Input's default is `--cinder-text-sm`, which its own public property can replace; both put
    // the same floor under it.
    expect(inputSize?.replaceAll(/\s+/g, ' ')).toBe(
      'max(var(--_cinder-input-text-size), var(--_cinder-field-text-floor))',
    );
    expect(inputCss).toContain(
      '--_cinder-input-text-size: var(--cinder-input-font-size, var(--cinder-text-sm));',
    );
    expect(typed.get('font-size')).toBe(
      'max(var(--_cinder-field-text-floor, 0px), var(--cinder-text-sm))',
    );
    expect(typed.has('font')).toBe(false);
  });
});

describe('TagInput flat', () => {
  test('marks the field flat only when asked', () => {
    const { container } = render(TagInput, { 'aria-label': 'Tags', flat: true });
    expect(container.querySelector('.cinder-tag-input')?.hasAttribute('data-cinder-flat')).toBe(
      true,
    );
    cleanup();
    const plain = render(TagInput, { 'aria-label': 'Tags' });
    expect(
      plain.container.querySelector('.cinder-tag-input')?.hasAttribute('data-cinder-flat'),
    ).toBe(false);
  });
});

describe('TagInput remove target, empty list and read-only treatment', () => {
  test('the remove button is at least 24px and grows with the text size', async () => {
    const css = await Bun.file(
      new URL('../../../../tag-input/src/components/tag-input/tag-input.css', import.meta.url),
    ).text();
    const remove = declarationsFor(css, '.cinder-tag-input__remove');
    expect(remove.get('inline-size')).toBe('max(1.5rem, 1.5em)');
    expect(remove.get('block-size')).toBe('max(1.5rem, 1.5em)');
    expect(remove.get('flex')).toBe('none');
  });

  test('an empty chip list takes no room, so the placeholder starts at the field inset', async () => {
    const css = await Bun.file(
      new URL('../../../../tag-input/src/components/tag-input/tag-input.css', import.meta.url),
    ).text();
    expect(
      declarationsFor(css, '.cinder-tag-input__listbox:not(:has(> .cinder-tag-input__chip))').get(
        'display',
      ),
    ).toBe('none');
  });

  test('a read-only field is marked and drawn without a box', async () => {
    const { container } = render(TagInput, { value: ['One'], readonly: true });
    expect(container.querySelector('.cinder-tag-input')?.hasAttribute('data-readonly')).toBe(true);
    const css = await Bun.file(
      new URL('../../../../tag-input/src/components/tag-input/tag-input.css', import.meta.url),
    ).text();
    const readonly = declarationsFor(
      css,
      '.cinder-tag-input[data-readonly] .cinder-tag-input__control',
    );
    expect(readonly.get('background')).toBe('transparent');
    expect(readonly.get('border-color')).toBe('transparent');
  });

  test('a field with a max shows how many of them are used, and one without shows no count', () => {
    const capped = render(TagInput, { value: ['One'], max: 3 });
    expect(capped.container.querySelector('.cinder-tag-input__count')?.textContent?.trim()).toBe(
      '1 of 3 added',
    );
    cleanup();
    const open = render(TagInput, { value: ['One'] });
    expect(open.container.querySelector('.cinder-tag-input__count')).toBeNull();
  });

  test('a long chip wraps in full, never clamped, and keeps the whole tag in its title', async () => {
    const long = 'x'.repeat(120);
    const { container } = render(TagInput, { value: [long] });
    expect(container.querySelector('.cinder-tag-input__chip-label')?.getAttribute('title')).toBe(
      long,
    );
    const css = await Bun.file(
      new URL('../../../../tag-input/src/components/tag-input/tag-input.css', import.meta.url),
    ).text();
    const label = declarationsFor(css, '.cinder-tag-input__chip-label');
    expect(label.get('-webkit-line-clamp')).toBeUndefined();
    expect(label.get('overflow')).toBeUndefined();
    expect(label.get('overflow-wrap')).toBe('anywhere');
    expect(label.get('white-space')).toBeUndefined();
  });
});

test('a chip yields width and keeps a fixed radius so a long tag wraps inside it', async () => {
  const css = await Bun.file(
    new URL('../../../../tag-input/src/components/tag-input/tag-input.css', import.meta.url),
  ).text();
  const rule = css.match(/^\s*\.cinder-tag-input__chip\s*\{([^}]*)\}/m)?.[1] ?? '';
  expect(rule).toContain('min-inline-size: 0;');
  expect(rule).toContain('border-radius: var(--cinder-radius-lg);');
});
