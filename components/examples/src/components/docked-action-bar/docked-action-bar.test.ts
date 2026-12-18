/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';

import { setupHappyDom, stubPrototypeMethod } from '@lostgradient/testing';
import { waitUntil } from '@lostgradient/testing/wait-until';

setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');
const { default: DockedActionBar } =
  await import('@lostgradient/docked-action-bar/components/docked-action-bar/docked-action-bar.svelte');
const { default: Harness } = await import('./docked-action-bar-harness.test.svelte');
const { DOCKED_BAR_HEIGHT_PROPERTY, trackDockedBar } =
  await import('@lostgradient/foundation/_internal/docked-bar-height.ts');
const { KEYBOARD_INSET_PROPERTY } =
  await import('@lostgradient/foundation/_internal/keyboard-inset.ts');
const { createRawSnippet, flushSync } = await import('svelte');

const cssText = await Bun.file(
  new URL(
    '../../../../docked-action-bar/src/components/docked-action-bar/docked-action-bar.css',
    import.meta.url,
  ),
).text();

function textSnippet(text: string) {
  return createRawSnippet(() => ({ render: () => `<span>${text}</span>` }));
}

function rootProperty(name: string): string {
  return document.documentElement.style.getPropertyValue(name);
}

/** The box of a bar `height` tall whose bottom edge is the bottom of the viewport. */
function dockedBox(height: number): DOMRect {
  return { height, top: window.innerHeight - height, bottom: window.innerHeight } as DOMRect;
}

/** Measures every HTMLElement as `box()` until the returned restore runs. */
function measureHtmlElements(box: () => DOMRect): () => void {
  return stubPrototypeMethod(HTMLElement.prototype, 'getBoundingClientRect', box);
}

const HAD_OWN_RECT = Object.hasOwn(HTMLElement.prototype, 'getBoundingClientRect');

class TestResizeObserver {
  static instances: TestResizeObserver[] = [];
  private readonly callback: ResizeObserverCallback;
  private readonly observed = new Set<Element>();

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    TestResizeObserver.instances.push(this);
  }

  observe(element: Element): void {
    this.observed.add(element);
  }

  disconnect(): void {
    this.observed.clear();
  }

  trigger(): void {
    this.callback([], this as unknown as ResizeObserver);
  }
}

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

describe('DockedActionBar', () => {
  test('renders a named group with its content and actions', () => {
    const { container } = render(DockedActionBar, {
      label: 'Run actions',
      children: textSnippet('content'),
      actions: textSnippet('buttons'),
    });
    const bar = container.querySelector('.cinder-docked-action-bar');
    expect(bar?.getAttribute('role')).toBe('group');
    expect(bar?.getAttribute('aria-label')).toBe('Run actions');
    expect(bar?.querySelector('.cinder-docked-action-bar__content')?.textContent).toBe('content');
    expect(bar?.querySelector('.cinder-docked-action-bar__actions')?.textContent).toBe('buttons');
  });

  test('defaults its name to Actions and omits the content wrapper without content', () => {
    const { container } = render(DockedActionBar, { actions: textSnippet('buttons') });
    expect(container.querySelector('.cinder-docked-action-bar')?.getAttribute('aria-label')).toBe(
      'Actions',
    );
    expect(container.querySelector('.cinder-docked-action-bar__content')).toBeNull();
  });

  test('merges a custom class', () => {
    const { container } = render(DockedActionBar, {
      class: 'my-custom-class',
      actions: textSnippet('buttons'),
    });
    const classes = container.querySelector('.cinder-docked-action-bar')?.getAttribute('class');
    expect(classes).toContain('cinder-docked-action-bar');
    expect(classes).toContain('my-custom-class');
  });

  test('draws a strip by default and a card on request', () => {
    const strip = render(DockedActionBar, { actions: textSnippet('buttons') });
    expect(
      strip.container
        .querySelector('.cinder-docked-action-bar')
        ?.getAttribute('data-cinder-variant'),
    ).toBe('strip');
    cleanup();
    const card = render(DockedActionBar, { variant: 'card', actions: textSnippet('buttons') });
    expect(
      card.container
        .querySelector('.cinder-docked-action-bar')
        ?.getAttribute('data-cinder-variant'),
    ).toBe('card');
    cleanup();
    const unknown = render(DockedActionBar, {
      variant: 'bogus' as never,
      actions: textSnippet('buttons'),
    });
    expect(
      unknown.container
        .querySelector('.cinder-docked-action-bar')
        ?.getAttribute('data-cinder-variant'),
    ).toBe('strip');
  });

  test('keeps its 16px inline inset at every width, with no zero-inset phone mode', () => {
    expect(cssText).toMatch(
      /padding-inline:\s*var\(--cinder-docked-action-bar-inline-inset,\s*var\(--cinder-space-4\)\)/,
    );
  });

  test('has no equal-actions mode: the actions keep their compact width and end at the trailing edge', async () => {
    const { container } = render(DockedActionBar, { actions: textSnippet('buttons') });
    expect(
      container
        .querySelector('.cinder-docked-action-bar')
        ?.hasAttribute('data-cinder-equal-actions'),
    ).toBe(false);
    const css = await Bun.file(
      new URL(
        '../../../../docked-action-bar/src/components/docked-action-bar/docked-action-bar.css',
        import.meta.url,
      ),
    ).text();
    const source = await Bun.file(
      new URL(
        '../../../../docked-action-bar/src/components/docked-action-bar/docked-action-bar.svelte',
        import.meta.url,
      ),
    ).text();
    expect(css).not.toContain('equal-actions');
    expect(source).not.toContain('equalActions');
    expect(css).toMatch(/\.cinder-docked-action-bar__actions \{[^}]*justify-content: flex-end;/);
  });
});

describe('DockedActionBar off state (row 56e)', () => {
  test('draws the reason under the row and describes every mutating control with it', () => {
    const { container } = render(Harness, { off: true, reason: 'Reconnecting… both are off.' });
    const reason = container.querySelector('.cinder-docked-action-bar__reason');
    expect(reason?.textContent).toBe('Reconnecting… both are off.');
    expect(reason?.closest('[role="status"]')).not.toBeNull();
    const send = container.querySelector<HTMLButtonElement>('[data-testid="send"]');
    expect(send?.getAttribute('aria-disabled')).toBe('true');
    expect(send?.getAttribute('aria-describedby')?.split(' ')).toContain(reason?.id);
    expect(
      container.querySelector('.cinder-docked-action-bar')?.hasAttribute('data-cinder-off'),
    ).toBe(true);
  });

  test('keeps an off control focusable and ignores its press', () => {
    const { container } = render(Harness, { off: true, reason: 'Off for now.' });
    const send = container.querySelector<HTMLButtonElement>('[data-testid="send"]');
    expect(send?.disabled).toBe(false);
    send?.click();
    flushSync();
    expect(container.querySelector('[data-testid="pressed"]')?.textContent).toBe('0');
  });

  test('leaves the controls live and the status empty when not off', () => {
    const { container } = render(Harness, { off: false, reason: 'Never shown.' });
    const send = container.querySelector<HTMLButtonElement>('[data-testid="send"]');
    expect(send?.getAttribute('aria-disabled')).toBeNull();
    send?.click();
    flushSync();
    expect(container.querySelector('[data-testid="pressed"]')?.textContent).toBe('1');
    expect(container.querySelector('.cinder-docked-action-bar__reason')).toBeNull();
    expect(container.querySelector('.cinder-docked-action-bar__status')?.textContent).toBe('');
  });

  test('falls back to the default reason when off without one', () => {
    const { container } = render(Harness, { off: true });
    const send = container.querySelector<HTMLButtonElement>('[data-testid="send"]');
    expect(send?.getAttribute('aria-disabled')).toBe('true');
    expect(container.querySelector('.cinder-docked-action-bar__reason')).toBeNull();
  });
});

describe('DockedActionBar and the page (rows 04u, 04w)', () => {
  test('updates its published height when ResizeObserver reports a changed bar', () => {
    const originalResizeObserver = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver');
    let height = 71.2;
    Object.defineProperty(globalThis, 'ResizeObserver', {
      configurable: true,
      value: TestResizeObserver,
    });
    const restoreRect = measureHtmlElements(() => dockedBox(height));

    try {
      const bar = document.createElement('div');
      const stop = trackDockedBar(bar);
      const observer = TestResizeObserver.instances.at(-1);
      expect(observer).toBeDefined();
      expect(rootProperty(DOCKED_BAR_HEIGHT_PROPERTY)).toBe('72px');
      height = 84.1;
      observer?.trigger();
      expect(rootProperty(DOCKED_BAR_HEIGHT_PROPERTY)).toBe('85px');
      stop();
      expect(rootProperty(DOCKED_BAR_HEIGHT_PROPERTY)).toBe('');
    } finally {
      restoreRect();
      if (originalResizeObserver) {
        Object.defineProperty(globalThis, 'ResizeObserver', originalResizeObserver);
      } else {
        Reflect.deleteProperty(globalThis, 'ResizeObserver');
      }
      TestResizeObserver.instances = [];
    }
  });

  test('returns a harmless cleanup when document is unavailable', () => {
    const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
    const bar = document.createElement('div');
    Object.defineProperty(globalThis, 'document', { configurable: true, value: undefined });

    try {
      const stop = trackDockedBar(bar);
      expect(() => stop()).not.toThrow();
    } finally {
      if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
      else Reflect.deleteProperty(globalThis, 'document');
    }
  });

  test('publishes its height while mounted and removes it on unmount', async () => {
    const restoreRect = measureHtmlElements(() => dockedBox(71.2));
    try {
      const { unmount } = render(DockedActionBar, { actions: textSnippet('buttons') });
      await waitUntil(() => rootProperty(DOCKED_BAR_HEIGHT_PROPERTY) !== '');
      expect(rootProperty(DOCKED_BAR_HEIGHT_PROPERTY)).toBe('72px');
      unmount();
      expect(rootProperty(DOCKED_BAR_HEIGHT_PROPERTY)).toBe('');
    } finally {
      restoreRect();
    }
  });

  test('leaves no own getBoundingClientRect on HTMLElement.prototype behind it', () => {
    // A leftover own property shadowed Table's Element.prototype stub when both files ran in one
    // process, and Table's container test hung until the hang guard.
    expect(Object.hasOwn(HTMLElement.prototype, 'getBoundingClientRect')).toBe(HAD_OWN_RECT);
  });

  test('publishes the keyboard inset while mounted', async () => {
    const { unmount } = render(DockedActionBar, { actions: textSnippet('buttons') });
    await waitUntil(() => rootProperty(KEYBOARD_INSET_PROPERTY) !== '');
    expect(rootProperty(KEYBOARD_INSET_PROPERTY)).toBe('0px');
    unmount();
    expect(rootProperty(KEYBOARD_INSET_PROPERTY)).toBe('');
  });
});

describe('docked-action-bar.css', () => {
  test('sticks to the bottom above the keyboard and clears the safe area (row 04u)', () => {
    expect(cssText).toMatch(/position:\s*sticky;/);
    expect(cssText).toMatch(/inset-block-end:\s*var\(--_cinder-keyboard-inset, 0px\);/);
    expect(cssText).toMatch(/env\(safe-area-inset-bottom\)/);
  });

  test('draws its controls compact on every pointer and width: only the hit area grows', () => {
    // Owner rule (2026-11-28 review): a phone control is drawn compact and only its hit area grows,
    // which Button's own pseudo-element does. The bar never raises a control's face.
    expect(cssText).not.toContain('--cinder-touch-target-min');
    expect(cssText).not.toMatch(/min-height/);
    expect(cssText).not.toMatch(/--cinder-(?:button|control)-height/);
  });

  test("insets its content by a GroupedList row's 16px text edge", () => {
    const rule = cssText.slice(cssText.indexOf('.cinder-docked-action-bar {'));
    const block = rule.slice(0, rule.indexOf('}'));
    expect(block.replaceAll(/\s+/g, ' ')).toContain('padding: var(--cinder-space-2-5) 0;');
    expect(cssText.replaceAll(/\s+/g, ' ')).toContain(
      '.cinder-docked-action-bar .cinder-docked-action-bar__status { padding-inline: var(--cinder-docked-action-bar-inline-inset, var(--cinder-space-4));',
    );
  });

  test('on a phone the strip keeps its 16px inset, so a bar in a bordered panel never touches the panel edge', () => {
    const flat = cssText.replaceAll(/\s+/g, ' ');
    expect(flat).not.toContain('(width < 640px)');
    expect(flat).not.toMatch(/inline-inset,\s*0px/);
  });

  test('docks to the bottom of a short page: the bar pushes itself down, with no fixed space above it (row 04u)', () => {
    const rule = cssText.slice(cssText.indexOf('.cinder-docked-action-bar {'));
    const block = rule.slice(0, rule.indexOf('}'));
    expect(block).toContain('margin-block-start: auto;');
  });

  test('is a flush strip with only a top border by default, and a raised card in the card variant (row 26p)', () => {
    const rule = cssText.slice(cssText.indexOf('.cinder-docked-action-bar {'));
    const block = rule.slice(0, rule.indexOf('}'));
    expect(block).toContain('border: 0;');
    expect(block).toContain(
      'border-block-start: var(--cinder-border-width) solid var(--cinder-border);',
    );
    expect(block).toContain('border-radius: 0;');
    expect(block).not.toContain('box-shadow');
    const cardStart = cssText.indexOf(".cinder-docked-action-bar[data-cinder-variant='card'] {");
    const card = cssText.slice(cardStart, cssText.indexOf('}', cardStart));
    expect(card).toContain('border: var(--cinder-border-width) solid var(--cinder-border);');
    expect(card).toContain('border-radius: var(--cinder-radius-lg);');
    expect(card).toContain('box-shadow:');
  });

  test('mutes the field of an off bar with the inset fill and muted text (row 56e)', () => {
    const start = cssText.indexOf('.cinder-docked-action-bar[data-cinder-off] .cinder-input');
    expect(start).toBeGreaterThan(-1);
    const block = cssText.slice(start, cssText.indexOf('}', start));
    expect(block).toContain('background: var(--cinder-surface-inset);');
    expect(block).toContain('color: var(--cinder-text-muted);');
  });

  test('a narrow bar wraps its actions instead of overflowing (row 56e)', () => {
    const narrow = cssText.slice(cssText.indexOf('@container (inline-size < 40rem)'));
    const actions = narrow.slice(narrow.indexOf('.cinder-docked-action-bar__actions {'));
    expect(actions.slice(0, actions.indexOf('}'))).toContain('flex-wrap: wrap;');
  });

  test('shades the content scrolled under a flush bar, and keeps an off field edge strong', () => {
    expect(cssText).toMatch(
      /\.cinder-docked-action-bar:not\(\[data-cinder-variant='card'\]\)::before \{[^}]*inset-block-end:\s*100%;[^}]*linear-gradient\(to top, var\(--cinder-docked-action-bar-shadow-color\)/s,
    );
    // The shade is hidden at rest and only a scroll timeline shows it, so a bar with nothing
    // scrolled under it draws no smudge.
    expect(cssText).toMatch(/not\(\[data-cinder-variant='card'\]\)::before \{[^}]*opacity:\s*0;/s);
    expect(cssText).toMatch(/animation-timeline:\s*scroll\(nearest block\)/);
    expect(cssText).toMatch(
      /\[data-cinder-off\] \.cinder-input\.cinder-input,[^{]*\{[^}]*border-color:\s*var\(--cinder-border-strong\)/s,
    );
  });

  test('is a container, and puts a narrow bar actions on their own shared row', () => {
    expect(cssText).toMatch(/container-type:\s*inline-size;/);
    // Below 40rem the content stacks above the actions (2026-11-28 review).
    expect(cssText).toMatch(/@container \(inline-size < 40rem\)/);
  });
});
