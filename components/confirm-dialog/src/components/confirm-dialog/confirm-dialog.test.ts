/// <reference lib="dom" />
import { afterEach, describe, expect, mock, test } from 'bun:test';

import { requiredInstance, setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

// happy-dom does not implement HTMLDialogElement.showModal / close — stub them
// so the $effect inside modal.svelte doesn't throw when open=true.
if (typeof HTMLDialogElement !== 'undefined') {
  if (!HTMLDialogElement.prototype.showModal) {
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
      value: function () {
        this.setAttribute('open', '');
      },
      configurable: true,
      writable: true,
    });
  }
  if (!HTMLDialogElement.prototype.close) {
    Object.defineProperty(HTMLDialogElement.prototype, 'close', {
      value: function () {
        this.removeAttribute('open');
      },
      configurable: true,
      writable: true,
    });
  }
}

const { render, fireEvent, cleanup, waitFor } = await import('@testing-library/svelte');

// Unmount renders between tests; shared document.body otherwise leaks activeElement/nodes.
afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

const { tick } = await import('svelte');
const { default: ConfirmDialog } = await import('./confirm-dialog.svelte');

function footerButtons(container: HTMLElement): [HTMLButtonElement, HTMLButtonElement] {
  const footer = container.querySelector('.cinder-modal__footer');
  if (!(footer instanceof HTMLElement)) {
    throw new Error('Expected ConfirmDialog to render a modal footer.');
  }

  const buttons = Array.from(footer.querySelectorAll('button'));
  if (buttons.length !== 2) {
    throw new Error(`Expected ConfirmDialog footer to render 2 buttons, found ${buttons.length}.`);
  }

  const cancelButton = buttons.at(0);
  const confirmButton = buttons.at(1);
  if (!cancelButton || !confirmButton) {
    throw new Error('Expected ConfirmDialog footer buttons to be present.');
  }

  return [cancelButton, confirmButton];
}

describe('ConfirmDialog', () => {
  test('renders closed by default — no panel content when open=false', () => {
    const { container } = render(ConfirmDialog, {
      props: {
        open: false,
        title: 'Delete account?',
        confirmLabel: 'Delete',
        onConfirm: () => {},
      },
    });
    // Dialog element is present (mounted) but panel content is absent when closed
    expect(container.querySelector('.cinder-modal__panel')).toBeNull();
  });

  test('renders open with title and inherits aria-labelledby', () => {
    const { container } = render(ConfirmDialog, {
      props: {
        open: true,
        title: 'Delete account?',
        confirmLabel: 'Delete',
        onConfirm: () => {},
      },
    });
    const dialog = container.querySelector('dialog');
    expect(dialog).not.toBeNull();
    expect(dialog?.getAttribute('aria-labelledby')).not.toBeNull();
    expect(container.querySelector('.cinder-modal__title')?.textContent).toContain(
      'Delete account?',
    );
  });

  test('description wires aria-describedby to the <p> element', () => {
    const { container } = render(ConfirmDialog, {
      props: {
        open: true,
        title: 'Delete account?',
        description: 'This cannot be undone.',
        confirmLabel: 'Delete',
        onConfirm: () => {},
      },
    });
    const dialog = requiredInstance(container.querySelector('dialog'), HTMLDialogElement);
    const descriptionParagraph = requiredInstance(
      container.querySelector('.cinder-confirm-dialog__description'),
      HTMLElement,
    );
    expect(descriptionParagraph).not.toBeNull();
    expect(descriptionParagraph.textContent).toContain('This cannot be undone.');
    const describedById = dialog.getAttribute('aria-describedby');
    expect(describedById).not.toBeNull();
    // Both reference the same ID — description paragraph's id matches aria-describedby.
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    expect(descriptionParagraph.id).toBe(describedById!);
  });

  test('aria-describedby is absent when description is omitted', () => {
    const { container } = render(ConfirmDialog, {
      props: {
        open: true,
        title: 'Delete account?',
        confirmLabel: 'Delete',
        onConfirm: () => {},
      },
    });
    const dialog = container.querySelector('dialog');
    expect(dialog?.hasAttribute('aria-describedby')).toBe(false);
  });

  test('typed confirmation requires a trimmed case-insensitive match and resets on reopen', async () => {
    const onConfirm = mock();
    const view = render(ConfirmDialog, {
      props: {
        open: true,
        title: 'Delete repository?',
        confirmLabel: 'Delete',
        typeToConfirm: ' Cinder ',
        onConfirm,
      },
    });

    const input = requiredInstance(
      view.getByLabelText('Type "Cinder" to confirm'),
      HTMLInputElement,
    );
    const confirmButton = requiredInstance(
      view.getByRole('button', { name: 'Delete' }),
      HTMLButtonElement,
    );
    expect(input.autocomplete).toBe('off');
    expect(confirmButton.disabled).toBe(true);

    await fireEvent.input(input, { target: { value: '  cInDeR  ' } });
    expect(confirmButton.disabled).toBe(false);
    await fireEvent.click(confirmButton);
    expect(onConfirm).toHaveBeenCalledTimes(1);

    await view.rerender({
      open: true,
      title: 'Delete repository?',
      confirmLabel: 'Delete',
      typeToConfirm: ' Cinder ',
      onConfirm,
    });
    expect(
      requiredInstance(view.getByLabelText('Type "Cinder" to confirm'), HTMLInputElement).value,
    ).toBe('');
    expect(
      requiredInstance(view.getByRole('button', { name: 'Delete' }), HTMLButtonElement).disabled,
    ).toBe(true);
  });

  test('typed confirmation supports a custom visible label', () => {
    const view = render(ConfirmDialog, {
      props: {
        open: true,
        title: 'Delete repository?',
        confirmLabel: 'Delete',
        typeToConfirm: 'Cinder',
        typeToConfirmLabel: 'Enter the repository name',
        onConfirm: () => {},
      },
    });
    expect(view.getByLabelText('Enter the repository name')).not.toBeNull();
  });

  test('blank typed confirmation labels fall back to the accessible default', () => {
    const view = render(ConfirmDialog, {
      props: {
        open: true,
        title: 'Delete repository?',
        confirmLabel: 'Delete',
        typeToConfirm: 'Cinder',
        typeToConfirmLabel: '   ',
        onConfirm: () => {},
      },
    });
    expect(view.getByLabelText('Type "Cinder" to confirm')).not.toBeNull();
  });

  test('whitespace-only typed confirmation is treated as unset', () => {
    const view = render(ConfirmDialog, {
      props: {
        open: true,
        title: 'Delete repository?',
        confirmLabel: 'Delete',
        typeToConfirm: '   ',
        onConfirm: () => {},
      },
    });
    expect(view.container.querySelector('.cinder-confirm-dialog__typed-confirmation')).toBeNull();
    expect(
      requiredInstance(view.getByRole('button', { name: 'Delete' }), HTMLButtonElement).disabled,
    ).toBe(false);
  });

  test('options carry a plain list as flat rows and a note as the muted description (COR-2232)', async () => {
    const css = await Bun.file(new URL('./confirm-dialog.css', import.meta.url)).text();
    // A direct list is flat rows: no bullets, a hairline between rows, no box of its own.
    const list = css.match(/\.cinder-confirm-dialog__options > ul \{[^}]*\}/u)?.[0] ?? '';
    expect(list).toContain('list-style: none');
    expect(list).not.toMatch(/background|box-shadow|border-radius/u);
    const row = css.match(/\.cinder-confirm-dialog__options > ul > li \{[^}]*\}/u)?.[0] ?? '';
    expect(row).toContain(
      'border-block-start: var(--cinder-border-width) solid var(--cinder-border-muted)',
    );
    expect(row).toContain('overflow-wrap: anywhere');
    // Rows are small text a space-1 apart, so a list of ids does not push the field below the fold.
    expect(row).toContain('font-size: var(--cinder-text-sm)');
    expect(row).toContain('padding-block: var(--cinder-space-1)');
    // The description is the louder sentence: default colour at the body's size.
    const description = css.match(/\.cinder-confirm-dialog__description \{[^}]*\}/u)?.[0] ?? '';
    expect(description).toContain('color: var(--cinder-text-default)');
    expect(description).toContain('font-size: var(--cinder-text-body)');
    // The first row has no padding above it, so the line that leads the list sits 16px above it.
    const first =
      css.match(/\.cinder-confirm-dialog__options > ul > li:first-child \{[^}]*\}/u)?.[0] ?? '';
    expect(first).toContain('padding-block-start: 0');
    expect(first).toContain('border-block-start: 0');
    // A direct note is the description's muted small treatment.
    const note = css.match(/\.cinder-confirm-dialog__options > p \{[^}]*\}/u)?.[0] ?? '';
    expect(note).toContain('var(--cinder-text-muted)');
    expect(note).toContain('var(--cinder-text-sm)');
  });

  test('an identifier in the description or in options is monospace and wraps at any character', async () => {
    const css = await Bun.file(new URL('./confirm-dialog.css', import.meta.url)).text();
    // A workflow id or a filter summary is one long unbroken token; it must not widen the dialog.
    for (const region of ['description', 'options']) {
      const rule =
        css.match(
          new RegExp(`\\.cinder-confirm-dialog__${region} :where\\(code\\) \\{[^}]*\\}`, 'u'),
        )?.[0] ?? '';
      expect(rule).toContain('var(--cinder-font-mono)');
      expect(rule).toContain('overflow-wrap: anywhere');
    }
  });

  test('opening focuses cancel, without the autofocus a sandboxed frame blocks', async () => {
    const { container } = render(ConfirmDialog, {
      props: {
        open: true,
        title: 'Delete account?',
        cancelLabel: 'Cancel',
        confirmLabel: 'Delete',
        onConfirm: () => {},
      },
    });
    // Cancel is first, confirm is second (per plan's footer snippet ordering).
    const [cancelBtn, confirmBtn] = footerButtons(container);
    await waitFor(() => expect(document.activeElement === cancelBtn).toBe(true));
    expect(cancelBtn.autofocus).toBeFalsy();
    expect(confirmBtn.autofocus).toBeFalsy();
  });

  test('destructive=true applies danger variant to the confirm button', () => {
    const { container } = render(ConfirmDialog, {
      props: {
        open: true,
        title: 'Delete account?',
        confirmLabel: 'Delete',
        destructive: true,
        onConfirm: () => {},
      },
    });
    const [, confirmBtn] = footerButtons(container);
    expect(confirmBtn.classList.contains('button-variant-danger')).toBe(true);
  });

  test('destructive=false uses primary variant for the confirm button', () => {
    const { container } = render(ConfirmDialog, {
      props: {
        open: true,
        title: 'Save changes?',
        confirmLabel: 'Save',
        destructive: false,
        onConfirm: () => {},
      },
    });
    const [, confirmBtn] = footerButtons(container);
    expect(confirmBtn.classList.contains('button-variant-primary')).toBe(true);
  });

  test('onConfirm fires and dialog closes when confirm is clicked', async () => {
    let confirmCount = 0;
    let cancelCount = 0;
    let openValue = true;
    const { container } = render(ConfirmDialog, {
      props: {
        get open() {
          return openValue;
        },
        set open(value: boolean) {
          openValue = value;
        },
        title: 'Delete account?',
        confirmLabel: 'Delete',
        onConfirm: () => {
          confirmCount++;
        },
        onCancel: () => {
          cancelCount++;
        },
      },
    });
    const [, confirmBtn] = footerButtons(container);
    await fireEvent.click(confirmBtn);
    expect(confirmCount).toBe(1);
    expect(cancelCount).toBe(0);
    expect(openValue).toBe(false);
  });

  test('onCancel fires and dialog closes when cancel button is clicked', async () => {
    let confirmCount = 0;
    let cancelCount = 0;
    let openValue = true;
    const { container } = render(ConfirmDialog, {
      props: {
        get open() {
          return openValue;
        },
        set open(value: boolean) {
          openValue = value;
        },
        title: 'Delete account?',
        confirmLabel: 'Delete',
        onConfirm: () => {
          confirmCount++;
        },
        onCancel: () => {
          cancelCount++;
        },
      },
    });
    const [cancelBtn] = footerButtons(container);
    await fireEvent.click(cancelBtn);
    expect(cancelCount).toBe(1);
    expect(confirmCount).toBe(0);
    expect(openValue).toBe(false);
  });

  test('onCancel fires on Escape (native cancel event on dialog)', async () => {
    let cancelCount = 0;
    let openValue = true;
    const { container } = render(ConfirmDialog, {
      props: {
        get open() {
          return openValue;
        },
        set open(value: boolean) {
          openValue = value;
        },
        title: 'Delete account?',
        confirmLabel: 'Delete',
        onConfirm: () => {},
        onCancel: () => {
          cancelCount++;
        },
      },
    });
    const dialog = requiredInstance(container.querySelector('dialog'), HTMLDialogElement);
    const cancelEvent = new Event('cancel', { cancelable: true });
    await fireEvent(dialog, cancelEvent);
    await tick();
    expect(cancelCount).toBe(1);
    expect(openValue).toBe(false);
  });

  test('onCancel fires on backdrop click', async () => {
    let cancelCount = 0;
    let openValue = true;
    const { container } = render(ConfirmDialog, {
      props: {
        get open() {
          return openValue;
        },
        set open(value: boolean) {
          openValue = value;
        },
        title: 'Delete account?',
        confirmLabel: 'Delete',
        onConfirm: () => {},
        onCancel: () => {
          cancelCount++;
        },
      },
    });
    const dialog = requiredInstance(container.querySelector('dialog'), HTMLDialogElement);
    await fireEvent.pointerDown(dialog);
    await fireEvent.click(dialog);
    await tick();
    expect(cancelCount).toBe(1);
    expect(openValue).toBe(false);
  });

  test('onCancel fires when the close-X button is clicked', async () => {
    let cancelCount = 0;
    let openValue = true;
    const { container } = render(ConfirmDialog, {
      props: {
        get open() {
          return openValue;
        },
        set open(value: boolean) {
          openValue = value;
        },
        title: 'Delete account?',
        confirmLabel: 'Delete',
        onConfirm: () => {},
        onCancel: () => {
          cancelCount++;
        },
      },
    });
    const closeButton = requiredInstance(
      container.querySelector('.cinder-modal__close'),
      HTMLButtonElement,
    );
    await fireEvent.click(closeButton);
    await tick();
    expect(cancelCount).toBe(1);
    expect(openValue).toBe(false);
  });

  test('parent-driven close does NOT fire onCancel', async () => {
    let cancelCount = 0;
    const { rerender } = render(ConfirmDialog, {
      props: {
        open: true,
        title: 'Delete account?',
        confirmLabel: 'Delete',
        onConfirm: () => {},
        onCancel: () => {
          cancelCount++;
        },
      },
    });
    await rerender({
      open: false,
      title: 'Delete account?',
      confirmLabel: 'Delete',
      onConfirm: () => {},
    });
    expect(cancelCount).toBe(0);
  });

  test('custom labels render in the DOM', () => {
    const { container } = render(ConfirmDialog, {
      props: {
        open: true,
        title: 'Discard?',
        cancelLabel: 'Nope',
        confirmLabel: 'Burn it',
        onConfirm: () => {},
      },
    });
    const [cancelBtn, confirmBtn] = footerButtons(container);
    expect(cancelBtn.textContent?.trim()).toBe('Nope');
    expect(confirmBtn.textContent?.trim()).toBe('Burn it');
  });

  test('triggerRef focus restoration — cancel button closes dialog and triggerRef is accepted', async () => {
    // Focus restoration is owned by Modal's handleClose (fired on the native 'close' event).
    // happy-dom's dialog polyfill does not fire 'close' natively, so we verify the observable
    // contract we own: that clicking cancel sets open=false. Full focus-restore coverage is
    // Modal's responsibility and is covered by existing modal.test.ts tests.
    const trigger = document.createElement('button');
    trigger.textContent = 'Open dialog';
    document.body.appendChild(trigger);

    let openValue = true;
    const { container } = render(ConfirmDialog, {
      props: {
        get open() {
          return openValue;
        },
        set open(value: boolean) {
          openValue = value;
        },
        title: 'Delete account?',
        confirmLabel: 'Delete',
        onConfirm: () => {},
        triggerRef: trigger,
      },
    });

    const [cancelBtn] = footerButtons(container);
    await fireEvent.click(cancelBtn);
    await tick();
    expect(openValue).toBe(false);

    document.body.removeChild(trigger);
  });

  test('reopen after cancel/confirm cycle — cancel button takes focus again', async () => {
    let openValue = true;
    const { container, rerender } = render(ConfirmDialog, {
      props: {
        get open() {
          return openValue;
        },
        set open(value: boolean) {
          openValue = value;
        },
        title: 'Delete account?',
        confirmLabel: 'Delete',
        onConfirm: () => {},
      },
    });

    const [cancelBtn] = footerButtons(container);
    await waitFor(() => expect(document.activeElement === cancelBtn).toBe(true));
    await fireEvent.click(cancelBtn); // cancel → closes
    cancelBtn.blur();
    // The component wrote `open` itself, so the parent's value has to change for a reopen to reach it.
    await rerender({
      open: false,
      title: 'Delete account?',
      confirmLabel: 'Delete',
      onConfirm: () => {},
    });

    openValue = true;
    await rerender({
      open: true,
      title: 'Delete account?',
      confirmLabel: 'Delete',
      onConfirm: () => {},
    });

    const [reopenedCancelBtn] = footerButtons(container);
    await waitFor(() => expect(document.activeElement === reopenedCancelBtn).toBe(true));
  });

  test('omitting optional onCancel does not throw when cancel is clicked', async () => {
    let openValue = true;
    const { container } = render(ConfirmDialog, {
      props: {
        get open() {
          return openValue;
        },
        set open(value: boolean) {
          openValue = value;
        },
        title: 'Delete account?',
        confirmLabel: 'Delete',
        onConfirm: () => {},
        // onCancel intentionally omitted
      },
    });
    const [cancelBtn] = footerButtons(container);
    // Directly await the click — if it threw synchronously the test would fail.
    // Then assert the state side-effect: dialog closed without error.
    await fireEvent.click(cancelBtn);
    expect(openValue).toBe(false);
  });

  test('thrown onConfirm does not block close — open is false after throw', async () => {
    // Behavioral assertion: open flips to false BEFORE the callback fires, so a thrown
    // callback cannot leave the dialog stuck open. fireEvent swallows handler errors
    // internally, so we assert the state side-effect rather than the throw itself.
    let openValue = true;
    const { container } = render(ConfirmDialog, {
      props: {
        get open() {
          return openValue;
        },
        set open(value: boolean) {
          openValue = value;
        },
        title: 'Delete account?',
        confirmLabel: 'Delete',
        onConfirm: () => {
          throw new Error('confirm error');
        },
      },
    });
    const [, confirmBtn] = footerButtons(container);
    await fireEvent.click(confirmBtn);
    // open flipped to false before the callback ran, so the throw doesn't leave dialog stuck
    expect(openValue).toBe(false);
  });

  test('thrown onCancel does not block close — open is false after throw', async () => {
    // Same behavioral contract as the onConfirm throw test above.
    let openValue = true;
    const { container } = render(ConfirmDialog, {
      props: {
        get open() {
          return openValue;
        },
        set open(value: boolean) {
          openValue = value;
        },
        title: 'Delete account?',
        confirmLabel: 'Delete',
        onConfirm: () => {},
        onCancel: () => {
          throw new Error('cancel error');
        },
      },
    });
    const [cancelBtn] = footerButtons(container);
    await fireEvent.click(cancelBtn);
    expect(openValue).toBe(false);
  });

  // Dialog-model boundary tests
  // These document the public contract distinguishing ConfirmDialog from AlertDialog.
  // They will fail if ConfirmDialog loses the cancel-first focus default or if the
  // component is made to behave like a sticky alertdialog.

  test('boundary: ConfirmDialog defaults focus to the cancel button on open (default cancelLabel)', async () => {
    // cancelLabel defaults to "Cancel" — verify focus goes to cancel without providing it.
    const { container } = render(ConfirmDialog, {
      props: {
        open: true,
        title: 'Delete account?',
        confirmLabel: 'Delete',
        onConfirm: () => {},
      },
    });
    const [cancelBtn] = footerButtons(container);
    await waitFor(() => expect(document.activeElement === cancelBtn).toBe(true));
  });

  test('boundary: ConfirmDialog IS dismissable by Escape (native cancel event fires onCancel)', async () => {
    let cancelCount = 0;
    let openValue = true;
    const { container } = render(ConfirmDialog, {
      props: {
        get open() {
          return openValue;
        },
        set open(value: boolean) {
          openValue = value;
        },
        title: 'Delete account?',
        confirmLabel: 'Delete',
        onConfirm: () => {},
        onCancel: () => {
          cancelCount++;
        },
      },
    });
    const dialog = requiredInstance(container.querySelector('dialog'), HTMLDialogElement);
    const cancelEvent = new Event('cancel', { cancelable: true });
    await fireEvent(dialog, cancelEvent);
    await tick();
    // Unlike AlertDialog, ConfirmDialog allows Escape — open becomes false.
    expect(openValue).toBe(false);
    expect(cancelCount).toBe(1);
  });

  test('boundary: ConfirmDialog IS dismissable by backdrop click (fires onCancel)', async () => {
    let cancelCount = 0;
    let openValue = true;
    const { container } = render(ConfirmDialog, {
      props: {
        get open() {
          return openValue;
        },
        set open(value: boolean) {
          openValue = value;
        },
        title: 'Delete account?',
        confirmLabel: 'Delete',
        onConfirm: () => {},
        onCancel: () => {
          cancelCount++;
        },
      },
    });
    const dialog = requiredInstance(container.querySelector('dialog'), HTMLDialogElement);
    await fireEvent.pointerDown(dialog);
    await fireEvent.click(dialog);
    await tick();
    // Unlike AlertDialog, ConfirmDialog allows backdrop dismiss.
    expect(openValue).toBe(false);
    expect(cancelCount).toBe(1);
  });
});

describe('ConfirmDialog focus trap', () => {
  // ConfirmDialog inherits Modal's focus trap. These tests verify that the inherited
  // Tab-wrap behavior works for ConfirmDialog's footer buttons.

  test('Tab on the close button (last tabbable) wraps to the cancel button — focus moves + default prevented', async () => {
    // Modal's focus trap is active on the panel when open. The tabbable order is
    // cancel → confirm → close (the close button renders last in DOM order). Tab
    // on the close button must wrap to the first tabbable (cancel), and asserting
    // the destination — not just `defaultPrevented` — proves focus actually moved.
    const { container } = render(ConfirmDialog, {
      props: {
        open: true,
        title: 'Delete account?',
        confirmLabel: 'Delete',
        onConfirm: () => {},
      },
    });

    const panel = requiredInstance(container.querySelector('.cinder-modal__panel'), HTMLElement);
    expect(panel).not.toBeNull();

    const closeButton = requiredInstance(
      container.querySelector('.cinder-modal__close'),
      HTMLButtonElement,
    );
    const [cancelButton] = footerButtons(container);
    expect(closeButton).not.toBeNull();
    expect(cancelButton).not.toBeNull();

    closeButton.focus();
    expect(document.activeElement).toBe(closeButton);

    const result = await fireEvent.keyDown(panel, { key: 'Tab' });

    expect(result).toBe(false);
    // Focus wrapped to the first tabbable (cancel), never reaching <body>.
    expect(document.activeElement).toBe(cancelButton);
  });

  test('Shift+Tab on the cancel button (first tabbable) wraps to the close button — focus moves + default prevented', async () => {
    // The cancel button carries autofocus and is the first tabbable element.
    // Shift+Tab on it must wrap to the last tabbable (the close button).
    const { container } = render(ConfirmDialog, {
      props: {
        open: true,
        title: 'Delete account?',
        cancelLabel: 'Cancel',
        confirmLabel: 'Delete',
        onConfirm: () => {},
      },
    });

    const panel = requiredInstance(container.querySelector('.cinder-modal__panel'), HTMLElement);
    expect(panel).not.toBeNull();

    const [cancelButton] = footerButtons(container);
    const closeButton = requiredInstance(
      container.querySelector('.cinder-modal__close'),
      HTMLButtonElement,
    );
    expect(cancelButton).not.toBeNull();
    expect(closeButton).not.toBeNull();

    cancelButton.focus();
    expect(document.activeElement).toBe(cancelButton);

    const result = await fireEvent.keyDown(panel, { key: 'Tab', shiftKey: true });

    expect(result).toBe(false);
    // Focus wrapped to the last tabbable (the close button).
    expect(document.activeElement).toBe(closeButton);
  });
});

describe('ConfirmDialog first focus on a touch screen', () => {
  // The forced ring made Cancel read as already chosen on a phone, where no Enter key waits.
  test('the ring forced onto Cancel is drawn only where the pointer is not a finger', async () => {
    const css = await Bun.file(new URL('./confirm-dialog.css', import.meta.url)).text();
    expect(css).toMatch(
      /@media not \(pointer: coarse\) \{\s*\.cinder-confirm-dialog__cancel:focus[^{]*\{\s*border-color/,
    );
  });
});

describe('ConfirmDialog footer rhythm', () => {
  test('the typed confirmation sits a body step (20px) above the actions it gates', async () => {
    const css = await Bun.file(new URL('./confirm-dialog.css', import.meta.url)).text();
    expect(css).toMatch(
      /__footer > \.cinder-input-field \{\s*margin-block-end: var\(--cinder-space-5\);/,
    );
  });
});
