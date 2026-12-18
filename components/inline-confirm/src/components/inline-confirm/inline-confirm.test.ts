/// <reference lib="dom" />
import { afterEach, describe, expect, jest, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { setupHappyDom, stubPrototypeMethod } from '@lostgradient/testing';

setupHappyDom();

const { cleanup, fireEvent, render, waitFor } = await import('@testing-library/svelte');
const { tick } = await import('svelte');
const { default: InlineConfirm } = await import('./inline-confirm.svelte');

afterEach(cleanup);

describe('InlineConfirm', () => {
  test('standalone sidecar imports Button styles', () => {
    const css = readFileSync(new URL('./inline-confirm.css', import.meta.url), 'utf8');
    expect(
      css.startsWith(
        '@layer cinder.tokens, cinder.foundation, cinder.components, cinder.utilities;',
      ),
    ).toBe(true);
    expect(css).toContain("@import '@lostgradient/button/components/button/button.css';");
  });

  test('the X leaves the actions row its existing alignment and gap (COR-2825)', () => {
    const css = readFileSync(new URL('./inline-confirm.css', import.meta.url), 'utf8');
    const actionsRule = /\.cinder-inline-confirm__actions\s*\{([^}]*)\}/.exec(css)?.[1];
    expect(actionsRule).toBeDefined();
    expect(actionsRule).not.toContain('align-items');
    expect(actionsRule).toContain('gap: var(--cinder-space-2);');
  });

  test('wraps intrinsically instead of depending on the viewport', () => {
    const css = readFileSync(new URL('./inline-confirm.css', import.meta.url), 'utf8');

    expect(css).toMatch(/\.cinder-inline-confirm\s*\{[^}]*flex-wrap: wrap/);
    expect(css).toMatch(
      /\.cinder-inline-confirm__actions \.cinder-button__label \{[^}]*white-space:\s*normal;[^}]*overflow-wrap:\s*anywhere;/s,
    );
    expect(css).not.toContain('container-type: inline-size');
    expect(css).not.toContain('@container');
    expect(css).not.toContain('@media (max-width: 32rem)');
  });

  test('renders an in-flow named group without modal semantics and confirms', async () => {
    let confirmations = 0;
    const { container, getByRole, queryByRole } = render(InlineConfirm, {
      prompt: 'Delete this comment?',
      confirmLabel: 'Delete comment',
      open: true,
      destructive: true,
      onConfirm: () => confirmations++,
    });

    const group = getByRole('group', { name: 'Delete this comment?' });
    expect(container.firstElementChild).toBe(group);
    expect(queryByRole('dialog')).toBeNull();
    await fireEvent.click(getByRole('button', { name: 'Delete comment' }));
    expect(confirmations).toBe(1);
    expect(queryByRole('group')).toBeNull();
  });

  test('two-press presentation owns the guard without rendering a competing Cancel action', async () => {
    let confirmations = 0;
    const view = render(InlineConfirm, {
      presentation: 'two-press',
      confirmLabel: 'Refund $42.00',
      armedLabel: 'Press again to refund $42.00',
      armedHint: 'Reverts in 3 seconds.',
      requestKey: 'refund-1',
      onConfirm: () => confirmations++,
    });

    await fireEvent.click(view.getByRole('button', { name: 'Refund $42.00' }));
    expect(confirmations).toBe(0);
    expect(view.getByRole('button', { name: 'Press again to refund $42.00' })).not.toBeNull();
    expect(view.queryByRole('button', { name: 'Cancel' })).toBeNull();
    await fireEvent.click(view.getByRole('button', { name: 'Press again to refund $42.00' }));
    expect(confirmations).toBe(1);
  });

  test('a two-press button reserves the other face, so arming changes its words and not its size', async () => {
    const view = render(InlineConfirm, {
      presentation: 'two-press',
      confirmLabel: 'Refund $42.00',
      armedLabel: 'Press again to refund $42.00',
    });
    const label = () => view.container.querySelector('.cinder-button__label')!;

    expect(label().textContent).toBe('Refund $42.00');
    expect(label().getAttribute('data-cinder-reserve')).toBe('Press again to refund $42.00');
    const button = view.getByRole('button', { name: 'Refund $42.00' });
    expect(button.getAttribute('aria-label')).toBe('Refund $42.00');
    await fireEvent.click(button);
    expect(label().textContent).toBe('Press again to refund $42.00');
    expect(label().getAttribute('data-cinder-reserve')).toBe('Refund $42.00');
    // The sizing pseudo-element must stay out of the accessible name, even in name engines
    // that count hidden generated content.
    expect(button.getAttribute('aria-label')).toBe('Press again to refund $42.00');
    expect(view.getByRole('button', { name: 'Press again to refund $42.00' })).toBe(button);
  });

  test('a short armed face keeps the button as wide as its resting face, and the name stays whole (A1, COR-2728)', async () => {
    const view = render(InlineConfirm, {
      presentation: 'two-press',
      confirmLabel: 'Refund $42.00',
      armedLabel: 'Press again to refund $42.00',
      armedFace: 'Press again',
    });
    const label = () => view.container.querySelector('.cinder-button__label')!;

    // At rest the button holds room only for words no wider than its own: it does not pay for the
    // sentence, so on a phone it keeps its place beside Deny.
    expect(label().textContent).toBe('Refund $42.00');
    expect(label().getAttribute('data-cinder-reserve')).toBe('Press again');
    await fireEvent.click(view.getByRole('button', { name: 'Refund $42.00' }));
    // Armed it draws the short face, is named by the whole sentence, and holds its resting width.
    expect(label().textContent).toBe('Press again');
    expect(label().getAttribute('data-cinder-reserve')).toBe('Refund $42.00');
    expect(view.getByRole('button', { name: 'Press again to refund $42.00' })).not.toBeNull();
  });

  test('a narrow face is the start of the armed face, in its own box, with its own reserve (A1, COR-2728)', async () => {
    const view = render(InlineConfirm, {
      presentation: 'two-press',
      confirmLabel: 'Refund $42.00',
      armedLabel: 'Press again to refund $42.00',
      armedFace: 'Press again to refund',
      armedFaceNarrow: 'Press again',
    });
    const label = () => view.container.querySelector('.cinder-button__label')!;

    expect(label().getAttribute('data-cinder-reserve')).toBe('Press again to refund');
    expect(label().getAttribute('data-cinder-reserve-narrow')).toBe('Press again');
    await fireEvent.click(view.getByRole('button', { name: 'Refund $42.00' }));
    // The text is the whole face; the part a narrow place drops is a box of its own.
    expect(label().textContent).toBe('Press again to refund');
    expect(label().querySelector('.cinder-inline-confirm__face-more')?.textContent).toBe(
      ' to refund',
    );
    // Armed it holds the resting width, so there is no narrow reserve to give.
    expect(label().hasAttribute('data-cinder-reserve-narrow')).toBe(false);
    expect(view.getByRole('button', { name: 'Press again to refund $42.00' })).not.toBeNull();
  });

  test('a short resting word is never a long pill: "Approve" keeps "Press again", "Refund $42.00" keeps the verb face (A1, COR-2728)', async () => {
    const approve = render(InlineConfirm, {
      presentation: 'two-press',
      confirmLabel: 'Approve',
      armedFace: 'Press again to approve',
      armedFaceNarrow: 'Press again',
    });
    const approveLabel = () => approve.container.querySelector('.cinder-button__label')!;
    // The room held at rest is the short face's, whatever the width: 11 characters after 7, not
    // the 22 of "Press again to approve".
    expect(approveLabel().getAttribute('data-cinder-reserve')).toBe('Press again');
    expect(approveLabel().hasAttribute('data-cinder-reserve-narrow')).toBe(false);
    expect(approveLabel().getAttribute('data-cinder-reserve')!.length).toBeLessThanOrEqual(
      'Approve'.length + 10,
    );
    await fireEvent.click(approve.getByRole('button', { name: 'Approve' }));
    expect(approveLabel().textContent).toBe('Press again');
    expect(approveLabel().querySelector('.cinder-inline-confirm__face-more')).toBeNull();
    // The name keeps the whole sentence.
    expect(approve.getByRole('button', { name: 'Press again to approve' })).not.toBeNull();
    cleanup();

    const refund = render(InlineConfirm, {
      presentation: 'two-press',
      confirmLabel: 'Refund $42.00',
      armedFace: 'Press again to refund',
      armedFaceNarrow: 'Press again',
    });
    const refundLabel = () => refund.container.querySelector('.cinder-button__label')!;
    expect(refundLabel().getAttribute('data-cinder-reserve')).toBe('Press again to refund');
    await fireEvent.click(refund.getByRole('button', { name: 'Refund $42.00' }));
    expect(refundLabel().textContent).toBe('Press again to refund');
  });

  test('a narrow face that is not the start of the face is ignored', async () => {
    const view = render(InlineConfirm, {
      presentation: 'two-press',
      confirmLabel: 'Refund',
      armedFace: 'Press again to refund',
      armedFaceNarrow: 'Tap again',
    });
    await fireEvent.click(view.getByRole('button', { name: 'Refund' }));
    const label = view.container.querySelector('.cinder-button__label')!;
    expect(label.textContent).toBe('Press again to refund');
    expect(label.querySelector('.cinder-inline-confirm__face-more')).toBeNull();
  });

  test('a two-press button that needs no second press reserves nothing', () => {
    const view = render(InlineConfirm, {
      presentation: 'two-press',
      confirmLabel: 'Approve',
      requiresSecondPress: false,
    });
    expect(
      view.container.querySelector('.cinder-button__label')!.hasAttribute('data-cinder-reserve'),
    ).toBe(false);
  });

  test('a destructive two-press action is solid danger at rest and marks itself armed (COR-2683)', async () => {
    const view = render(InlineConfirm, {
      presentation: 'two-press',
      confirmLabel: 'Delete namespace',
      destructive: true,
    });

    // At rest it is the solid danger face, the region's one primary; arming keeps the face and
    // marks the wrapper, which draws a danger ring around the button.
    const atRest = view.getByRole('button', { name: 'Delete namespace' });
    expect(atRest.classList.contains('button-variant-danger')).toBe(true);
    expect(atRest.classList.contains('button-variant-soft-danger')).toBe(false);
    const wrapper = view.container.querySelector('.cinder-inline-confirm__two-press')!;
    expect(wrapper.hasAttribute('data-cinder-armed')).toBe(false);
    await fireEvent.click(atRest);
    const armed = view.getByRole('button', { name: 'Press again to delete namespace' });
    expect(armed.classList.contains('button-variant-danger')).toBe(true);
    expect(wrapper.hasAttribute('data-cinder-armed')).toBe(true);
  });

  test('an armed two-press action draws a gapped danger ring, and an outline in forced colours', () => {
    // The cascade against the Button's focus ring is measured in Chromium
    // (inline-confirm-two-press.playwright.ts); this pins the declared recipe.
    const css = readFileSync(new URL('./inline-confirm.css', import.meta.url), 'utf8').replaceAll(
      /\s+/g,
      ' ',
    );
    expect(css).toContain(
      'box-shadow: 0 0 0 var(--_cinder-focus-ring-filled-gap) var(--cinder-ring-offset-color), 0 0 0 calc(var(--_cinder-focus-ring-filled-gap) + var(--cinder-ring-width)) var(--cinder-status-danger-solid);',
    );
    expect(css).toContain(
      '.cinder-inline-confirm__two-press[data-cinder-armed] .cinder-button.button-variant-danger:focus-visible',
    );
    expect(css).toMatch(
      /@media \(forced-colors: active\) \{ \.cinder-inline-confirm__two-press\[data-cinder-armed\] \.cinder-button \{ outline: var\(--cinder-ring-width\) solid Highlight;/,
    );
  });

  test('a non-destructive two-press action is primary at rest and danger once armed', async () => {
    const view = render(InlineConfirm, {
      presentation: 'two-press',
      confirmLabel: 'Refund',
    });

    const atRest = view.getByRole('button', { name: 'Refund' });
    expect(atRest.classList.contains('button-variant-primary')).toBe(true);
    await fireEvent.click(atRest);
    const armed = view.getByRole('button', { name: 'Press again to refund' });
    expect(armed.classList.contains('button-variant-danger')).toBe(true);
  });

  test('keeps the keyboard escape hint visible only for fine pointers', async () => {
    const { container, getByRole } = render(InlineConfirm, {
      presentation: 'two-press',
      confirmLabel: 'Refund',
      armedHint: 'Reverts in 3 seconds.',
      armedEscapeHint: 'Escape cancels.',
    });

    await fireEvent.click(getByRole('button', { name: 'Refund' }));

    expect(container.querySelector('.cinder-inline-confirm__armed-escape')?.textContent).toContain(
      'Escape cancels.',
    );
    const css = readFileSync(new URL('./inline-confirm.css', import.meta.url), 'utf8');
    expect(css).toMatch(
      /@media \(any-pointer: coarse\) \{\s*\.cinder-inline-confirm__armed-escape \{\s*position: absolute;[\s\S]*clip-path: inset\(50%\);/,
    );
  });

  test('two-press presentation resets on request identity and Escape', async () => {
    let confirmations = 0;
    const view = render(InlineConfirm, {
      presentation: 'two-press',
      confirmLabel: 'Refund',
      armedLabel: 'Press again to refund',
      requestKey: 'one',
      onConfirm: () => confirmations++,
    });
    await fireEvent.click(view.getByRole('button', { name: 'Refund' }));
    await view.rerender({ requestKey: 'two' });
    expect(view.queryByRole('button', { name: 'Press again to refund' })).toBeNull();
    await fireEvent.click(view.getByRole('button', { name: 'Refund' }));
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(view.queryByRole('button', { name: 'Press again to refund' })).toBeNull();
    expect(confirmations).toBe(0);
  });

  test('external disarm clears the old timer before a fresh arm', async () => {
    jest.useFakeTimers();
    const view = render(InlineConfirm, {
      presentation: 'two-press',
      confirmLabel: 'Refund',
      armedLabel: 'Press again to refund',
      onConfirm: () => undefined,
    });
    await fireEvent.click(view.getByRole('button', { name: 'Refund' }));
    jest.advanceTimersByTime(1_000);
    await view.rerender({ armed: false });
    await fireEvent.click(view.getByRole('button', { name: 'Refund' }));
    jest.advanceTimersByTime(2_001);
    await tick();
    expect(view.getByRole('button', { name: 'Press again to refund' })).not.toBeNull();
    jest.advanceTimersByTime(998);
    await tick();
    expect(view.getByRole('button', { name: 'Press again to refund' })).not.toBeNull();
    jest.advanceTimersByTime(1);
    await tick();
    expect(view.queryByRole('button', { name: 'Press again to refund' })).toBeNull();
    jest.useRealTimers();
  });

  test('restores captured focus when confirmation synchronously unmounts', async () => {
    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.textContent = 'Delete trigger';
    document.body.append(trigger);
    trigger.focus();

    let unmount: () => void = () => {};
    const view = render(InlineConfirm, {
      prompt: 'Delete this comment?',
      confirmLabel: 'Delete comment',
      open: true,
      onConfirm: () => unmount(),
    });
    unmount = view.unmount;
    await fireEvent.click(view.getByRole('button', { name: 'Delete comment' }));

    expect(document.activeElement).toBe(trigger);
    trigger.remove();
  });

  test('keeps long confirmation labels as bounded label elements', () => {
    const { container, getByRole } = render(InlineConfirm, {
      prompt: 'Remove this workspace?',
      confirmLabel: 'Remove this workspace and all of its data permanently',
      open: true,
    });

    const confirm = getByRole('button', {
      name: 'Remove this workspace and all of its data permanently',
    });
    expect(confirm.querySelector('.cinder-button__label')?.textContent).toBe(
      'Remove this workspace and all of its data permanently',
    );
    expect(
      container.querySelectorAll('.cinder-inline-confirm__actions .cinder-button'),
    ).toHaveLength(2);
  });

  test('focuses the safe cancel action and dismisses from Escape', async () => {
    let cancellations = 0;
    const { getByRole, queryByRole } = render(InlineConfirm, {
      prompt: 'Delete this comment?',
      confirmLabel: 'Delete comment',
      open: true,
      onCancel: () => cancellations++,
    });

    const cancel = getByRole('button', { name: 'Cancel' });
    await waitFor(() => expect(document.activeElement === cancel).toBe(true));
    await fireEvent.keyDown(document, { key: 'Escape' });
    expect(cancellations).toBe(1);
    expect(queryByRole('group')).toBeNull();
  });

  test('dismisses with a secondary X named by cancelLabel, before the confirm action (COR-2825)', async () => {
    let cancellations = 0;
    const { container, getByRole, queryByRole, rerender } = render(InlineConfirm, {
      prompt: 'Revoke this sign-in?',
      confirmLabel: 'Revoke',
      open: true,
      destructive: true,
      onCancel: () => cancellations++,
    });

    const dismiss = getByRole('button', { name: 'Cancel' });
    const confirm = getByRole('button', { name: 'Revoke' });
    expect(dismiss.hasAttribute('data-cinder-inline-cancel')).toBe(true);
    expect(dismiss.hasAttribute('data-cinder-icon-only')).toBe(true);
    // Not quiet and not ghost: a secondary button has an edge, so the X reads as a control.
    expect(dismiss.hasAttribute('data-cinder-quiet')).toBe(false);
    expect(dismiss.classList.contains('button-variant-secondary')).toBe(true);
    // No visible words: the name lives only in the screen-reader text, beside the X glyph.
    const visible = dismiss.cloneNode(true) as HTMLElement;
    for (const hidden of visible.querySelectorAll('.cinder-sr-only')) hidden.remove();
    expect(visible.textContent?.trim()).toBe('');
    expect(dismiss.querySelector('svg')).not.toBeNull();
    // Dismiss, then confirm: the confirm action keeps the trailing edge.
    const actions = [
      ...container.querySelectorAll<HTMLElement>('.cinder-inline-confirm__actions .cinder-button'),
    ];
    expect(actions).toEqual([dismiss, confirm]);

    await rerender({ cancelLabel: 'Keep editing' });
    expect(getByRole('button', { name: 'Keep editing' })).toBe(dismiss);

    await fireEvent.click(dismiss);
    expect(cancellations).toBe(1);
    expect(queryByRole('group')).toBeNull();
  });

  test('uses neutral styling by default and explicit danger styling when destructive', async () => {
    const { container, rerender } = render(InlineConfirm, {
      prompt: 'Archive this item?',
      confirmLabel: 'Archive',
      open: true,
    });
    const root = container.querySelector('.cinder-inline-confirm');
    expect(root?.hasAttribute('data-cinder-destructive')).toBe(false);
    expect(root?.querySelector('.cinder-inline-confirm__glyph')).toBeNull();
    await rerender({ destructive: true });
    expect(root?.hasAttribute('data-cinder-destructive')).toBe(true);
    // The tone rides on the prompt: a glyph, hidden from assistive tech
    // because the prompt text already says what is being confirmed.
    const glyph = root?.querySelector('.cinder-inline-confirm__glyph');
    expect(glyph?.getAttribute('aria-hidden')).toBe('true');
  });

  test('softens the strip into the raised surface and leaves container edges alone', () => {
    const css = readFileSync(new URL('./inline-confirm.css', import.meta.url), 'utf8').replace(
      /\s+/g,
      ' ',
    );
    expect(css).toContain(
      'color-mix( in oklab, var(--cinder-status-neutral-background) 60%, var(--cinder-surface-raised) )',
    );
    expect(css).toContain(
      'color-mix( in oklab, var(--cinder-status-danger-background) 45%, var(--cinder-surface-raised) )',
    );
    // Only a flush strip gives its start or end edge to the container: a standalone strip has no
    // container edge to defer to, so it keeps both of its own.
    expect(css).toMatch(
      /\.cinder-inline-confirm\[data-cinder-flush\]:first-child \{ border-block-start: 0; \}/,
    );
    expect(css).toMatch(
      /\.cinder-inline-confirm\[data-cinder-flush\]:last-child \{ border-block-end: 0; \}/,
    );
    expect(css).not.toMatch(/\.cinder-inline-confirm:(?:first|last)-child/);
  });

  test.each([
    ['a keyboard activation', 'keyboard', true],
    ['a pointer activation', 'pointer', false],
  ] as const)(
    'moves focus to Cancel with a visible ring only after %s',
    async (_name, modality, visible) => {
      const focusOptions: Array<FocusOptions | undefined> = [];
      const original = HTMLElement.prototype.focus;
      const restoreFocus = stubPrototypeMethod(
        HTMLElement.prototype,
        'focus',
        function (this: HTMLElement, options?: FocusOptions) {
          if (this.hasAttribute('data-cinder-inline-cancel')) focusOptions.push(options);
          original.call(this, options);
        },
      );
      try {
        const view = render(InlineConfirm, {
          prompt: 'Delete this comment?',
          confirmLabel: 'Delete comment',
        });
        if (modality === 'keyboard') await fireEvent.keyDown(document.body, { key: 'Enter' });
        else await fireEvent.pointerDown(document.body);
        await view.rerender({ open: true });
        await waitFor(() => expect(focusOptions).toHaveLength(1));
        expect(focusOptions[0]).toEqual({ preventScroll: true, focusVisible: visible });
      } finally {
        restoreFocus();
      }
    },
  );
});

describe('InlineConfirm legibility defaults', () => {
  test('both strip buttons use the shared small size, not a 12px extra-small pill', () => {
    const { container } = render(InlineConfirm, {
      prompt: 'Remove?',
      confirmLabel: 'Remove',
      destructive: true,
      open: true,
    });
    const buttons = container.querySelectorAll('.cinder-inline-confirm__actions .cinder-button');
    expect(buttons).toHaveLength(2);
    for (const button of buttons) {
      expect(button.classList.contains('button-size-small')).toBe(true);
    }
  });

  test('the dismissing X is a 16px glyph in the strip tone', () => {
    const css = readFileSync(new URL('./inline-confirm.css', import.meta.url), 'utf8').replace(
      /\s+/g,
      ' ',
    );
    expect(css).toMatch(
      /\[data-cinder-inline-cancel\] \.cinder-button__icon > svg \{ inline-size: 1rem; block-size: 1rem; \}/,
    );
    expect(css).toMatch(
      /\[data-cinder-inline-cancel\] \{ color: var\(--cinder-status-danger-text\)/,
    );
  });
});
