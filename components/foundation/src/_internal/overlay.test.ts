/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const {
  Z_LAYERS,
  pushEscapeHandler,
  resetEscapeStack,
  lockBodyScroll,
  resetScrollLock,
  captureFocus,
} = await import('./overlay.ts');

afterEach(() => {
  resetEscapeStack();
  resetScrollLock();
});

describe('Z_LAYERS', () => {
  test('layers are ordered tooltip < dropdown/popover < backdrop < modal < toast', () => {
    expect(Z_LAYERS.tooltip).toBeLessThan(Z_LAYERS.dropdown);
    expect(Z_LAYERS.dropdown).toBe(Z_LAYERS.popover);
    expect(Z_LAYERS.popover).toBeLessThan(Z_LAYERS.backdrop);
    expect(Z_LAYERS.backdrop).toBeLessThan(Z_LAYERS.modal);
    expect(Z_LAYERS.modal).toBeLessThan(Z_LAYERS.toast);
    expect(Z_LAYERS.toast).toBeLessThan(Z_LAYERS.dragPreview);
  });
});

describe('escape stack', () => {
  test('top-most handler runs on Escape; others are skipped', () => {
    const calls: string[] = [];
    const releaseA = pushEscapeHandler(() => calls.push('A'));
    const releaseB = pushEscapeHandler(() => calls.push('B'));

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(calls).toEqual(['B']);

    releaseB();

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(calls).toEqual(['B', 'A']);

    releaseA();

    // After all handlers released, ESC is a no-op (and the global listener was removed).
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(calls).toEqual(['B', 'A']);
  });

  test('claims the key for a handler unless the browser or the handler keeps it', () => {
    const press = (): boolean => {
      const event = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };

    const releaseCloses = pushEscapeHandler(() => {});
    expect(press()).toBe(true);

    const releaseDialog = pushEscapeHandler(() => {}, { leavesKeyToBrowser: true });
    expect(press()).toBe(false);
    releaseDialog();

    const releaseIdle = pushEscapeHandler(() => false);
    expect(press()).toBe(false);
    releaseIdle();
    releaseCloses();
  });

  // The Escape that ends or cancels an input method's composition is that method's own.
  test.each([
    ['isComposing', { isComposing: true }],
    ['key code 229', { keyCode: 229 }],
  ])('leaves a composing Escape unclaimed (%s)', (_name, composing) => {
    const release = pushEscapeHandler(() => {});
    const event = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    for (const [property, value] of Object.entries(composing)) {
      Object.defineProperty(event, property, { value });
    }
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    release();
  });

  test('releasing one entry leaves another with the same handler', () => {
    const handler = () => {};
    const releaseFirst = pushEscapeHandler(handler, { leavesKeyToBrowser: true });
    const releaseSecond = pushEscapeHandler(handler);
    releaseFirst();
    const event = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    releaseSecond();
  });

  test('release is idempotent', () => {
    const release = pushEscapeHandler(() => {});
    release();
    release();
    // No throw, no side effect — pass.
    expect(true).toBe(true);
  });

  test('non-Escape keys do not invoke handlers', () => {
    const calls: string[] = [];
    pushEscapeHandler(() => calls.push('hit'));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(calls).toEqual([]);
  });

  test('Escape is ignored after the stack is reset under an installed listener', () => {
    const calls: string[] = [];
    pushEscapeHandler(() => calls.push('hit'));

    resetEscapeStack();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));

    expect(calls).toEqual([]);
  });
});

describe('body scroll lock', () => {
  test('first acquire locks; final release restores', () => {
    document.body.style.overflow = 'auto';
    const release = lockBodyScroll();
    expect(document.body.style.overflow).toBe('hidden');
    release();
    expect(document.body.style.overflow).toBe('auto');
  });

  test('counted nesting: lock holds until last release', () => {
    document.body.style.overflow = '';
    const r1 = lockBodyScroll();
    const r2 = lockBodyScroll();
    expect(document.body.style.overflow).toBe('hidden');
    r1();
    expect(document.body.style.overflow).toBe('hidden');
    r2();
    expect(document.body.style.overflow).toBe('');
  });

  test('release is idempotent', () => {
    const release = lockBodyScroll();
    release();
    release();
    expect(document.body.style.overflow).toBe('');
  });

  // Safari on a phone scrolls a locked page to show the focused field above the keyboard.
  // Moving it as the field blurs takes a tapped button out from under the finger.
  test('puts the page back where the keyboard found it when the lock goes, not as the field blurs', () => {
    const field = document.createElement('input');
    document.body.append(field);
    window.scrollTo(0, 40);
    const release = lockBodyScroll();
    try {
      field.focus();
      window.scrollTo(0, 600);
      field.blur();
      expect(window.scrollY).toBe(600);
      release();
      expect(window.scrollY).toBe(40);
    } finally {
      release();
      field.remove();
      window.scrollTo(0, 0);
    }
  });

  test('leaves the page alone when nothing was typed in', () => {
    const release = lockBodyScroll();
    try {
      window.scrollTo(0, 300);
      release();
      expect(window.scrollY).toBe(300);
    } finally {
      release();
      window.scrollTo(0, 0);
    }
  });

  test('returns a no-op release when document is unavailable', () => {
    const originalDocument = globalThis.document;
    (globalThis as unknown as { document: unknown }).document = undefined;

    try {
      expect(lockBodyScroll()).not.toThrow();
    } finally {
      (globalThis as unknown as { document: unknown }).document = originalDocument;
    }
  });
});

describe('focus capture/restore', () => {
  test('captureFocus returns the active element when one is focused', () => {
    const button = document.createElement('button');
    document.body.appendChild(button);
    button.focus();

    const captured = captureFocus();
    expect(captured).toBe(button);

    button.remove();
  });

  test('captureFocus passes over a place focused only because an overlay closed', () => {
    const list = document.createElement('ul');
    list.setAttribute('tabindex', '-1');
    list.setAttribute('data-cinder-focus-return', '');
    document.body.appendChild(list);
    list.focus();

    expect(captureFocus()).toBeNull();

    list.remove();
  });

  test('captureFocus returns null when focus is on the body', () => {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    expect(captureFocus()).toBeNull();
  });
});
