/// <reference lib="dom" />
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';

import {
  expectNoLeakedTimers,
  requiredInstance,
  setupHappyDom,
  trackTimers,
} from '@lostgradient/testing';

setupHappyDom();

const { cleanup, render, fireEvent, waitFor } = await import('@testing-library/svelte');
const { default: CopyButton } = await import('./copy-button.svelte');
const { createRawSnippet } = await import('svelte');

type ClipboardLike = { writeText: (text: string) => Promise<void> };

let originalClipboard: ClipboardLike | undefined;

function mockClipboard(writes: string[] = []): ClipboardLike {
  const clipboard: ClipboardLike = {
    writeText: async (text: string) => {
      writes.push(text);
    },
  };
  Object.defineProperty(globalThis.navigator, 'clipboard', {
    configurable: true,
    value: clipboard,
  });
  return clipboard;
}

function mockRejectingClipboard(): ClipboardLike {
  const clipboard: ClipboardLike = {
    writeText: async () => {
      throw new DOMException('Write permission denied.', 'NotAllowedError');
    },
  };
  Object.defineProperty(globalThis.navigator, 'clipboard', {
    configurable: true,
    value: clipboard,
  });
  return clipboard;
}

describe('CopyButton', () => {
  beforeEach(() => {
    originalClipboard = globalThis.navigator.clipboard;
  });

  afterEach(() => {
    // Unmount rendered components first: @testing-library/svelte v5's auto-cleanup
    // does not register under bun:test (no global afterEach), so without this the
    // mounted buttons leak into the shared happy-dom document.body and later tests
    // (here and in sibling files) see duplicate elements.
    cleanup();
    if (originalClipboard) {
      Object.defineProperty(globalThis.navigator, 'clipboard', {
        configurable: true,
        value: originalClipboard,
      });
    } else {
      // Restore the absence of clipboard if it wasn't there before.
      // happy-dom may not provide one by default; deleting keeps tests clean.
      delete (globalThis.navigator as unknown as { clipboard?: ClipboardLike }).clipboard;
    }
  });

  test('renders a button with a default accessible label', () => {
    const { container } = render(CopyButton, { value: 'hello' });
    const button = container.querySelector('button');
    expect(button).not.toBeNull();
    expect(button?.getAttribute('aria-label')).toBe('Copy to clipboard');
  });

  test('the default face is the Copy icon alone, named by its label, in a tooltip', () => {
    const { container } = render(CopyButton, { value: 'hello', label: 'Copy token' });
    const button = requiredInstance(container.querySelector('button'), HTMLButtonElement);
    expect(button.textContent?.trim()).toBe('');
    expect(button.querySelector('svg.lucide-copy')).not.toBeNull();
    expect(button.hasAttribute('data-cinder-icon-only')).toBe(true);
    // The name shows as a tooltip, which does not describe the button a second time.
    const wrapper = button.closest('.cinder-tooltip-wrapper');
    expect(wrapper).not.toBeNull();
    expect(button.hasAttribute('aria-describedby')).toBe(false);
  });

  test('the tooltip says Copied while the Check shows, not that it would copy', async () => {
    mockClipboard();
    const { container } = render(CopyButton, { value: 'hello', label: 'Copy token' });
    const button = requiredInstance(container.querySelector('button'), HTMLButtonElement);
    const tooltip = () => document.querySelector('[role="tooltip"]')?.textContent?.trim();
    await waitFor(() => expect(tooltip()).toBe('Copy token'));
    await fireEvent.click(button);
    await waitFor(() => expect(tooltip()).toBe('Copied'));
    // The button's own name never changes.
    expect(button.getAttribute('aria-label')).toBe('Copy token');
  });

  // COR-3635: a Tooltip closes when its trigger is pressed, but this one announces the press.
  test('the tooltip stays open through the press, to say Copied', async () => {
    mockClipboard();
    const { container } = render(CopyButton, { value: 'hello', label: 'Copy token' });
    const button = requiredInstance(container.querySelector('button'), HTMLButtonElement);
    const shown = () => document.querySelector('[role="tooltip"][data-cinder-visible]');
    await fireEvent.focusIn(button);
    await waitFor(() => expect(shown()?.textContent?.trim()).toBe('Copy token'));
    await fireEvent.click(button);
    await waitFor(() => expect(shown()?.textContent?.trim()).toBe('Copied'));
    expect(shown()?.hasAttribute('data-cinder-closing')).toBe(false);
  });

  // On a phone the tooltip stayed open over the page after the tap.
  test('after a tap has said Copied, the tooltip goes instead of offering to copy again', async () => {
    mockClipboard();
    const originalMatchMedia = window.matchMedia.bind(window);
    const matchMedia = spyOn(window, 'matchMedia').mockImplementation((query) =>
      originalMatchMedia(query.includes('pointer: fine') ? 'not all' : query),
    );
    try {
      const { container } = render(CopyButton, {
        value: 'hello',
        label: 'Copy token',
        confirmDuration: 10,
      });
      const button = requiredInstance(container.querySelector('button'), HTMLButtonElement);
      await fireEvent.click(button);
      await waitFor(() => expect(button.hasAttribute('data-cinder-copied')).toBe(true));
      await waitFor(() => expect(button.hasAttribute('data-cinder-copied')).toBe(false));
      expect(document.querySelector('[role="tooltip"]')).toBeNull();
    } finally {
      matchMedia.mockRestore();
    }
  });

  test('textVisible puts the words after the icon, both laid out so the width never changes', async () => {
    mockClipboard();
    const { container } = render(CopyButton, { value: 'hello', textVisible: true });
    const button = requiredInstance(container.querySelector('button'), HTMLButtonElement);
    expect(button.hasAttribute('data-cinder-icon-only')).toBe(false);
    expect(button.firstElementChild?.matches('svg.cinder-copy-button__icon.lucide-copy')).toBe(
      true,
    );
    const words = [...button.querySelectorAll('.cinder-copy-button__word')];
    expect(words.map((word) => word.textContent?.trim())).toEqual(['Copy', 'Copied']);
    expect(words.map((word) => word.hasAttribute('data-cinder-current'))).toEqual([true, false]);
    expect(button.closest('.cinder-tooltip-wrapper')).toBeNull();

    await fireEvent.click(button);
    await waitFor(() => {
      expect(button.firstElementChild?.matches('svg.lucide-check')).toBe(true);
      expect(words.map((word) => word.hasAttribute('data-cinder-current'))).toEqual([false, true]);
    });
  });

  test("inside a page's own Tooltip the icon face draws no second tooltip", async () => {
    const { default: Fixture } =
      await import('../../test/fixtures/copy-button-in-tooltip-fixture.svelte');
    const { container } = render(Fixture);
    expect(container.querySelectorAll('.cinder-tooltip-wrapper')).toHaveLength(1);
    expect(container.querySelector('button')?.getAttribute('aria-label')).toBe('Copy message');
  });

  test('page-written words show the text face, with the icon leading them', () => {
    const { container } = render(CopyButton, {
      value: 'hello',
      children: createRawSnippet(() => ({ render: () => '<span>Copy key</span>' })),
    });
    const button = requiredInstance(container.querySelector('button'), HTMLButtonElement);
    expect(button.firstElementChild?.matches('svg.cinder-copy-button__icon.lucide-copy')).toBe(
      true,
    );
    expect(button.querySelector('.cinder-copy-button__word')?.textContent?.trim()).toBe('Copy key');
  });

  test('custom label sets the idle aria-label', () => {
    const { container } = render(CopyButton, { value: 'x', label: 'Copy snippet' });
    expect(container.querySelector('button')?.getAttribute('aria-label')).toBe('Copy snippet');
  });

  test('button aria-label stays stable; copiedLabel is announced via the live region', async () => {
    // Corrected a11y model: the success feedback is announced by a SEPARATE
    // visually-hidden live region, not by flipping aria-live on the button itself.
    // A live region on an interactive control double-announces (the AT reads the
    // button name on focus AND as a live change) and conflicts with the button role.
    // The button keeps a stable accessible name; the live region carries the status.
    mockClipboard();
    const { container } = render(CopyButton, {
      value: 'x',
      label: 'Copy code',
      copiedLabel: 'Code copied',
    });
    const button = requiredInstance(container.querySelector('button'), HTMLButtonElement);
    expect(button.getAttribute('aria-label')).toBe('Copy code');
    // The button has NO aria-live — the live region owns announcements.
    expect(button.hasAttribute('aria-live')).toBe(false);

    await fireEvent.click(button);
    await waitFor(() => {
      // aria-label is unchanged.
      expect(button.getAttribute('aria-label')).toBe('Copy code');
      // The copiedLabel is announced in the dedicated polite live region.
      const liveRegion = container.querySelector('[role="status"][aria-live="polite"]');
      expect(liveRegion).not.toBeNull();
      expect(liveRegion?.getAttribute('aria-atomic')).toBe('true');
      expect(liveRegion?.textContent?.trim()).toBe('Code copied');
    });
  });

  test('default "Copied" is announced in the live region when no copiedLabel provided', async () => {
    mockClipboard();
    const { container } = render(CopyButton, { value: 'x', label: 'Copy code' });
    const button = requiredInstance(container.querySelector('button'), HTMLButtonElement);
    expect(button.getAttribute('aria-label')).toBe('Copy code');
    await fireEvent.click(button);
    await waitFor(() => {
      expect(button.getAttribute('aria-label')).toBe('Copy code');
      const liveRegion = container.querySelector('[role="status"][aria-live="polite"]');
      expect(liveRegion?.textContent?.trim()).toBe('Copied');
    });
  });

  test('clicking the button writes value to the clipboard and flashes confirmation', async () => {
    const writes: string[] = [];
    mockClipboard(writes);

    const { container } = render(CopyButton, { value: 'payload' });
    const button = requiredInstance(container.querySelector('button'), HTMLButtonElement);
    await fireEvent.click(button);

    await waitFor(() => {
      expect(writes).toEqual(['payload']);
      expect(button.hasAttribute('data-cinder-copied')).toBe(true);
      expect(button.querySelector('svg.lucide-check')).not.toBeNull();
    });
  });

  test('the icon face renders the Copy icon in its idle state', () => {
    const { container } = render(CopyButton, { value: 'hello' });
    const button = container.querySelector('button');
    // The icon SVG is the only content; aria-label on the button carries the accessible name.
    expect(button?.querySelector('svg')).not.toBeNull();
    expect(button?.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(button?.getAttribute('aria-label')).toBe('Copy to clipboard');
    // No redundant sr-only label — aria-label is the single source of truth.
    expect(button?.querySelector('.sr-only')).toBeNull();
  });

  test('keeps its own ghost icon face and text-button face, so consumers that restyle it still win', async () => {
    const { container } = render(CopyButton, {
      value: 'hello',
      label: 'Copy value',
      disabled: true,
    });
    const button = requiredInstance(container.querySelector('button'), HTMLButtonElement);

    expect(button.classList.contains('cinder-copy-button')).toBe(true);
    expect(button.classList.contains('cinder-button')).toBe(false);
    expect(button.hasAttribute('data-cinder-icon-only')).toBe(true);
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('aria-label')).toBe('Copy value');

    const source = await Bun.file(new URL('./copy-button.css', import.meta.url)).text();
    const css = source.replace(/\s+/g, ' ');
    expect(css).toContain('border: var(--cinder-border-width) solid var(--cinder-border-control);');
    expect(css).toContain('font-size: var(--cinder-text-xs);');
    // A real 24px box that grows with the text (min-*, never a fixed size), around a one-em glyph.
    expect(css).toMatch(
      /\.cinder-copy-button\[data-cinder-icon-only\] \{[^}]*min-inline-size: 1\.5rem;[^}]*min-block-size: 1\.5rem;[^}]*border-width: 0;/s,
    );
    expect(css).not.toMatch(
      /\.cinder-copy-button\[data-cinder-icon-only\] \{[^}]*[^-]inline-size: 1em;/s,
    );
    expect(css).toMatch(
      /\.cinder-copy-button\[data-cinder-icon-only\] \.cinder-copy-button__icon \{[^}]*inline-size: 1rem;[^}]*block-size: 1rem;/s,
    );
    expect(css).toMatch(
      /\.cinder-copy-button:active:not\(:disabled\) \{[^}]*--cinder-surface-pressed/s,
    );
    expect(css).toMatch(
      /\.cinder-copy-button \{[^}]*padding: var\(--cinder-space-1\) var\(--cinder-space-2\);/,
    );
    expect(css).toMatch(
      /\.cinder-copy-button:where\(:not\(\[data-cinder-icon-only\]\)\) \{[^}]*padding-inline: var\(--cinder-space-3\);/,
    );
    expect(css).toMatch(/\.cinder-copy-button\[data-cinder-icon-only\] \{[^}]*padding: 0;/);
    // A coarse pointer reaches it through a pseudo-element that takes no layout space.
    expect(css).toMatch(
      /@media \(any-pointer: coarse\) \{ \.cinder-copy-button \{ position: relative; \} \.cinder-copy-button::before \{[^}]*--cinder-touch-target-min/,
    );
  });

  test('the icon face swaps Copy for Check after a click, keeping its name', async () => {
    mockClipboard();
    const { container } = render(CopyButton, { value: 'hello' });
    const button = requiredInstance(container.querySelector('button'), HTMLButtonElement);
    const idleSvgPath = button.querySelector('svg path')?.getAttribute('d');

    await fireEvent.click(button);

    await waitFor(() => {
      // aria-label stays stable; the success is announced in the live region.
      expect(button.getAttribute('aria-label')).toBe('Copy to clipboard');
      expect(button.hasAttribute('data-cinder-copied')).toBe(true);
      const liveRegion = container.querySelector('[role="status"][aria-live="polite"]');
      expect(liveRegion?.textContent?.trim()).toBe('Copied');
      // The rendered SVG changes from Copy to Check — verify the path data differs
      // so the icon swap actually happened.
      const copiedSvgPath = button.querySelector('svg path')?.getAttribute('d');
      expect(copiedSvgPath).toBeDefined();
      expect(copiedSvgPath).not.toBe(idleSvgPath);
    });
  });

  test('the text face with no confirmation snippet shows "Copied" after click', async () => {
    // Regression test for the bug Codex caught in plan-review:
    // when neither `children` nor `confirmation` snippets are provided,
    // the copied branch must fall through to the literal "Copied" text.
    mockClipboard();
    const { container } = render(CopyButton, { value: 'hello', textVisible: true });
    const button = requiredInstance(container.querySelector('button'), HTMLButtonElement);
    await fireEvent.click(button);
    await waitFor(() => {
      expect(button.querySelector('[data-cinder-current]')?.textContent?.trim()).toBe('Copied');
    });
  });

  test('native attributes pass through to the button element', () => {
    const { container } = render(CopyButton, {
      value: 'hello',
      id: 'copy-btn',
      'data-testid': 'copy-btn-testid',
      name: 'copy-action',
    });
    const button = container.querySelector('button');
    expect(button?.getAttribute('id')).toBe('copy-btn');
    expect(button?.getAttribute('data-testid')).toBe('copy-btn-testid');
    expect(button?.getAttribute('name')).toBe('copy-action');
  });

  test('consumer cannot clobber the controlled aria-label', () => {
    // aria-label is computed internally and Omit-ted from the prop type, so a
    // consumer can only reach it by bypassing types. Even then the component wins
    // by spread ordering: a bypassed value lands in `rest` but the explicit
    // aria-label rendered AFTER {...rest} overrides it.
    const { container } = render(CopyButton, {
      value: 'hello',
      'aria-label': 'CONSUMER_OVERRIDE',
    } as never);
    const button = container.querySelector('button');
    // Internal computed label wins.
    expect(button?.getAttribute('aria-label')).toBe('Copy to clipboard');
    // The button carries NO aria-live — announcements live in the separate region.
    expect(button?.hasAttribute('aria-live')).toBe(false);
  });

  test('consumer onclick via rest does not bypass the internal copy handler', async () => {
    // `onclick` is Omit-ted from the type (compile-time guard). A bypassed handler lands
    // in `rest`, but the explicit onclick={handleClick} rendered AFTER {...rest} overrides
    // it (Svelte 5: the later same-key attribute wins), so the clipboard logic still runs.
    const writes: string[] = [];
    mockClipboard(writes);
    let consumerFired = 0;
    const { container } = render(CopyButton, {
      value: 'copy-me',
      onclick: () => {
        consumerFired += 1;
      },
    } as never);
    const button = requiredInstance(container.querySelector('button'), HTMLButtonElement);
    await fireEvent.click(button);
    // The internal handler ran (value copied)…
    await waitFor(() => expect(writes).toEqual(['copy-me']));
    // …and the consumer's overridden onclick never fired.
    expect(consumerFired).toBe(0);
  });

  test('consumer cannot turn the copy button into a form submitter via type', () => {
    // `type` is Omit-ted and `type="button"` is rendered AFTER {...rest}, so a bypassed
    // `type="submit"` cannot make CopyButton submit an enclosing form.
    const { container } = render(CopyButton, { value: 'x', type: 'submit' } as never);
    expect(container.querySelector('button')?.getAttribute('type')).toBe('button');
  });

  test('unmounting after a copy leaves no pending timers', async () => {
    // handleClick schedules a setTimeout(confirmDuration) to flip `copied` back to
    // false; the VisuallyHiddenLiveRegion schedules its own auto-clear timeout.
    // Both must be cleared on unmount (copy-button's onDestroy + the live region's
    // $effect cleanup) — otherwise a callback fires against an unmounted component.
    mockClipboard();
    const timers = trackTimers();
    try {
      const { container, unmount } = render(CopyButton, { value: 'hi', confirmDuration: 10_000 });
      const button = requiredInstance(container.querySelector('button'), HTMLButtonElement);
      await fireEvent.click(button);
      // Wait for the copied state (announced in the live region), confirming both
      // the reset timer and the live-region auto-clear timer are now pending.
      await waitFor(() => {
        expect(button.hasAttribute('data-cinder-copied')).toBe(true);
        const liveRegion = container.querySelector('[role="status"]');
        expect(liveRegion?.textContent?.trim()).toBe('Copied');
      });

      unmount();
      expectNoLeakedTimers(timers.active());
    } finally {
      timers.release();
    }
  });

  test('onCopiedChange reports true after a successful copy and false when the confirmation ends', async () => {
    mockClipboard([]);
    const onCopiedChange = mock((_copied: boolean) => {});
    const { container } = render(CopyButton, { value: 'hi', onCopiedChange, confirmDuration: 20 });
    await fireEvent.click(requiredInstance(container.querySelector('button'), HTMLButtonElement));

    await waitFor(() =>
      expect(onCopiedChange.mock.calls.map(([copied]) => copied)).toEqual([true]),
    );
    await waitFor(() =>
      expect(onCopiedChange.mock.calls.map(([copied]) => copied)).toEqual([true, false]),
    );
  });

  test('onCopiedChange is not called when the clipboard write fails', async () => {
    mockRejectingClipboard();
    const onCopiedChange = mock((_copied: boolean) => {});
    const onError = mock(() => {});
    const { container } = render(CopyButton, { value: 'hi', onCopiedChange, onError });
    await fireEvent.click(requiredInstance(container.querySelector('button'), HTMLButtonElement));
    await waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
    expect(onCopiedChange).not.toHaveBeenCalled();
  });

  test('a failed clipboard write calls onError and never enters the copied state', async () => {
    mockRejectingClipboard();
    const onError = mock(() => {});
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    const { container } = render(CopyButton, { value: 'hi', onError });
    const button = requiredInstance(container.querySelector('button'), HTMLButtonElement);

    await fireEvent.click(button);

    await waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
    // The page answers the failure itself, so the console says nothing.
    const warnings = warn.mock.calls.length;
    warn.mockRestore();
    expect(warnings).toBe(0);
    expect(button.hasAttribute('data-cinder-copied')).toBe(false);
    expect(button.querySelector('svg.lucide-copy')).not.toBeNull();
  });

  test('a failed clipboard write is announced, and replaces an earlier success message', async () => {
    mockClipboard();
    const onError = mock(() => {});
    const { container } = render(CopyButton, {
      value: 'hi',
      copiedLabel: 'Code copied',
      confirmDuration: 10_000,
      onError,
    });
    const button = requiredInstance(container.querySelector('button'), HTMLButtonElement);
    const liveRegion = () => container.querySelector('[role="status"]')?.textContent?.trim();

    await fireEvent.click(button);
    await waitFor(() => expect(liveRegion()).toBe('Code copied'));

    mockRejectingClipboard();
    await fireEvent.click(button);
    await waitFor(() => expect(liveRegion()).toBe('Copy failed'));
    expect(onError).toHaveBeenCalledTimes(1);
  });

  test('a success after a failure replaces the failure message', async () => {
    mockRejectingClipboard();
    const { container } = render(CopyButton, { value: 'hi', confirmDuration: 10_000 });
    const button = requiredInstance(container.querySelector('button'), HTMLButtonElement);
    const liveRegion = () => container.querySelector('[role="status"]')?.textContent?.trim();

    await fireEvent.click(button);
    await waitFor(() => expect(liveRegion()).toBe('Copy failed'));

    mockClipboard();
    await fireEvent.click(button);
    await waitFor(() => expect(liveRegion()).toBe('Copied'));
  });

  test('unmounting after a failed copy leaves no pending timers', async () => {
    mockRejectingClipboard();
    const timers = trackTimers();
    try {
      const { container, unmount } = render(CopyButton, { value: 'hi', confirmDuration: 10_000 });
      await fireEvent.click(requiredInstance(container.querySelector('button'), HTMLButtonElement));
      await waitFor(() =>
        expect(container.querySelector('[role="status"]')?.textContent?.trim()).toBe('Copy failed'),
      );

      unmount();
      expectNoLeakedTimers(timers.active());
    } finally {
      timers.release();
    }
  });

  test('a failed clipboard write does not throw when onError is omitted', async () => {
    mockRejectingClipboard();
    const { container } = render(CopyButton, { value: 'hi' });
    const button = requiredInstance(container.querySelector('button'), HTMLButtonElement);

    await fireEvent.click(button);

    await waitFor(() => expect(button.hasAttribute('data-cinder-copied')).toBe(false));
  });
});

describe('CopyButton inline appearance target size', () => {
  test('the inline face keeps a 24px box and hands the extra room back with negative margins', async () => {
    const source = await Bun.file(new URL('./copy-button.css', import.meta.url)).text();
    const css = source.replace(/\/\*.*?\*\//gs, '').replace(/\s+/g, ' ');
    const rule = /\.cinder-copy-button\[data-cinder-appearance='inline'\] \{([^}]*)\}/.exec(
      css,
    )?.[1];
    expect(rule).toBeDefined();
    expect(rule).toContain('min-inline-size: 1.5rem;');
    expect(rule).toContain('min-block-size: 1.5rem;');
    expect(rule).toContain('margin-block: calc(-1 * var(--cinder-space-1));');
    // The old 0.1em padding and zero minimums made the control as small as its 14px glyph.
    expect(rule).not.toContain('min-inline-size: 0');
  });
});

describe('CopyButton icon-only glyph strength', () => {
  test('the icon-only face reads at full text strength, and the inline appearance stays muted', async () => {
    const source = await Bun.file(new URL('./copy-button.css', import.meta.url)).text();
    const css = source.replace(/\s+/g, ' ');
    expect(css).toMatch(
      /\.cinder-copy-button\[data-cinder-icon-only\] \{[^}]*color: var\(--cinder-text-default\);/,
    );
    expect(css).toMatch(
      /:where\(\.cinder-copy-button\[data-cinder-appearance='inline'\]\[data-cinder-icon-only\]\) \{[^}]*color: var\(--cinder-text-muted\);/,
    );
    // The muted colour adds no specificity, so hover, pressed and copied can still override it, and
    // the inline face no longer forces a transparent hover or pressed fill.
    expect(css).not.toMatch(/\[data-cinder-appearance='inline'\]:hover \{[^}]*transparent/);
    expect(css).not.toMatch(
      /\[data-cinder-appearance='inline'\]:active:not\(:disabled\) \{[^}]*transparent/,
    );
  });
});
