/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';

import {
  DEFAULT_TEST_VIEWPORT,
  setTestViewportWidth,
} from '@lostgradient/component-tooling/test/viewport.ts';
import { resetScrollLock } from '@lostgradient/foundation/_internal/overlay.ts';
import {
  emptySnippet,
  installModalDialogStubs,
} from '@lostgradient/modal/components/modal/modal-test-helpers.ts';
import { setupHappyDom } from '@lostgradient/testing';
import { waitUntil } from '@lostgradient/testing/wait-until';

setupHappyDom();
installModalDialogStubs();

const { cleanup, render } = await import('@testing-library/svelte');
const { default: Modal } = await import('@lostgradient/modal/components/modal/modal.svelte');
const { default: ConfirmDialog } =
  await import('@lostgradient/confirm-dialog/components/confirm-dialog/confirm-dialog.svelte');
const { DIALOG_SHEET_BREAKPOINT } =
  await import('@lostgradient/foundation/_internal/viewport-below.svelte.ts');
const { KEYBOARD_INSET_PROPERTY } =
  await import('@lostgradient/foundation/_internal/keyboard-inset.ts');

const modalCss = await Bun.file(
  new URL('../../../../modal/src/components/modal/modal.css', import.meta.url),
).text();
const confirmCss = await Bun.file(
  new URL(
    '../../../../confirm-dialog/src/components/confirm-dialog/confirm-dialog.css',
    import.meta.url,
  ),
).text();

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  resetScrollLock();
  setTestViewportWidth(DEFAULT_TEST_VIEWPORT.width);
  document.documentElement.style.removeProperty(KEYBOARD_INSET_PROPERTY);
});

describe('Modal sheetBelow (row 05d)', () => {
  // COR-2448 AC5: one phone presentation for every dialog. A plain Modal (the "Connect Anthropic"
  // form) takes the same docked sheet as a ConfirmDialog (Restart, Disable), because the rule that
  // picks it is shared: Modal's `sheetBelow` defaults to DIALOG_SHEET_BREAKPOINT, which
  // ConfirmDialog passes straight through.
  test('docks on a phone by default, as ConfirmDialog does: one shared presentation rule', async () => {
    setTestViewportWidth(375);
    const modal = render(Modal, { open: true, title: 'Connect Anthropic', children: emptySnippet });
    await waitUntil(() => modal.container.querySelector('.cinder-modal__panel') !== null);
    expect(modal.container.querySelector('dialog')?.getAttribute('data-cinder-sheet')).toBe(
      'docked',
    );
    expect(modal.container.querySelector('.cinder-modal__grabber')).not.toBeNull();
    modal.unmount();

    const confirm = render(ConfirmDialog, {
      open: true,
      title: 'Restart?',
      confirmLabel: 'Restart',
      onConfirm: () => {},
    });
    await waitUntil(() => confirm.container.querySelector('.cinder-modal__footer') !== null);
    expect(confirm.container.querySelector('dialog')?.getAttribute('data-cinder-sheet')).toBe(
      'docked',
    );
    expect(DIALOG_SHEET_BREAKPOINT).toBe('760px');
  });

  // COR-2443 AC1: the sheet starts below 760px of viewport, not at the 640px phone breakpoint. A
  // dialog opens in the top layer, so the viewport is the only container it has to measure.
  test('docks by default at 759px, for a Modal and a ConfirmDialog, and is a centred card at 760px', async () => {
    setTestViewportWidth(759);
    const narrow = render(Modal, { open: true, title: 'Title', children: emptySnippet });
    await waitUntil(() => narrow.container.querySelector('.cinder-modal__panel') !== null);
    expect(narrow.container.querySelector('dialog')?.getAttribute('data-cinder-sheet')).toBe(
      'docked',
    );
    narrow.unmount();

    const confirm = render(ConfirmDialog, {
      open: true,
      title: 'Restart?',
      confirmLabel: 'Restart',
      onConfirm: () => {},
    });
    await waitUntil(() => confirm.container.querySelector('.cinder-modal__footer') !== null);
    expect(confirm.container.querySelector('dialog')?.getAttribute('data-cinder-sheet')).toBe(
      'docked',
    );
    confirm.unmount();

    setTestViewportWidth(760);
    const wide = render(Modal, { open: true, title: 'Title', children: emptySnippet });
    await waitUntil(() => wide.container.querySelector('.cinder-modal__panel') !== null);
    expect(wide.container.querySelector('dialog')?.hasAttribute('data-cinder-sheet')).toBe(false);
  });

  test('is a centred card on a desktop by default', async () => {
    const { container } = render(Modal, { open: true, title: 'Title', children: emptySnippet });
    await waitUntil(() => container.querySelector('.cinder-modal__panel') !== null);
    expect(container.querySelector('dialog')?.hasAttribute('data-cinder-sheet')).toBe(false);
  });

  test('sheetBelow={false} keeps a centred card on a phone', async () => {
    setTestViewportWidth(375);
    const { container } = render(Modal, {
      open: true,
      title: 'Title',
      sheetBelow: false,
      children: emptySnippet,
    });
    await waitUntil(() => container.querySelector('.cinder-modal__panel') !== null);
    expect(container.querySelector('dialog')?.hasAttribute('data-cinder-sheet')).toBe(false);
    expect(container.querySelector('.cinder-modal__grabber')).toBeNull();
  });

  test('draws no grabber on a sheet that a backdrop press cannot dismiss, and keeps the card inset', async () => {
    setTestViewportWidth(375);
    const { container } = render(Modal, {
      open: true,
      title: 'Title',
      dismissOnBackdropClick: false,
      children: emptySnippet,
    });
    await waitUntil(() => container.querySelector('.cinder-modal__panel') !== null);
    const dialog = container.querySelector('dialog');
    expect(dialog?.getAttribute('data-cinder-sheet')).toBe('docked');
    expect(dialog?.getAttribute('data-cinder-grabber')).toBe('none');
    expect(container.querySelector('.cinder-modal__grabber')).toBeNull();
    expect(modalCss).toMatch(
      /\[data-cinder-sheet='docked'\]\[data-cinder-grabber='none'\]\s*\{[^}]*--_cinder-modal-grabber-height:\s*0px/,
    );
  });

  test('docks with a grabber below the breakpoint', async () => {
    setTestViewportWidth(375);
    const { container } = render(Modal, {
      open: true,
      title: 'Title',
      sheetBelow: '640px',
      children: emptySnippet,
    });
    await waitUntil(() => container.querySelector('.cinder-modal__panel') !== null);
    expect(container.querySelector('dialog')?.getAttribute('data-cinder-sheet')).toBe('docked');
    expect(container.querySelector('.cinder-modal__grabber')?.getAttribute('aria-hidden')).toBe(
      'true',
    );
  });

  test('stays a card at and above the breakpoint', async () => {
    const { container } = render(Modal, {
      open: true,
      title: 'Title',
      sheetBelow: '640px',
      children: emptySnippet,
    });
    await waitUntil(() => container.querySelector('.cinder-modal__panel') !== null);
    expect(container.querySelector('dialog')?.hasAttribute('data-cinder-sheet')).toBe(false);
  });

  test('a chromeless modal never docks', async () => {
    setTestViewportWidth(375);
    const { container } = render(Modal, {
      open: true,
      chrome: 'none',
      'aria-label': 'Photo',
      sheetBelow: '640px',
      children: emptySnippet,
    });
    await waitUntil(() => container.querySelector('.cinder-modal__panel') !== null);
    expect(container.querySelector('dialog')?.hasAttribute('data-cinder-sheet')).toBe(false);
  });

  test('rejects a sheetBelow that is not a CSS length', () => {
    expect(() =>
      render(Modal, { open: true, title: 'Title', sheetBelow: 'wide', children: emptySnippet }),
    ).toThrow(/sheetBelow/);
  });

  test('publishes the keyboard inset only while open as a sheet', async () => {
    setTestViewportWidth(375);
    const { unmount } = render(Modal, {
      open: true,
      title: 'Title',
      sheetBelow: '640px',
      children: emptySnippet,
    });
    await waitUntil(
      () => document.documentElement.style.getPropertyValue(KEYBOARD_INSET_PROPERTY) !== '',
    );
    unmount();
    expect(document.documentElement.style.getPropertyValue(KEYBOARD_INSET_PROPERTY)).toBe('');
  });
});

describe('ConfirmDialog as a sheet (row 05d)', () => {
  test('is a sheet on a phone by default, Cancel first in the DOM and focus order', async () => {
    setTestViewportWidth(375);
    const { container } = render(ConfirmDialog, {
      open: true,
      title: 'Delete Order checker?',
      confirmLabel: 'Delete agent',
      destructive: true,
      typeToConfirm: 'order-checker',
      onConfirm: () => {},
    });
    await waitUntil(() => container.querySelector('.cinder-modal__footer') !== null);
    expect(container.querySelector('dialog')?.getAttribute('data-cinder-sheet')).toBe('docked');
    const buttons = [...(container.querySelectorAll('.cinder-modal__footer button') ?? [])];
    expect(buttons.map((button) => button.textContent?.trim())).toEqual(['Cancel', 'Delete agent']);
  });

  test('sheetBelow={false} keeps the centred dialog on a phone', async () => {
    setTestViewportWidth(375);
    const { container } = render(ConfirmDialog, {
      open: true,
      title: 'Discard?',
      confirmLabel: 'Discard',
      sheetBelow: false,
      onConfirm: () => {},
    });
    await waitUntil(() => container.querySelector('.cinder-modal__footer') !== null);
    expect(container.querySelector('dialog')?.hasAttribute('data-cinder-sheet')).toBe(false);
  });

  test('is the centred dialog on a desktop', async () => {
    const { container } = render(ConfirmDialog, {
      open: true,
      title: 'Discard?',
      confirmLabel: 'Discard',
      onConfirm: () => {},
    });
    await waitUntil(() => container.querySelector('.cinder-modal__footer') !== null);
    expect(container.querySelector('dialog')?.hasAttribute('data-cinder-sheet')).toBe(false);
  });
});

describe('modal.css and confirm-dialog.css sheet form', () => {
  test('docks above the keyboard with a keyboard-shrunk cap', () => {
    expect(modalCss).toMatch(
      /\.cinder-modal\[data-cinder-sheet='docked'\]\s*\{[^}]*inset-block-end:\s*var\(--_cinder-keyboard-inset, 0px\);/s,
    );
    expect(modalCss).toMatch(/max-height:\s*calc\(90dvh - var\(--_cinder-keyboard-inset, 0px\)\);/);
  });

  test('shapes the sheet: 20px top radius, square bottom, upward shadow, 32px under the last row', () => {
    const start = modalCss.indexOf(
      ".cinder-modal[data-cinder-sheet='docked'] .cinder-modal__panel {",
    );
    const rule = modalCss.slice(start, modalCss.indexOf('}', start));
    expect(rule).toContain('border-radius: 1.25rem 1.25rem 0 0;');
    // The surface carried on under Safari's toolbar, over the upward shadow.
    expect(rule).toMatch(/box-shadow:\s*0 6rem 0 0 var\(--cinder-surface-raised\),\s*0 -/);
    expect(rule).toContain(
      'padding-block-end: max(var(--cinder-space-8), env(safe-area-inset-bottom));',
    );
  });

  test('lays the footer in one row, the confirmation filling beside compact secondary actions, buttons at their painted height', () => {
    const flat = modalCss.replace(/\s+/g, ' ');
    const shared =
      ".cinder-modal[data-cinder-sheet='docked'] :is(.cinder-modal__footer, .cinder-confirm-dialog__actions)";
    expect(flat).toContain(`${shared} { flex-wrap: wrap-reverse;`);
    expect(flat).toContain(`${shared} > * { flex: 1 1 auto; }`);
    // Every action but the confirmation keeps its own width: a middle action does not grow.
    // A loading button's hidden status region follows it, and is not an action: the confirmation
    // before it still fills, so it keeps its width when it starts to load (design round 2, item 4).
    expect(flat).toContain(
      `${shared} > :not(:last-child, :has(+ [data-cinder-button-status]:last-child)) { flex: 0 0 auto; }`,
    );
    // The body's fields are full 44px targets; the footer's buttons are drawn compact and reach
    // 44px through their hit area, so no sheet rule sets a height on them. One field is left out:
    // the search in a Combobox's list, as tall there as in a list drawn outside the sheet.
    expect(modalCss).toMatch(
      /\[data-cinder-sheet='docked'\]\s+:is\(\.cinder-modal__body, \.cinder-confirm-dialog__footer\)\s+\.cinder-input\.cinder-input:not\(\.cinder-combobox__search \*\)\s*\{\s*min-height:\s*var\(--cinder-touch-target-min\);/,
    );
    expect(modalCss).not.toMatch(/__footer\s+\.cinder-button:is\(\s*\.button-size-/);
    expect(modalCss).not.toMatch(/__footer > \*\s*\{\s*inline-size:\s*100%;/);
    expect(modalCss).toMatch(/env\(safe-area-inset-bottom\)/);
  });

  test('keeps secondary actions compact and allows long confirmations to wrap', () => {
    expect(modalCss).toMatch(
      /\.cinder-confirm-dialog__actions\s*> button:not\(\.cinder-confirm-dialog__cancel\)\s*\{\s*min-inline-size:\s*0;\s*white-space:\s*normal;/,
    );
    expect(modalCss).not.toContain('data-cinder-stacked');
  });

  // COR-2448 review A: Restart, Disable and "Connect Anthropic" are one sheet with one footer.
  test('ConfirmDialog carries no footer layout of its own; it inherits the one shared rule', () => {
    expect(confirmCss).not.toContain('wrap-reverse');
    expect(confirmCss).not.toMatch(
      /data-cinder-sheet='docked'\]\s+\.cinder-confirm-dialog__actions/,
    );
    expect(modalCss.match(/wrap-reverse/g)).toHaveLength(1);
  });

  // Owner decision, 2026-11-21 (COR-2547): the one exception to "a lone action fills the row" lives
  // beside that rule, so ConfirmDialog still carries no footer layout of its own.
  test('a lone Close beside a failure action is compact: the exception is in modal.css, marked by the row', () => {
    expect(modalCss).toMatch(
      /\.cinder-confirm-dialog__actions\[data-cinder-fault-only\]\s+> \* \{\s*flex: 0 0 auto;/,
    );
    expect(modalCss).toMatch(
      /\.cinder-confirm-dialog__actions\[data-cinder-fault-only\] \{\s*justify-content: flex-end;/,
    );
    expect(confirmCss).not.toContain('data-cinder-fault-only]');
  });

  test('cross-fades instead of sliding under reduced motion', () => {
    expect(modalCss).toContain(":root[data-reduced-motion='on']");
    expect(modalCss).toMatch(/\[data-cinder-closing\] \{\s*translate: none;/);
  });

  test('the confirm sheet drops the corner close button', () => {
    expect(confirmCss).toMatch(
      /\[data-cinder-sheet='docked'\]\.cinder-confirm-dialog \.cinder-modal__close\s*\{\s*display:\s*none;/,
    );
  });
});
