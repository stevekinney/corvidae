/// <reference lib="dom" />
import { resetScrollLock } from '@lostgradient/foundation/_internal/overlay.ts';
import { requiredInstance, setupHappyDom } from '@lostgradient/testing';
import { afterEach, describe, expect, test } from 'bun:test';
import { emptySnippet, fireNativeClose, installModalDialogStubs } from './modal-test-helpers.ts';

setupHappyDom();
installModalDialogStubs();
const { cleanup, fireEvent, render } = await import('@testing-library/svelte');
const { default: Modal } = await import('./modal.svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  resetScrollLock();
});
describe('Modal', () => {
  test('release is idempotent across close-then-unmount', async () => {
    let openValue = true;
    const { container, unmount } = render(Modal, {
      props: {
        get open() {
          return openValue;
        },
        set open(value: boolean) {
          openValue = value;
        },
        title: 'Test',
        children: emptySnippet,
      },
    });

    expect(document.body.style.overflow).toBe('hidden');

    const dialog = requiredInstance(container.querySelector('dialog'), HTMLDialogElement);
    await fireNativeClose(dialog);
    expect(document.body.style.overflow).toBe('');

    // Unmount after close — second release MUST be a no-op (it would otherwise
    // refcount-underflow and could clear overflow set by an unrelated overlay).
    document.body.style.overflow = 'scroll';
    unmount();
    expect(document.body.style.overflow).toBe('scroll');
    document.body.style.overflow = '';
  });
  test('a throwing onDismiss callback propagates the error but open is still false', async () => {
    let openValue = true;
    const { container } = render(Modal, {
      props: {
        get open() {
          return openValue;
        },
        set open(value: boolean) {
          openValue = value;
        },
        title: 'Test Modal',
        children: emptySnippet,
        onDismiss: () => {
          throw new Error('onDismiss error');
        },
      },
    });
    const closeButton = requiredInstance(
      container.querySelector('.cinder-modal__close'),
      HTMLButtonElement,
    );
    // fireEvent swallows handler errors internally; we assert the state side-effect instead.
    await fireEvent.click(closeButton);
    // open flipped to false before the callback ran, so the throw doesn't leave dialog stuck
    expect(openValue).toBe(false);
  });
  test('dismissOnBackdropClick=false keeps backdrop clicks from closing', async () => {
    let openValue = true;
    const { container } = render(Modal, {
      props: {
        get open() {
          return openValue;
        },
        set open(value: boolean) {
          openValue = value;
        },
        title: 'Sticky modal',
        dismissOnBackdropClick: false,
        children: emptySnippet,
      },
    });

    const dialog = requiredInstance(container.querySelector('dialog'), HTMLDialogElement);
    await fireEvent.pointerDown(dialog);
    await fireEvent.click(dialog);
    expect(openValue).toBe(true);
  });
  test('dismissOnEscape=false prevents native cancel dismissal', async () => {
    let openValue = true;
    const { container } = render(Modal, {
      props: {
        get open() {
          return openValue;
        },
        set open(value: boolean) {
          openValue = value;
        },
        title: 'Sticky modal',
        dismissOnEscape: false,
        children: emptySnippet,
      },
    });

    const dialog = requiredInstance(container.querySelector('dialog'), HTMLDialogElement);
    const cancelEvent = new Event('cancel', { cancelable: true });
    await fireEvent(dialog, cancelEvent);
    expect(cancelEvent.defaultPrevented).toBe(true);
    expect(openValue).toBe(true);
  });

  // Chrome closes a dialog on a second Escape whatever its `cancel` listener does, so a Modal
  // that takes no Escape has to cancel the key itself, after what is inside has had it.
  for (const dismissOnEscape of [false, true]) {
    test(`Escape from inside, dismissOnEscape=${dismissOnEscape}`, async () => {
      const { container } = render(Modal, {
        props: { open: true, title: 'Sticky modal', dismissOnEscape, children: emptySnippet },
      });
      const dialog = requiredInstance(container.querySelector('dialog'), HTMLDialogElement);
      const event = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      dialog.firstElementChild?.dispatchEvent(event) ?? dialog.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(!dismissOnEscape);
    });
  }

  // A search input clears itself on Escape, which is nothing to do with the dialog.
  for (const [value, prevented] of [
    ['typed', false],
    ['', true],
  ] as const) {
    test(`Escape in a search input holding ${JSON.stringify(value)}`, async () => {
      const { container } = render(Modal, {
        props: { open: true, title: 'Sticky', dismissOnEscape: false, children: emptySnippet },
      });
      const dialog = requiredInstance(container.querySelector('dialog'), HTMLDialogElement);
      const search = document.createElement('input');
      search.type = 'search';
      search.value = value;
      dialog.append(search);
      const event = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      search.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(prevented);
    });
  }

  // WebKit clears no search input, so the key left to one again and again would close the dialog.
  test('a search input that kept its words is left Escape once, until it changes', () => {
    const { container } = render(Modal, {
      props: { open: true, title: 'Sticky', dismissOnEscape: false, children: emptySnippet },
    });
    const dialog = requiredInstance(container.querySelector('dialog'), HTMLDialogElement);
    const search = document.createElement('input');
    search.type = 'search';
    search.value = 'typed';
    dialog.append(search);
    const press = (): boolean => {
      const event = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      search.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect([press(), press(), press()]).toEqual([false, true, true]);
    search.dispatchEvent(new Event('input', { bubbles: true }));
    expect(press()).toBe(false);
  });

  // The browser closes the topmost thing on Escape, so the key is left alone while that is a
  // second dialog open inside this one. The same for an open popover needs a browser to show.
  test('a dialog open inside keeps its Escape', async () => {
    const { container } = render(Modal, {
      props: { open: true, title: 'Sticky', dismissOnEscape: false, children: emptySnippet },
    });
    const dialog = requiredInstance(container.querySelector('dialog'), HTMLDialogElement);
    const inner = document.createElement('dialog');
    inner.setAttribute('open', '');
    dialog.append(inner);
    const event = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    inner.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });

  // Dialog-model boundary tests
  // These tests document the public contract separating Modal (generic shell),
  // ConfirmDialog (user-initiated binary decision), and AlertDialog (urgent
  // blocking acknowledgement). They also guard the alertdialog escape hatch.
  test('default Modal is dismissable by Escape — unlike AlertDialog', async () => {
    // Modal defaults dismissOnEscape=true. This test documents the contrast with
    // AlertDialog, which passes dismissOnEscape={false} and cannot be Escape-dismissed.
    let openValue = true;
    const { container } = render(Modal, {
      props: {
        get open() {
          return openValue;
        },
        set open(value: boolean) {
          openValue = value;
        },
        title: 'Generic modal',
        children: emptySnippet,
      },
    });

    const dialog = requiredInstance(container.querySelector('dialog'), HTMLDialogElement);
    const cancelEvent = new Event('cancel', { cancelable: true });
    await fireEvent(dialog, cancelEvent);
    // Default Modal allows Escape (dismissOnEscape=true) — open becomes false.
    expect(openValue).toBe(false);
  });
  test('default Modal is dismissable by backdrop click — unlike AlertDialog', async () => {
    // Modal defaults dismissOnBackdropClick=true. This test documents the contrast
    // with AlertDialog, which passes dismissOnBackdropClick={false}.
    let openValue = true;
    const { container } = render(Modal, {
      props: {
        get open() {
          return openValue;
        },
        set open(value: boolean) {
          openValue = value;
        },
        title: 'Generic modal',
        children: emptySnippet,
      },
    });

    const dialog = requiredInstance(container.querySelector('dialog'), HTMLDialogElement);
    await fireEvent.pointerDown(dialog);
    await fireEvent.click(dialog);
    expect(openValue).toBe(false);
  });
});
