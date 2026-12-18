/// <reference lib="dom" />
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { render, cleanup, fireEvent, waitFor } = await import('@testing-library/svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

beforeEach(() => {
  document.body.replaceChildren();
});

const { default: Text } = await import('./text.svelte');
const { stubCutLayout } = await import('@lostgradient/foundation/_internal/cut-layout-stub.ts');
const { createRawSnippet } = await import('svelte');

const textCss = await Bun.file(new URL('./text.css', import.meta.url)).text();

function textSnippet(text: string) {
  return createRawSnippet(() => ({ render: () => `<span>${text}</span>` }));
}

describe('Text', () => {
  test.each([
    ['display', 'H1'],
    ['h1', 'H1'],
    ['h2', 'H2'],
    ['h3', 'H3'],
    ['h4', 'H4'],
    ['h5', 'H5'],
    ['caption', 'P'],
    ['body', 'P'],
    ['code', 'CODE'],
  ] as const)('variant %p renders a %p element', (variant, tagName) => {
    const { container } = render(Text, { variant, children: textSnippet('hello') });
    const root = container.querySelector('.cinder-text');

    expect(root?.tagName).toBe(tagName);
    expect(root?.getAttribute('data-cinder-variant')).toBe(variant);
    expect(root?.textContent).toContain('hello');
  });

  test('defaults to the body variant rendered as a paragraph', () => {
    const { container } = render(Text, { children: textSnippet('hello') });
    const root = container.querySelector('.cinder-text');

    expect(root?.tagName).toBe('P');
    expect(root?.getAttribute('data-cinder-variant')).toBe('body');
  });

  test('as overrides the element without changing the variant', () => {
    const { container } = render(Text, {
      variant: 'h1',
      as: 'span',
      children: textSnippet('hello'),
    });
    const root = container.querySelector('.cinder-text');

    expect(root?.tagName).toBe('SPAN');
    expect(root?.getAttribute('data-cinder-variant')).toBe('h1');
  });

  test('merges class and spreads rest props', () => {
    const { container } = render(Text, {
      class: 'custom',
      'data-testid': 'text',
      children: textSnippet('hello'),
    });
    const root = container.querySelector('[data-testid="text"]');

    expect(root?.classList.contains('cinder-text')).toBe(true);
    expect(root?.classList.contains('custom')).toBe(true);
  });

  test('takes its color from the container rather than a color token', () => {
    expect(textCss).toContain('color: currentColor;');
    expect(textCss).not.toMatch(/color:\s*var\(--cinder-text-(default|muted|subtle)/);
  });

  test('display sets 36px semibold text on the display tokens and h2 reads the heading tokens', () => {
    const display = textCss.match(/data-cinder-variant='display'\] \{[^}]*\}/)?.[0];
    expect(display).toContain('font-size: var(--cinder-text-display);');
    expect(display).toContain('font-weight: var(--cinder-font-semibold);');
    expect(display).toContain('letter-spacing: var(--cinder-tracking-display);');
    expect(display).toContain('line-height: var(--cinder-leading-tight);');
    const h2 = textCss.match(/data-cinder-variant='h2'\] \{[^}]*\}/)?.[0];
    // h2 was the 20px heading token; the Loupe audit decisions (2026-12-15) moved it to 24px so
    // every heading step is at least 2px from its neighbours. Weight and leading stay on the
    // heading tokens.
    expect(h2).toContain('font-size: var(--cinder-text-3xl);');
    expect(h2).toContain('font-weight: var(--cinder-font-heading);');
    expect(h2).toContain('line-height: var(--cinder-leading-heading);');
    expect(h2).toContain('letter-spacing: var(--cinder-tracking-tight);');
  });

  test('the code variant is monospace and inherits the size around it, with no em scaling', () => {
    const rule = textCss.match(/data-cinder-variant='code'\] \{[^}]*\}/)?.[0] ?? '';
    expect(rule).toContain('font-family: var(--cinder-font-mono);');
    expect(rule).toContain('font-size: inherit;');
    expect(rule).toContain('line-height: inherit;');
    expect(rule).not.toMatch(/\d(?:\.\d+)?em\b/);
    expect(rule).not.toMatch(/font-size:\s*(?:0\.|\d)/);
  });

  test('the code variant renders inline, keeps its text, and can be set inside a run of text', () => {
    const { container } = render(Text, {
      variant: 'caption',
      children: textSnippet('Acme audit'),
    });
    const caption = container.querySelector('.cinder-text');
    expect(caption?.tagName).toBe('P');

    const inner = render(Text, { variant: 'code', children: textSnippet('acme-audit:redact') });
    const code = inner.container.querySelector('code.cinder-text');
    expect(code?.textContent).toBe('acme-audit:redact');
    expect(code?.getAttribute('data-cinder-variant')).toBe('code');
  });

  test('resets wrapping and tracking on the base so `as` cannot change a variant look', () => {
    const base = textCss.match(/\.cinder-text \{[^}]*\}/)?.[0] ?? '';
    expect(base).toContain('letter-spacing: normal;');
    expect(base).toContain('text-wrap: wrap;');
    expect(base).toContain('overflow-wrap: break-word;');
    for (const heading of ['h1', 'h2', 'h3', 'h4', 'h5']) {
      const rule = textCss.match(
        new RegExp(`data-cinder-variant='${heading}'\\] \\{[^}]*\\}`),
      )?.[0];
      expect(rule).toContain('letter-spacing: var(--cinder-tracking-tight);');
      expect(rule).toContain('text-wrap: balance;');
    }
  });
});

describe('Text heading scale (Loupe audit decisions, 2026-12-15)', () => {
  // The font-size scale in px, from the foundation tokens (rem * 16).
  const sizes: Record<string, number> = {
    base: 14,
    lg: 16,
    xl: 18,
    '2xl': 20,
    '3xl': 24,
    '4xl': 30,
  };

  test('each heading step is at least 2px from its neighbours and the smallest is above body', () => {
    const headings = ['h1', 'h2', 'h3', 'h4', 'h5'].map((heading) => {
      const rule =
        textCss.match(new RegExp(`data-cinder-variant='${heading}'\\] \\{[^}]*\\}`))?.[0] ?? '';
      const token = rule.match(/font-size: var\(--cinder-text-([a-z0-9]+)\)/)?.[1] ?? '';
      return sizes[token] ?? Number.NaN;
    });
    expect(headings.every((size) => !Number.isNaN(size))).toBe(true);
    for (let index = 1; index < headings.length; index += 1) {
      expect(headings[index - 1]! - headings[index]!).toBeGreaterThanOrEqual(2);
    }
    expect(headings.at(-1)!).toBeGreaterThan(sizes['base']!);
  });
});

describe('Text measure', () => {
  test('is off by default, so no existing text takes a line length', () => {
    const { container } = render(Text, { children: textSnippet('prose') });
    const root = container.querySelector('.cinder-text') as HTMLElement;

    expect(root.hasAttribute('data-cinder-measure')).toBe(false);
  });

  test('holds a plain run, and a clamped one, to a readable line length the stylesheet sets', () => {
    const plain = render(Text, { measure: true, children: textSnippet('prose') });
    expect(
      (plain.container.querySelector('.cinder-text') as HTMLElement).hasAttribute(
        'data-cinder-measure',
      ),
    ).toBe(true);
    plain.unmount();

    const clamped = render(Text, { measure: true, clamp: 3, children: textSnippet('prose') });
    expect(
      (clamped.container.querySelector('.cinder-text') as HTMLElement).hasAttribute(
        'data-cinder-measure',
      ),
    ).toBe(true);
    expect(textCss).toMatch(/\.cinder-text\[data-cinder-measure\]\s*\{\s*max-inline-size: 70ch;/);
    // The default text sets no measure: the base rule carries none.
    const baseRule = /\.cinder-text \{([^}]*)\}/.exec(textCss)?.[1] ?? '';
    expect(baseRule).not.toContain('max-inline-size');
  });
});

describe('Text clamp', () => {
  const scrollHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight');
  const clientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');

  // happy-dom has no layout, so a test says how tall the run is and how tall its box is.
  function measure(heights: { scroll: number; client: number }) {
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
      configurable: true,
      get: () => heights.scroll,
    });
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get: () => heights.client,
    });
  }

  afterEach(() => {
    // happy-dom defines these on `Element.prototype`, so `HTMLElement.prototype` has no own
    // descriptor to put back: the stub is removed instead, or it leaks into every later file in
    // the worker (a Drawer or Modal body would then measure as scrolling).
    const prototype = HTMLElement.prototype as unknown as Record<string, unknown>;
    if (scrollHeight) Object.defineProperty(prototype, 'scrollHeight', scrollHeight);
    else delete prototype['scrollHeight'];
    if (clientHeight) Object.defineProperty(prototype, 'clientHeight', clientHeight);
    else delete prototype['clientHeight'];
  });

  test('holds the run to its lines through a custom property the stylesheet clamps with', () => {
    measure({ scroll: 100, client: 100 });
    const { container } = render(Text, { clamp: 5, children: textSnippet('long reply') });
    const root = container.querySelector('.cinder-text') as HTMLElement;

    expect(root.hasAttribute('data-cinder-clamp')).toBe(true);
    expect(root.style.getPropertyValue('--_cinder-text-lines')).toBe('5');
    expect(textCss).toMatch(
      /\[data-cinder-clamp\][^}]*-webkit-line-clamp: var\(--_cinder-text-lines\)/,
    );
  });

  test('offers Show more only while the run is cut off', () => {
    measure({ scroll: 100, client: 100 });
    const { container } = render(Text, { clamp: 5, children: textSnippet('short reply') });

    expect(container.querySelector('.cinder-text__toggle')).toBeNull();
  });

  test('opens the run in place and offers Show less', async () => {
    measure({ scroll: 140, client: 100 });
    const { container } = render(Text, { clamp: 5, children: textSnippet('long reply') });
    const root = container.querySelector('.cinder-text') as HTMLElement;
    const toggle = container.querySelector('.cinder-text__toggle') as HTMLButtonElement;

    expect(toggle.textContent?.trim()).toBe('Show more');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.getAttribute('aria-controls')).toBe(root.id);

    toggle.click();
    await Promise.resolve();
    await Promise.resolve();

    expect(root.hasAttribute('data-cinder-clamp')).toBe(false);
    expect(toggle.textContent?.trim()).toBe('Show less');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
  });

  test('keeps the toggle in the root element it controls, never inside the clamped run', () => {
    measure({ scroll: 140, client: 100 });
    const { container } = render(Text, { clamp: 2, children: textSnippet('long reply') });
    const root = container.querySelector('.cinder-text') as HTMLElement;

    expect(root.querySelector('button')).toBeNull();
  });

  test("puts the page's own action beside Show more, a space and a colour step apart", () => {
    measure({ scroll: 140, client: 100 });
    const { container } = render(Text, {
      clamp: 5,
      children: textSnippet('long reply'),
      actions: textSnippet('Show raw payloads'),
    });
    const footer = container.querySelector('.cinder-text__footer');

    expect(footer?.textContent?.replace(/\s+/g, ' ').trim()).toBe('Show more Show raw payloads');
    expect(footer?.querySelector('.cinder-text__toggle + .cinder-text__actions')).not.toBeNull();
    expect(textCss).toMatch(
      /\.cinder-text__toggle \+ \.cinder-text__actions\s*\{[^}]*font-weight:\s*var\(--cinder-font-normal\)/,
    );
    expect(textCss).toMatch(
      /\.cinder-text__toggle\s*\{[^}]*font-weight:\s*var\(--cinder-font-medium\)/,
    );
    // A clear step between two accent-coloured controls: the footer's gap is space 2, and the
    // action's margin tops it up to space 3, so the two do not read as one run of links.
    expect(textCss).toMatch(/\.cinder-text__footer\s*\{[^}]*gap:\s*var\(--cinder-space-2\)/);
    expect(textCss).toMatch(
      /\.cinder-text__toggle \+ \.cinder-text__actions\s*\{[^}]*margin-inline-start:\s*calc\(var\(--cinder-space-3\) - var\(--cinder-space-2\)\)/,
    );
    expect(textCss).not.toContain('.cinder-text__actions::before');
    expect(footer?.textContent).not.toContain(',');
    expect(footer?.textContent).not.toContain(String.fromCodePoint(0xb7));
  });

  test('shows the action alone when the run fits', () => {
    measure({ scroll: 100, client: 100 });
    const { container } = render(Text, {
      clamp: 5,
      children: textSnippet('short reply'),
      actions: textSnippet('Show raw payloads'),
    });

    expect(container.querySelector('.cinder-text__toggle')).toBeNull();
    expect(container.querySelector('.cinder-text__actions')?.textContent).toBe('Show raw payloads');
  });

  test('starts open when expanded is set', () => {
    measure({ scroll: 140, client: 140 });
    const { container } = render(Text, {
      clamp: 5,
      expanded: true,
      children: textSnippet('long reply'),
    });

    expect(container.querySelector('.cinder-text')?.hasAttribute('data-cinder-clamp')).toBe(false);
    expect(container.querySelector('.cinder-text__toggle')?.textContent?.trim()).toBe('Show less');
  });

  test.each([0, -2, Number.NaN])('treats clamp %p as no clamp', (clamp) => {
    const { container } = render(Text, { clamp, children: textSnippet('plain') });

    expect(container.querySelector('[data-cinder-clamp]')).toBeNull();
    expect(container.querySelector('.cinder-text__footer')).toBeNull();
  });
});

describe('Text middle truncation', () => {
  const identifier = 'payments-worker-eu-west-1b-7f3a9c2e-4d81-4b06-a9e2-1c5d0f7b3a68';

  test('splits the text so the last four characters always show', () => {
    const { container } = render(Text, { truncate: 'middle', text: identifier });
    const root = container.querySelector('.cinder-text') as HTMLElement;

    expect(root.querySelector('.cinder-text__tail')?.textContent).toBe('3a68');
    expect(root.querySelector('.cinder-text__head')?.textContent).toBe(identifier.slice(0, -4));
    expect(root.textContent).toBe(identifier);
    expect(root.getAttribute('data-cinder-truncate')).toBe('middle');
  });

  test('carries the full text as a Cinder tooltip unless the page sets one', async () => {
    const { container } = render(Text, { truncate: 'middle', text: identifier });
    const root = container.querySelector('.cinder-text') as HTMLElement;

    // Not a native `title`: that is unreachable by keyboard and touch.
    expect(root.hasAttribute('title')).toBe(false);
    expect(root.getAttribute('tabindex')).toBe('0');
    await fireEvent.focus(root);
    await waitFor(() =>
      expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(identifier),
    );

    cleanup();
    const custom = render(Text, { truncate: 'middle', text: identifier, title: 'Worker id' });
    const customRoot = custom.container.querySelector('.cinder-text') as HTMLElement;
    expect(customRoot.hasAttribute('title')).toBe(false);
    await fireEvent.focus(customRoot);
    await waitFor(() =>
      expect(document.querySelector('[role="tooltip"]')?.textContent).toBe('Worker id'),
    );
  });

  test('keeps a longer tail when asked and never splits a surrogate pair', () => {
    const { container } = render(Text, {
      truncate: 'middle',
      text: 'run-\u{1F600}\u{1F600}-end',
      tailLength: 5,
    });

    expect(container.querySelector('.cinder-text__tail')?.textContent).toBe('\u{1F600}-end');
  });

  test('a tail longer than the text leaves nothing to cut', () => {
    const { container } = render(Text, { truncate: 'middle', text: 'abc', tailLength: 10 });

    expect(container.querySelector('.cinder-text__head')).toBeNull();
    expect(container.querySelector('.cinder-text__tail')?.textContent).toBe('abc');
  });

  test('a value shorter than the tail renders once, with no tab stop and no tooltip', () => {
    const { container } = render(Text, { truncate: 'middle', text: 'abc' });
    const root = container.querySelector('.cinder-text') as HTMLElement;

    expect(container.textContent?.trim()).toBe('abc');
    expect(root.hasAttribute('tabindex')).toBe(false);
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
  });

  test('the head gives way with an ellipsis while the tail never shrinks', () => {
    expect(textCss).toMatch(/\.cinder-text__head \{[^}]*text-overflow: ellipsis;/);
    expect(textCss).toMatch(/\.cinder-text__tail \{[^}]*flex: none;/);
  });
});

describe('Text middle truncation fit', () => {
  const identifier = 'payments-worker-eu-west-1b-7f3a9c2e-4d81-4b06-a9e2-1c5d0f7b3a68';
  const prototype = HTMLElement.prototype as unknown as Record<string, unknown>;
  const names = ['clientWidth', 'scrollWidth', 'getBoundingClientRect'] as const;
  const originals = new Map<string, PropertyDescriptor | undefined>();

  beforeEach(() => {
    for (const name of names) {
      originals.set(name, Object.getOwnPropertyDescriptor(prototype, name));
    }
  });

  afterEach(() => {
    for (const name of names) {
      const original = originals.get(name);
      if (original === undefined) delete prototype[name];
      else Object.defineProperty(prototype, name, original);
    }
  });

  /** A layout where the head's box is `box` pixels wide, its text is wider, and a character is 10px. */
  function stubLayout(box: number): void {
    const isHead = (element: HTMLElement): boolean =>
      element.classList.contains('cinder-text__head');
    Object.defineProperty(prototype, 'clientWidth', {
      configurable: true,
      get(this: HTMLElement) {
        return isHead(this) ? box : 0;
      },
    });
    Object.defineProperty(prototype, 'scrollWidth', {
      configurable: true,
      get(this: HTMLElement) {
        return isHead(this) ? 600 : 0;
      },
    });
    Object.defineProperty(prototype, 'getBoundingClientRect', {
      configurable: true,
      value(this: HTMLElement) {
        return { width: Array.from(this.textContent ?? '').length * 10 };
      },
    });
  }

  test('sizes the head to the longest cut that fits, so the ellipsis sits against the tail', () => {
    stubLayout(155);
    const { container } = render(Text, { truncate: 'middle', text: identifier });
    const head = container.querySelector('.cinder-text__head') as HTMLElement;

    // 155px holds fifteen characters: fourteen of the head and the ellipsis, plus a pixel of room.
    expect(head.style.inlineSize).toBe('151px');
    expect(head.textContent).toBe(identifier.slice(0, -4));
    expect(container.querySelector('.cinder-text')?.querySelector('span[aria-hidden]')).toBeNull();
  });

  test('leaves the head alone when it fits whole', () => {
    stubLayout(155);
    Object.defineProperty(prototype, 'scrollWidth', { configurable: true, value: 100 });
    const { container } = render(Text, { truncate: 'middle', text: identifier });

    expect((container.querySelector('.cinder-text__head') as HTMLElement).style.inlineSize).toBe(
      '',
    );
  });
});

describe('Text truncate="end"', () => {
  const longName = `responsive-model-${'m'.repeat(300)}`;
  let restoreLayout: () => void = () => {};
  beforeEach(() => {
    restoreLayout = stubCutLayout(true);
  });
  afterEach(() => restoreLayout());

  test('a value that is not cut has no tab stop and no tooltip', async () => {
    restoreLayout();
    restoreLayout = stubCutLayout(false);
    const { container } = render(Text, { truncate: 'end', text: 'short' });
    const root = container.querySelector('.cinder-text') as HTMLElement;
    expect(root.hasAttribute('tabindex')).toBe(false);
    await fireEvent.focus(root);
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
    expect(root.hasAttribute('aria-describedby')).toBe(false);
  });

  test('a value cut after it was measured whole takes the tab stop and the tooltip', async () => {
    restoreLayout();
    restoreLayout = stubCutLayout(false);
    const { container, rerender } = render(Text, { truncate: 'end', text: 'short' });
    const root = container.querySelector('.cinder-text') as HTMLElement;
    expect(root.hasAttribute('tabindex')).toBe(false);
    restoreLayout();
    restoreLayout = stubCutLayout(true);
    await rerender({ truncate: 'end', text: longName });
    await waitFor(() => expect(root.getAttribute('tabindex')).toBe('0'));
    await fireEvent.focus(root);
    await waitFor(() =>
      expect(document.querySelector('[role="tooltip"]')?.textContent?.trim()).toBe(longName),
    );
  });

  test('renders the whole text on one cut line, focusable, with no native title', async () => {
    const { container } = render(Text, { as: 'span', truncate: 'end', text: longName });
    const root = container.querySelector('.cinder-text');
    expect(root?.tagName).toBe('SPAN');
    expect(root?.getAttribute('data-cinder-truncate')).toBe('end');
    expect(root?.textContent).toBe(longName);
    expect(root?.hasAttribute('title')).toBe(false);
    await waitFor(() => expect(root?.getAttribute('tabindex')).toBe('0'));
  });

  test('opens the whole text in a tooltip on keyboard focus, or the title the caller set', async () => {
    const { container } = render(Text, { truncate: 'end', text: longName });
    const root = container.querySelector('.cinder-text') as HTMLElement;
    await fireEvent.focus(root);
    await waitFor(() =>
      expect(document.querySelector('[role="tooltip"]')?.textContent?.trim()).toBe(longName),
    );
    expect(root.getAttribute('aria-describedby')).toBe(
      document.querySelector('[role="tooltip"]')?.id ?? '',
    );

    cleanup();
    const custom = render(Text, { truncate: 'end', text: longName, title: 'Model' });
    const customRoot = custom.container.querySelector('.cinder-text') as HTMLElement;
    expect(customRoot.hasAttribute('title')).toBe(false);
    await fireEvent.focus(customRoot);
    await waitFor(() =>
      expect(document.querySelector('[role="tooltip"]')?.textContent?.trim()).toBe('Model'),
    );
  });

  test('is reachable by focus inside a link', async () => {
    const link = document.createElement('a');
    link.href = '#run';
    document.body.append(link);
    render(Text, { target: link, props: { truncate: 'end', text: longName } });
    const root = link.querySelector('.cinder-text') as HTMLElement;
    await fireEvent.focus(root);
    await waitFor(() =>
      expect(document.querySelector('[role="tooltip"]')?.textContent?.trim()).toBe(longName),
    );
  });

  test('inside a Tooltip the text is its trigger: one hover text, no title', async () => {
    const { default: Fixture } = await import('./text-in-tooltip.fixture.svelte');
    const { container } = render(Fixture, { text: longName });
    const root = container.querySelector('.cinder-text') as HTMLElement;
    expect(root.hasAttribute('title')).toBe(false);
    await fireEvent.focus(root);
    await waitFor(() => expect(document.querySelectorAll('[role="tooltip"]')).toHaveLength(1));
    expect(document.querySelector('[role="tooltip"]')?.textContent?.trim()).toBe('Outer hint');
  });

  test('ends the line with an ellipsis in the typography of what holds it', () => {
    expect(textCss).toMatch(
      /\.cinder-text\[data-cinder-truncate='end'\]\s*\{[^}]*font:\s*inherit;[^}]*text-overflow:\s*ellipsis;[^}]*white-space:\s*nowrap;/,
    );
  });
});

describe('Text Show more hit area', () => {
  // Layout cannot run here, so the stylesheet is pinned: the 24px minimum applies to every pointer.
  test('the toggle reaches a 24px target with a fine pointer and 44px with a coarse one', async () => {
    const css = await Bun.file(new URL('./text.css', import.meta.url)).text();
    expect(css).toMatch(
      /\.cinder-text__toggle \{\s*--_cinder-text-toggle-target: var\(--_cinder-compact-control-height\);\s*position: relative;/,
    );
    expect(css).toMatch(
      /\.cinder-text__toggle::before \{[^}]*inset-block: min\(0px, calc\(\(100% - var\(--_cinder-text-toggle-target\)\) \/ 2\)\);/,
    );
    expect(css).toMatch(
      /@media \(any-pointer: coarse\) \{\s*\.cinder-text__toggle \{\s*--_cinder-text-toggle-target: var\(--cinder-touch-target-min\);/,
    );
  });
});

describe('Text toggle press feedback', () => {
  test('the Show more toggle answers a press with a darker label', () => {
    expect(textCss).toMatch(
      /\.cinder-text__toggle:active \{\s*color: var\(--cinder-accent-text-hover\);/,
    );
  });
});

// Loupe audit round three: the focus ring of a truncated run hugged its first and last glyph, and
// the Link in the actions slot overran its span by the 2px it pulls back out for its own ring.
describe('Text ring room', () => {
  test('a truncated run keeps ring room in its own padding, pulled back out by a negative margin', () => {
    expect(textCss).toMatch(
      /\.cinder-text\[data-cinder-truncate\] \{\s*padding-inline: var\(--cinder-space-1\);\s*margin-inline: calc\(-1 \* var\(--cinder-space-1\)\);/,
    );
    expect(textCss).toContain('max-inline-size: calc(100% + 2 * var(--cinder-space-1));');
  });

  test('the actions span holds the ring room its Link pulls out', () => {
    expect(textCss).toMatch(
      /\.cinder-text__actions \{\s*min-inline-size: 0;\s*\/\*.*?\*\/\s*padding-inline-end: var\(--cinder-space-1\);/s,
    );
  });

  test('the Show more toggle changes colour on hover, not only its underline', () => {
    expect(textCss).toMatch(
      /\.cinder-text__toggle:hover \{\s*color: var\(--cinder-accent-text-hover\);/,
    );
  });
});
