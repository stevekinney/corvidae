import {
  atRuleDeclarationsFor,
  declarationsFor,
} from '@lostgradient/component-tooling/test/css.ts';
import { setupHappyDom } from '@lostgradient/testing';
import { afterEach, describe, expect, mock, test } from 'bun:test';
setupHappyDom();
const { cleanup, fireEvent, render } = await import('@testing-library/svelte');
const { default: Button } = await import('./button.svelte');
afterEach(cleanup);

describe('Button shortcut', () => {
  test('renders the hint inside the button, aria-hidden, keeping the label as the name', () => {
    const { getByRole } = render(Button, { props: { label: 'Save', shortcut: ['Ctrl', 'S'] } });
    const button = getByRole('button', { name: 'Save' });
    const hint = button.querySelector('.cinder-button__shortcut');
    expect(hint).not.toBeNull();
    expect(hint?.getAttribute('aria-hidden')).toBe('true');
    expect(hint?.querySelectorAll('kbd').length).toBe(2);
  });

  test('accepts a single key string', () => {
    const { container } = render(Button, { props: { label: 'New', shortcut: 'N' } });
    expect(container.querySelectorAll('.cinder-button kbd').length).toBe(1);
  });
});

describe('Button rendering', () => {
  test('renders a <button> when no href is provided', () => {
    const { container } = render(Button, { props: { label: 'click me' } });
    expect(container.querySelector('button')).not.toBeNull();
    expect(container.querySelector('a')).toBeNull();
  });

  test('renders an <a> when href is provided', () => {
    const { container } = render(Button, { props: { href: '/target', label: 'go' } });
    expect(container.querySelector('a')).not.toBeNull();
    expect(container.querySelector('button')).toBeNull();
  });

  test('a standalone Button (no ButtonGroup ancestor) does not carry the group styling-contract attribute (COR-459)', () => {
    const { container } = render(Button, { props: { label: 'click me' } });
    expect(container.querySelector('button')?.hasAttribute('data-cinder-button-group-item')).toBe(
      false,
    );
  });

  test('button applies variant + size as data attributes', () => {
    const { container } = render(Button, {
      props: { label: 'tag', variant: 'danger', size: 'lg' },
    });
    const button = container.querySelector('button');
    expect(button?.classList.contains('button-variant-danger')).toBe(true);
    expect(button?.classList.contains('button-size-large')).toBe(true);
    expect(button?.hasAttribute('data-cinder-size')).toBe(false);
    expect(button?.hasAttribute('data-cinder-variant')).toBe(false);
  });

  test('exposes the compact painted control and its touch target for visual harnesses', () => {
    const { container } = render(Button, { props: { label: 'Save', size: 'sm' } });
    const button = container.querySelector('button');
    expect(button?.getAttribute('data-cinder-hit-target')).toBe('44');
  });

  test.each([
    [undefined, false],
    [false, false],
    [true, true],
  ] as const)('exposes the touch face when touchFace is %s', (touchFace, expected) => {
    const props = touchFace === undefined ? { label: 'Read' } : { label: 'Read', touchFace };
    const { getByRole } = render(Button, { props });
    expect(getByRole('button', { name: 'Read' }).hasAttribute('data-cinder-touch-face')).toBe(
      expected,
    );
  });

  test('sets the opted-in face dimensions only in the coarse-pointer rule', async () => {
    const css = await Bun.file(new URL('./button.css', import.meta.url)).text();
    const selector = ".cinder-button[data-cinder-hit-target='44'][data-cinder-touch-face]";
    const declarations = declarationsFor(css, selector);
    // 44px at least, and a taller height the page set holds.
    expect(declarations.get('min-block-size')).toBe(
      'max(var(--cinder-touch-target-min), var(--_cinder-button-height))',
    );
    expect(declarations.get('min-inline-size')).toBe('var(--cinder-touch-target-min)');
    expect(atRuleDeclarationsFor(css, 'media', '(any-pointer: coarse)', selector)).toEqual(
      declarations,
    );
  });

  test('supports the ghost-danger variant', () => {
    const { container } = render(Button, {
      props: { label: 'Remove', variant: 'ghost-danger' },
    });

    expect(
      container.querySelector('button')?.classList.contains('button-variant-ghost-danger'),
    ).toBe(true);
  });

  test('supports the ghost-accent variant', () => {
    const { container } = render(Button, {
      props: { label: 'Undo', variant: 'ghost-accent' },
    });

    expect(
      container.querySelector('button')?.classList.contains('button-variant-ghost-accent'),
    ).toBe(true);
  });

  test('loading button is aria-busy, not unavailable, and stays focusable', () => {
    const { container } = render(Button, { props: { label: 'sending', loading: true } });
    const button = container.querySelector('button');
    expect(button?.hasAttribute('disabled')).toBe(false);
    expect(button?.getAttribute('aria-busy')).toBe('true');
    // Unavailable would need a visible reason on a form's submit button (Loupe UI-097, COR-3506).
    expect(button?.hasAttribute('aria-disabled')).toBe(false);
    expect(button?.getAttribute('data-cinder-loading')).toBe('');
  });

  test('reactively forwards popover trigger ARIA to the native button', async () => {
    const { container, rerender } = render(Button, {
      props: {
        label: 'Toggle',
        'aria-controls': 'panel-a',
        'aria-expanded': 'true',
        'aria-haspopup': 'dialog',
      },
    });
    const button = container.querySelector('button');

    expect(button?.getAttribute('aria-controls')).toBe('panel-a');
    expect(button?.getAttribute('aria-expanded')).toBe('true');
    expect(button?.getAttribute('aria-haspopup')).toBe('dialog');
    await rerender({
      label: 'Toggle',
      'aria-controls': undefined,
      'aria-expanded': 'false',
      'aria-haspopup': 'menu',
    });
    expect(button?.hasAttribute('aria-controls')).toBe(false);
    expect(button?.getAttribute('aria-expanded')).toBe('false');
    expect(button?.getAttribute('aria-haspopup')).toBe('menu');
  });

  test('loading link removes href and is un-tab-reachable', () => {
    const { container } = render(Button, {
      props: { href: '/target', label: 'go', loading: true },
    });
    const anchor = container.querySelector('a');
    expect(anchor?.hasAttribute('href')).toBe(false);
    expect(anchor?.getAttribute('tabindex')).toBe('-1');
    expect(anchor?.getAttribute('aria-disabled')).toBe('true');
    expect(anchor?.getAttribute('aria-busy')).toBe('true');
  });

  test('loading link does NOT invoke consumer onclick', () => {
    let invocationCount = 0;
    const { container } = render(Button, {
      props: {
        href: '/target',
        label: 'go',
        loading: true,
        onclick: () => {
          invocationCount += 1;
        },
      },
    });
    const anchor = container.querySelector('a');
    anchor?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(invocationCount).toBe(0);
  });

  test('non-loading link DOES invoke consumer onclick', () => {
    let invocationCount = 0;
    const { container } = render(Button, {
      props: {
        href: '/target',
        label: 'go',
        onclick: () => {
          invocationCount += 1;
        },
      },
    });
    const anchor = container.querySelector('a');
    anchor?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(invocationCount).toBe(1);
  });

  test('consumer-provided aria-disabled survives when not loading', () => {
    const { container } = render(Button, {
      props: { label: 'x', 'aria-disabled': 'true' },
    });
    const button = container.querySelector('button');
    // Consumer set aria-disabled='true' manually; not loading, so we preserve it.
    expect(button?.getAttribute('aria-disabled')).toBe('true');
  });

  test('consumer class name merges with .cinder-button', () => {
    const { container } = render(Button, {
      props: { label: 'x', class: 'my-extra-class' },
    });
    const classAttr = container.querySelector('button')?.getAttribute('class') ?? '';
    expect(classAttr).toContain('cinder-button');
    expect(classAttr).toContain('my-extra-class');
  });

  test('rest attributes forward to rendered <button> elements', () => {
    const { container } = render(Button, {
      props: { label: 'Save', 'data-testid': 'button-rest-target' },
    });
    const button = container.querySelector('button');
    expect(button?.getAttribute('data-testid')).toBe('button-rest-target');
  });

  test('rest attributes forward to rendered <a> elements', () => {
    const { container } = render(Button, {
      props: { href: '/target', label: 'Open', 'data-testid': 'link-rest-target' },
    });
    const anchor = container.querySelector('a');
    expect(anchor?.getAttribute('data-testid')).toBe('link-rest-target');
  });
});

describe('Button variants — new additions', () => {
  test('soft variant applies the soft modifier class', () => {
    const { container } = render(Button, { props: { label: 'Soft', variant: 'soft' } });
    expect(container.querySelector('button')?.classList.contains('button-variant-soft')).toBe(true);
  });

  test('soft-danger variant applies the soft-danger modifier class', () => {
    const { container } = render(Button, {
      props: { label: 'Delete', variant: 'soft-danger' },
    });
    expect(
      container.querySelector('button')?.classList.contains('button-variant-soft-danger'),
    ).toBe(true);
  });
});

describe('Button loading state', () => {
  test('loading + label: label text remains in DOM', () => {
    const { getByText } = render(Button, { props: { label: 'Saving', loading: true } });
    // Label must remain in the DOM as the accessible name throughout loading.
    expect(getByText('Saving')).not.toBeNull();
  });

  test('loading + label: no DOM spinner node (spinner is a CSS pseudo-element)', () => {
    const { container } = render(Button, { props: { label: 'Saving', loading: true } });
    expect(container.querySelector('[role="status"]')).toBeNull();
    expect(container.querySelector('.cinder-spinner')).toBeNull();
  });

  test('a loading button keeps focus and ignores a second press', async () => {
    const onclick = mock(() => {});
    const { container, rerender } = render(Button, { props: { label: 'Save', onclick } });
    const button = container.querySelector('button')!;
    button.focus();
    await rerender({ label: 'Save', onclick, loading: true });
    expect(document.activeElement).toBe(button);
    await fireEvent.click(button);
    await fireEvent.click(button);
    expect(onclick).not.toHaveBeenCalled();
  });

  test('loadingStatus is a polite status beside the button, filled only while loading', async () => {
    const { container, rerender } = render(Button, {
      props: { label: 'Save', loadingStatus: 'Saving…' },
    });
    const status = container.querySelector('[role="status"]')!;
    expect(status.getAttribute('aria-live')).toBe('polite');
    // The node is mounted before it has text, so the announcement is not lost.
    expect(status.textContent).toBe('');
    // It sits outside the button: it must not become part of the button's accessible name.
    expect(container.querySelector('button')!.contains(status)).toBe(false);
    await rerender({ label: 'Save', loadingStatus: 'Saving…', loading: true });
    expect(container.querySelector('[role="status"]')!.textContent).toBe('Saving…');
    await rerender({ label: 'Save', loadingStatus: 'Saving…', loading: false });
    expect(container.querySelector('[role="status"]')!.textContent).toBe('');
  });

  test('no status node is rendered without loadingStatus', () => {
    const { container } = render(Button, { props: { label: 'Save', loading: true } });
    expect(container.querySelector('[data-cinder-button-status]')).toBeNull();
  });

  test('loading pins the width the button had at rest, and releases it afterwards', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
      configurable: true,
      get: () => 96,
    });
    try {
      const { container, rerender } = render(Button, { props: { label: 'Save' } });
      expect(container.querySelector('button')!.style.inlineSize).toBe('');
      await rerender({ label: 'Save', loading: true });
      expect(container.querySelector('button')!.style.inlineSize).toBe('96px');
      await rerender({ label: 'Save', loading: false });
      expect(container.querySelector('button')!.style.inlineSize).toBe('');
    } finally {
      if (descriptor) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', descriptor);
      else delete (HTMLElement.prototype as { offsetWidth?: number }).offsetWidth;
    }
  });

  /**
   * A layout engine's width reads, which happy-dom has none of: the computed `width` a browser
   * prints (three decimals), and the rounded `offsetWidth`. `computed` returns the printed width,
   * or undefined for an engine that prints none.
   */
  function withWidths(
    reads: { offset: number; computed: (element: Element) => string | undefined },
    run: () => Promise<void>,
  ) {
    const offsetDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
    const originalComputed = globalThis.getComputedStyle;
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
      configurable: true,
      get: () => reads.offset,
    });
    globalThis.getComputedStyle = ((element: Element) => ({
      width: reads.computed(element) ?? '',
    })) as typeof getComputedStyle;
    return run().finally(() => {
      globalThis.getComputedStyle = originalComputed;
      if (offsetDescriptor) {
        Object.defineProperty(HTMLElement.prototype, 'offsetWidth', offsetDescriptor);
      } else delete (HTMLElement.prototype as { offsetWidth?: number }).offsetWidth;
    });
  }

  async function pinOf(label: string): Promise<string> {
    const { container, rerender } = render(Button, { props: { label } });
    await rerender({ label, loading: true });
    return container.querySelector('button')!.style.inlineSize;
  }

  test('the pin keeps the fractional width, so the label never loses a fraction of a pixel to an ellipsis', async () => {
    // "Save changes" is 82.40625px of words in a 116.40625px button. `offsetWidth` says 116, and a
    // pin that short made the label box 0.4px narrower than its words, so `text-overflow:
    // ellipsis` drew "Save chang…". The browser prints the computed width as 116.406px, which
    // rounds up to the 1/64px layout unit the pin is made of.
    await withWidths({ offset: 116, computed: () => '116.406px' }, async () => {
      expect(await pinOf('Save changes')).toBe('116.40625px');
    });
    await withWidths({ offset: 64, computed: () => '63.64px' }, async () => {
      expect(Number.parseFloat(await pinOf('Save'))).toBeGreaterThanOrEqual(63.64);
    });
  });

  test('a whole computed width is pinned as it is, and an engine without one pins offsetWidth', async () => {
    await withWidths({ offset: 96, computed: () => '96px' }, async () => {
      expect(await pinOf('Save')).toBe('96px');
    });
    await withWidths({ offset: 96, computed: () => undefined }, async () => {
      expect(await pinOf('Save')).toBe('96px');
    });
  });

  /** A computed width that is the pin while one is set, and the words' own width when none is. */
  function withNaturalWidths(natural: (text: string) => number, run: () => Promise<void>) {
    return withWidths(
      {
        offset: 0,
        computed: (element) =>
          `${
            (element as HTMLElement).style.inlineSize
              ? Number.parseFloat((element as HTMLElement).style.inlineSize)
              : natural(element.textContent ?? '')
          }px`,
      },
      run,
    );
  }

  test('longer words that come with loading let the width go, so they never spill', async () => {
    await withNaturalWidths(
      (text) => (text.includes('Creating') ? 100 : 64),
      async () => {
        const { container, rerender } = render(Button, { props: { label: 'Create' } });
        await rerender({ label: 'Creating…', loading: true });
        expect(container.querySelector('button')!.style.inlineSize).toBe('');
        await rerender({ label: 'Create', loading: false });
        await rerender({ label: 'Create', loading: true });
        expect(container.querySelector('button')!.style.inlineSize).toBe('64px');
      },
    );
  });

  test('shorter words that come with loading keep the pinned width', async () => {
    await withNaturalWidths(
      (text) => (text.includes('Testing') ? 94 : 121),
      async () => {
        const { container, rerender } = render(Button, { props: { label: 'Test connection' } });
        await rerender({ label: 'Testing…', loading: true });
        expect(container.querySelector('button')!.style.inlineSize).toBe('121px');
      },
    );
  });

  test('a full-width loading button does not pin a width', async () => {
    const { container, rerender } = render(Button, { props: { label: 'Save', fullWidth: true } });
    await rerender({ label: 'Save', fullWidth: true, loading: true });
    expect(container.querySelector('button')!.style.inlineSize).toBe('');
  });

  test('a button that grows while it loads holds no width, and says so for its styles', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
      configurable: true,
      get: () => 96,
    });
    try {
      const { container, rerender } = render(Button, {
        props: { label: 'Continue', loadingWidth: 'grow' },
      });
      await rerender({ label: 'Continue', loadingWidth: 'grow', loading: true });
      const button = container.querySelector('button')!;
      expect(button.style.inlineSize).toBe('');
      expect(button.hasAttribute('data-cinder-loading-grows')).toBe(true);
      expect(button.getAttribute('aria-busy')).toBe('true');
      await rerender({ label: 'Continue', loadingWidth: 'grow', loading: false });
      expect(button.hasAttribute('data-cinder-loading-grows')).toBe(false);
      // The default still holds the width it had at rest.
      await rerender({ label: 'Continue', loadingWidth: 'hold', loading: true });
      expect(button.style.inlineSize).toBe('96px');
      expect(button.hasAttribute('data-cinder-loading-grows')).toBe(false);
    } finally {
      if (descriptor) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', descriptor);
      else delete (HTMLElement.prototype as { offsetWidth?: number }).offsetWidth;
    }
  });
});

describe('Button inert (aria-disabled) state', () => {
  test('an aria-disabled button stays focusable and does not run onclick', async () => {
    const onclick = mock(() => {});
    const { container } = render(Button, {
      props: { label: 'New chat', 'aria-disabled': 'true', onclick },
    });
    const button = container.querySelector('button')!;
    expect(button.hasAttribute('disabled')).toBe(false);
    button.focus();
    expect(document.activeElement).toBe(button);
    await fireEvent.click(button);
    expect(onclick).not.toHaveBeenCalled();
  });

  test('aria-disabled="false" still runs onclick', async () => {
    const onclick = mock(() => {});
    const { container } = render(Button, {
      props: { label: 'New chat', 'aria-disabled': 'false', onclick },
    });
    await fireEvent.click(container.querySelector('button')!);
    expect(onclick).toHaveBeenCalledTimes(1);
  });

  test('an aria-disabled link does not navigate or run onclick', async () => {
    const onclick = mock(() => {});
    const { container } = render(Button, {
      props: { label: 'Go', href: '/x', 'aria-disabled': 'true', onclick },
    });
    const event = new MouseEvent('click', { bubbles: true, cancelable: true });
    container.querySelector('a')!.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(onclick).not.toHaveBeenCalled();
  });

  test('a consumer aria-disabled link drops its href but stays a focusable link', () => {
    const { container } = render(Button, {
      props: { label: 'Go', href: '/x', 'aria-disabled': 'true' },
    });
    const anchor = container.querySelector('a')!;
    expect(anchor.hasAttribute('href')).toBe(false);
    expect(anchor.getAttribute('role')).toBe('link');
    expect(anchor.getAttribute('tabindex')).toBe('0');
    expect(anchor.getAttribute('aria-disabled')).toBe('true');
  });
});

describe('Button ghost-danger disabled state', () => {
  test('ghost-danger disabled button preserves data attributes', () => {
    const { container } = render(Button, {
      props: { label: 'Delete', variant: 'ghost-danger', 'aria-disabled': 'true' },
    });
    const button = container.querySelector('button');
    expect(button?.classList.contains('button-variant-ghost-danger')).toBe(true);
    expect(button?.getAttribute('aria-disabled')).toBe('true');
  });
});
