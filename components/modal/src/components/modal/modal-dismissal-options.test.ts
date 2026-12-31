/// <reference lib="dom" />
import { resetScrollLock } from '@lostgradient/foundation/_internal/overlay.ts';
import { requiredInstance, setupHappyDom } from '@lostgradient/testing';
import { afterEach, describe, expect, jest, test } from 'bun:test';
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
  /** A Modal that takes no Escape, holding search inputs, and whether a press in one is canceled. */
  function searchesInModal(): { searches: HTMLInputElement[]; press: (at: number) => boolean } {
    const { container } = render(Modal, {
      props: { open: true, title: 'Sticky', dismissOnEscape: false, children: emptySnippet },
    });
    const dialog = requiredInstance(container.querySelector('dialog'), HTMLDialogElement);
    const searches = [0, 1].map(() => {
      const search = document.createElement('input');
      search.type = 'search';
      search.value = 'typed';
      dialog.append(search);
      return search;
    });
    const press = (at: number): boolean => {
      const event = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      searches[at]!.dispatchEvent(event);
      // The browser's own answer to the key is in by the next task.
      jest.runAllTimers();
      return event.defaultPrevented;
    };
    return { searches, press };
  }

  test('once a search input keeps its words, no search input is left Escape again', () => {
    jest.useFakeTimers();
    try {
      const { searches, press } = searchesInModal();
      expect([press(0), press(0), press(0)]).toEqual([false, true, true]);
      searches[0]!.value = 'other words';
      searches[0]!.dispatchEvent(new Event('input', { bubbles: true }));
      expect([press(0), press(1)]).toEqual([true, true]);
    } finally {
      jest.useRealTimers();
    }
  });

  test('a search input that the browser empties is left Escape each time', () => {
    jest.useFakeTimers();
    try {
      const { searches } = searchesInModal();
      // Emptied right after the key, as Chromium and Firefox do.
      const pressAndClear = (at: number): boolean => {
        const event = new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        });
        searches[at]!.dispatchEvent(event);
        searches[at]!.value = '';
        jest.runAllTimers();
        return event.defaultPrevented;
      };
      expect(pressAndClear(0)).toBe(false);
      searches[0]!.value = 'again';
      expect([pressAndClear(0), pressAndClear(1)]).toEqual([false, false]);
    } finally {
      jest.useRealTimers();
    }
  });

  test('a read-only search input, which clears nothing, has Escape canceled', () => {
    const { searches, press } = searchesInModal();
    jest.useFakeTimers();
    try {
      searches[0]!.readOnly = true;
      expect(press(0)).toBe(true);
    } finally {
      jest.useRealTimers();
    }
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
