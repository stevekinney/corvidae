/// <reference lib="dom" />
import { afterEach, describe, expect, mock, test } from 'bun:test';

import { requiredInstance, setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { render, fireEvent, cleanup } = await import('@testing-library/svelte');

// Unmount renders between tests; shared document.body otherwise leaks activeElement/nodes.
afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

const { default: PinInput } = await import('./pin-input.svelte');

/**
 * Render PinInput with a default accessible name so the dev `No accessible name
 * source` warning does not flood the test output. If the test already supplies
 * a name source (`label`, `aria-label`, or `aria-labelledby`), it is preserved
 * untouched so name-resolution tests still exercise the real precedence.
 *
 * Mirrors the render(PinInput, { props }) shape so call sites only swap the
 * function name.
 */
function renderPin(options: {
  props: { id: string; value: string } & Record<string, unknown>;
}): ReturnType<typeof render> {
  const { props } = options;
  const hasName = 'label' in props || 'aria-label' in props || 'aria-labelledby' in props;
  const resolvedProps = hasName ? props : { ...props, 'aria-label': 'Code' };
  return render(PinInput, { props: resolvedProps });
}

function codeInput(container: Element): HTMLInputElement {
  return requiredInstance(container.querySelector('input'), HTMLInputElement);
}

function cells(container: Element): Element[] {
  return Array.from(container.querySelectorAll('[data-cinder-pin-segment]'));
}

/** Writes `text` into the input with the caret after it, as typing or autofill does. */
async function type(input: HTMLInputElement, text: string): Promise<void> {
  input.value = text;
  input.setSelectionRange(text.length, text.length);
  await fireEvent.input(input);
}

async function paste(input: HTMLInputElement, text: string): Promise<void> {
  const data = new DataTransfer();
  data.setData('text', text);
  await fireEvent.paste(input, { clipboardData: data });
}

describe('PinInput rendering', () => {
  test.each([4, 6, 8])('one named input and a drawn cell for each of %i digits', (length) => {
    const { container } = renderPin({ props: { id: 'otp', value: '', name: 'code', length } });
    expect(container.querySelectorAll('input[name]')).toHaveLength(1);
    expect(cells(container)).toHaveLength(length);
  });

  test('draws 6 cells behind one input by default', () => {
    const { container } = renderPin({ props: { id: 'otp', value: '' } });
    expect(cells(container)).toHaveLength(6);
    expect(container.querySelectorAll('input')).toHaveLength(1);
    expect(codeInput(container).id).toBe('otp');
    expect(codeInput(container).maxLength).toBe(6);
  });

  test('the cells are hidden from assistive technology', () => {
    const { container } = renderPin({ props: { id: 'otp', value: '' } });
    for (const cell of cells(container)) {
      expect(cell.closest('[aria-hidden="true"]')).not.toBeNull();
    }
  });

  test('honors configurable length', () => {
    const { container } = renderPin({ props: { id: 'otp', value: '', length: 4 } });
    expect(cells(container)).toHaveLength(4);
    expect(codeInput(container).maxLength).toBe(4);
  });

  test('clamps length below 1 to 1', () => {
    const { container } = renderPin({ props: { id: 'otp', value: '', length: 0 } });
    expect(cells(container)).toHaveLength(1);
  });

  test('clamps length above 12 to 12', () => {
    const { container } = renderPin({ props: { id: 'otp', value: '', length: 99 } });
    expect(cells(container)).toHaveLength(12);
  });

  test('group has role="group" and references the label, which names the input', () => {
    const { container } = renderPin({
      props: { id: 'otp', value: '', label: 'Verification code' },
    });
    const group = container.querySelector('[role="group"]')!;
    expect(group).not.toBeNull();
    expect(group.getAttribute('aria-labelledby')).toBe('otp-label');
    const labelElement = container.querySelector('#otp-label');
    expect(labelElement?.textContent?.trim()).toBe('Verification code');
    expect(labelElement?.getAttribute('for')).toBe('otp');
    expect(codeInput(container).getAttribute('aria-labelledby')).toBe('otp-label');
  });

  test('falls back to aria-label when no other name source is supplied', () => {
    const { container } = renderPin({
      props: { id: 'otp', value: '', 'aria-label': 'Security code' },
    });
    const group = container.querySelector('[role="group"]')!;
    expect(group.getAttribute('aria-label')).toBe('Security code');
    expect(group.getAttribute('aria-labelledby')).toBeNull();
    expect(codeInput(container).getAttribute('aria-label')).toBe('Security code');
    expect(codeInput(container).getAttribute('aria-labelledby')).toBeNull();
  });

  test('the input carries name only when one is provided', () => {
    const { container: noName } = renderPin({ props: { id: 'a', value: '' } });
    expect(codeInput(noName).hasAttribute('name')).toBe(false);

    const { container: withName } = renderPin({
      props: { id: 'b', value: '123', name: 'otp' },
    });
    expect(codeInput(withName).getAttribute('name')).toBe('otp');
    expect(codeInput(withName).value).toBe('123');
    expect(withName.querySelector('input[type="hidden"]')).toBeNull();
  });

  test('the input carries the one-time-code autocomplete hint', () => {
    const { container } = renderPin({ props: { id: 'otp', value: '' } });
    expect(codeInput(container).getAttribute('autocomplete')).toBe('one-time-code');
  });
});

describe('PinInput filtering', () => {
  test('filters non-digits in numeric mode on initial value', () => {
    const { container } = renderPin({ props: { id: 'otp', value: 'a1b2c3' } });
    expect(codeInput(container).value).toBe('123');
  });

  test('rejects typed letters in numeric mode without reporting a change', async () => {
    const onValueChange = mock((_value: string) => {});
    const { container } = renderPin({ props: { id: 'otp', value: '', onValueChange } });
    await type(codeInput(container), 'a');
    expect(codeInput(container).value).toBe('');
    expect(onValueChange).not.toHaveBeenCalled();
  });

  test('keeps the caret in place when a typed character is refused', async () => {
    const { container } = renderPin({ props: { id: 'otp', value: '12' } });
    const input = codeInput(container);
    input.value = '1a2';
    input.setSelectionRange(2, 2);
    await fireEvent.input(input);
    expect(input.value).toBe('12');
    expect(input.selectionStart).toBe(1);
  });

  test('accepts letters and digits in alphanumeric mode', () => {
    const { container } = renderPin({
      props: { id: 'otp', value: 'ab12!@cd', mode: 'alphanumeric', length: 6 },
    });
    expect(codeInput(container).value).toBe('ab12cd');
  });
});

describe('PinInput caret', () => {
  test('marks the cell the caret is in while focused', async () => {
    const { container } = renderPin({ props: { id: 'otp', value: '12', length: 4 } });
    const input = codeInput(container);
    input.setSelectionRange(1, 1);
    await fireEvent.focus(input);
    expect(cells(container).map((cell) => cell.hasAttribute('data-cinder-active'))).toEqual([
      false,
      true,
      false,
      false,
    ]);
    await fireEvent.blur(input);
    expect(container.querySelector('[data-cinder-active]')).toBeNull();
  });

  test('a full code keeps the caret on the last cell', async () => {
    const { container } = renderPin({ props: { id: 'otp', value: '1234', length: 4 } });
    const input = codeInput(container);
    input.setSelectionRange(4, 4);
    await fireEvent.focus(input);
    expect(cells(container)[3]!.hasAttribute('data-cinder-active')).toBe(true);
  });

  test('typing inside a full code selects the character at the caret to replace it', async () => {
    const { container } = renderPin({ props: { id: 'otp', value: '1234', length: 4 } });
    const input = codeInput(container);
    input.setSelectionRange(1, 1);
    await fireEvent(
      input,
      new InputEvent('beforeinput', { inputType: 'insertText', data: '9', bubbles: true }),
    );
    expect([input.selectionStart, input.selectionEnd]).toEqual([1, 2]);
  });

  test('a refused character in a full code is cancelled before any digit is selected', () => {
    const { container } = renderPin({ props: { id: 'otp', value: '1234', length: 4 } });
    const input = codeInput(container);
    input.setSelectionRange(0, 0);
    const event = new InputEvent('beforeinput', {
      inputType: 'insertText',
      data: 'x',
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 0]);
  });

  test('a required code is invalid until every character is in', () => {
    const short = renderPin({ props: { id: 'short', value: '1', length: 4, required: true } });
    expect(codeInput(short.container).validity.patternMismatch).toBe(true);
    const full = renderPin({ props: { id: 'full', value: '1234', length: 4, required: true } });
    expect(codeInput(full.container).validity.valid).toBe(true);
    const optional = renderPin({ props: { id: 'optional', value: '1', length: 4 } });
    expect(codeInput(optional.container).hasAttribute('pattern')).toBe(false);
  });

  test('leaves a selection of the whole code for the insert to replace', async () => {
    const { container } = renderPin({ props: { id: 'otp', value: '1234', length: 4 } });
    const input = codeInput(container);
    input.setSelectionRange(0, 4);
    await fireEvent(
      input,
      new InputEvent('beforeinput', { inputType: 'insertText', data: '9', bubbles: true }),
    );
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 4]);
  });
});

describe('PinInput paste and autofill', () => {
  test('paste filters before the length can cut it', async () => {
    const { container } = renderPin({ props: { id: 'otp', value: '', length: 6 } });
    const input = codeInput(container);
    input.setSelectionRange(0, 0);
    await paste(input, '123-456');
    expect(input.value).toBe('123456');
  });

  test('paste writes over the characters from the caret', async () => {
    const { container } = renderPin({ props: { id: 'otp', value: '1234', length: 4 } });
    const input = codeInput(container);
    input.setSelectionRange(1, 1);
    await paste(input, '99');
    expect(input.value).toBe('1994');
  });

  test('autofill of the whole code lands in the input', async () => {
    const { container } = renderPin({ props: { id: 'otp', value: '', length: 4 } });
    await type(codeInput(container), '4321');
    expect(codeInput(container).value).toBe('4321');
  });
});

describe('PinInput masked mode', () => {
  test('renders a password input but emits the raw value', () => {
    const { container } = renderPin({
      props: { id: 'otp', value: '1234', masked: true, length: 4 },
    });
    expect(codeInput(container).getAttribute('type')).toBe('password');
    expect(codeInput(container).value).toBe('1234');
  });
});

describe('PinInput error / disabled / required', () => {
  test('error sets aria-invalid on the group and the input and renders message', () => {
    const { container } = renderPin({
      props: { id: 'otp', value: '', error: 'Invalid code', length: 3 },
    });
    const group = container.querySelector<HTMLElement>('[role="group"]');
    expect(group?.getAttribute('aria-invalid')).toBe('true');
    expect(codeInput(container).getAttribute('aria-invalid')).toBe('true');
    expect(container.querySelector('#otp-error')?.textContent).toContain('Invalid code');
  });

  test('group invalid state reaches the cell styling', async () => {
    const css = await Bun.file(new URL('./pin-input.css', import.meta.url)).text();
    expect(css).toContain(".cinder-pin-input[aria-invalid='true'] .cinder-pin-input__segment");
  });

  // That all twelve cells of a long code fit a 320px page, readable and focusable, needs layout:
  // the core `unhydrated-composite-fields.playwright.ts` spec proves it in a browser.
  test('a long code never wraps an orphan cell onto a second row', async () => {
    const css = await Bun.file(new URL('./pin-input.css', import.meta.url)).text();
    expect(css).toMatch(/\.cinder-pin-input__cells \{[^}]*flex-wrap: nowrap;/);
  });

  test('a cell is a square at any size, so shrunk cells never stay as tall as full ones', async () => {
    const css = await Bun.file(new URL('./pin-input.css', import.meta.url)).text();
    expect(css).toMatch(/__segment \{[^}]*aspect-ratio: 1;/);
    expect(css).not.toMatch(/__segment \{[^}]*min-block-size: 3rem/);
  });

  test('description and error compose into the input aria-describedby', () => {
    const { container } = renderPin({
      props: {
        id: 'otp',
        value: '',
        description: 'Enter the 6-digit code.',
        error: 'Code expired.',
      },
    });
    const describedBy = codeInput(container).getAttribute('aria-describedby') ?? '';
    expect(describedBy).toContain('otp-description');
    expect(describedBy).toContain('otp-error');
  });

  test('a disabled field disables the input, so it submits nothing', () => {
    const { container } = renderPin({
      props: { id: 'otp', value: '1', name: 'otp', disabled: true },
    });
    expect(codeInput(container).disabled).toBe(true);
  });

  test('aria-required is on the input, not on the group', () => {
    const { container } = renderPin({ props: { id: 'otp', value: '', required: true } });
    expect(codeInput(container).getAttribute('aria-required')).toBe('true');
    expect(codeInput(container).required).toBe(true);
    const group = container.querySelector('[role="group"]')!;
    expect(group.getAttribute('aria-required')).toBeNull();
  });
});

describe('PinInput onValueChange', () => {
  test('fires for user-initiated input', async () => {
    const onValueChange = mock((_value: string) => {});
    const { container } = renderPin({
      props: { id: 'otp', value: '', length: 4, onValueChange },
    });
    await type(codeInput(container), '5');
    expect(onValueChange).toHaveBeenCalledWith('5');
  });

  test('fires for paste', async () => {
    const onValueChange = mock((_value: string) => {});
    const { container } = renderPin({
      props: { id: 'otp', value: '', length: 4, onValueChange },
    });
    const input = codeInput(container);
    input.setSelectionRange(0, 0);
    await paste(input, '1234');
    expect(onValueChange).toHaveBeenCalledWith('1234');
  });

  test('does not fire on external value prop synchronization', async () => {
    const onValueChange = mock((_value: string) => {});
    const { rerender } = renderPin({
      props: { id: 'otp', value: '', length: 4, onValueChange },
    });
    await rerender({ id: 'otp', value: '12', length: 4, onValueChange });
    expect(onValueChange).not.toHaveBeenCalled();
  });
});

describe('PinInput normalization without write-back', () => {
  test('the input carries the filtered value, and onValueChange is not fired by it', () => {
    // Regression: the removed $effect write-back used to set value = filtered,
    // normalizing the bound prop in-place. The input shows and submits
    // normalizedValue ($derived) without touching the bindable prop.
    const onValueChange = mock((_value: string) => {});
    const { container } = renderPin({
      props: { id: 'otp', value: 'x9y8', name: 'code', length: 4, onValueChange },
    });
    expect(codeInput(container).value).toBe('98');
    expect(onValueChange).not.toHaveBeenCalled();
  });
});
