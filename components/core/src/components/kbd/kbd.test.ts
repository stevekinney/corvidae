/// <reference lib="dom" />
import { describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { render } = await import('@testing-library/svelte');
const { createRawSnippet } = await import('svelte');
const { default: Kbd } = await import('./kbd.svelte');

const kbdCss = await Bun.file(new URL('./kbd.css', import.meta.url)).text();

function snippet(text: string) {
  return createRawSnippet(() => ({ render: () => `<span>${text}</span>` }));
}

describe('Kbd', () => {
  test('renders a <kbd> element', () => {
    const { container } = render(Kbd, { children: snippet('Cmd') });
    expect(container.querySelector('kbd')).not.toBeNull();
  });

  test('applies the cinder-kbd class', () => {
    const { container } = render(Kbd, { children: snippet('K') });
    expect(container.querySelector('.cinder-kbd')).not.toBeNull();
  });

  test('class prop merges with cinder-kbd', () => {
    const { container } = render(Kbd, { class: 'mono', children: snippet('K') });
    const el = container.querySelector('kbd');
    expect(el?.classList.contains('cinder-kbd')).toBe(true);
    expect(el?.classList.contains('mono')).toBe(true);
  });

  test('rest props (e.g. data-testid) are spread onto the element', () => {
    const { container } = render(Kbd, {
      'data-testid': 'shortcut',
      children: snippet('K'),
    });
    expect(container.querySelector('[data-testid="shortcut"]')).not.toBeNull();
  });

  test('renders label content without a children snippet', () => {
    const { container } = render(Kbd, { label: 'Esc' });
    expect(container.querySelector('kbd')?.textContent).toBe('Esc');
  });

  test('applies size as a data attribute', () => {
    const { container } = render(Kbd, { label: 'K', size: 'sm' });
    expect(container.querySelector('kbd')?.getAttribute('data-cinder-size')).toBe('sm');
  });

  test('uses the sans font token for readable shortcut labels', () => {
    expect(kbdCss).toContain('font-family: var(--cinder-font-sans);');
    expect(kbdCss).not.toContain('font-family: var(--cinder-font-mono);');
  });
});

describe('Kbd text floor', () => {
  test('both sizes keep the 12px key text outside a Button, and the box is what differs', async () => {
    const source = await Bun.file(new URL('./kbd.css', import.meta.url)).text();
    const css = source.replace(/\s+/g, ' ');
    expect(css).toMatch(/\.cinder-kbd \{[^}]*font-size: var\(--cinder-text-xs\);/);
    expect(css).toMatch(
      /\.cinder-kbd\[data-cinder-size='sm'\] \{[^}]*min-block-size: 1\.25rem;[^}]*font-size: var\(--cinder-text-xs\);/,
    );
    expect(css).toMatch(
      /\.cinder-kbd\[data-cinder-size='md'\] \{[^}]*min-block-size: 1\.5rem;[^}]*font-size: var\(--cinder-text-xs\);/,
    );
    // The chip inside a Button keeps the quiet 2xs type.
    expect(css).toMatch(
      /\.cinder-button \.cinder-kbd, \.cinder-button \.cinder-kbd\[data-cinder-size\] \{[^}]*font-size: var\(--cinder-text-2xs\);/,
    );
  });
});

describe('Kbd spokenLabel', () => {
  test('a symbol key hides its glyph from assistive technology and speaks the words instead', () => {
    const { container } = render(Kbd, { label: '⌘', spokenLabel: 'Command' });
    const key = container.querySelector('kbd');
    expect(key?.querySelector('[aria-hidden="true"]')?.textContent).toBe('⌘');
    expect(key?.querySelector('.cinder-sr-only')?.textContent).toBe('Command');
  });

  test('without a spoken label the key is its label and nothing else', () => {
    const { container } = render(Kbd, { label: 'Esc' });
    const key = container.querySelector('kbd');
    expect(key?.textContent?.trim()).toBe('Esc');
    expect(key?.querySelector('.cinder-sr-only')).toBeNull();
  });
});

describe('Kbd arrow keys', () => {
  test('an arrow label is drawn as an icon at a fixed size, never a fallback-font glyph', () => {
    for (const [label, direction] of [
      ['←', 'left'],
      ['→', 'right'],
      ['↑', 'up'],
      ['↓', 'down'],
    ] as const) {
      const { container, unmount } = render(Kbd, { label, spokenLabel: `${direction} arrow` });
      const key = container.querySelector('kbd');
      expect(key?.getAttribute('data-cinder-arrow')).toBe(direction);
      expect(key?.querySelector('svg.cinder-kbd__arrow')?.getAttribute('aria-hidden')).toBe('true');
      expect(key?.querySelector('.cinder-sr-only')?.textContent).toBe(`${direction} arrow`);
      expect(key?.textContent).not.toContain(label);
      unmount();
    }
    const { container } = render(Kbd, { label: '⌘' });
    expect(container.querySelector('svg')).toBeNull();
  });
});

describe('Kbd symbol keys', () => {
  test('a one-character non-ASCII label is marked as a symbol key; letters and words are not', () => {
    for (const label of ['←', '⌘', '⇧']) {
      const { container, unmount } = render(Kbd, { label });
      expect(container.querySelector('kbd')?.hasAttribute('data-cinder-symbol')).toBe(true);
      unmount();
    }
    for (const label of ['K', 'Esc', 'Shift', '+']) {
      const { container, unmount } = render(Kbd, { label });
      expect(container.querySelector('kbd')?.hasAttribute('data-cinder-symbol')).toBe(false);
      unmount();
    }
  });

  test('a symbol key is drawn from a symbol-capable stack, a step larger than the letters', () => {
    const rule = kbdCss.match(/\.cinder-kbd\[data-cinder-symbol\] \{([^}]*)\}/u)?.[1] ?? '';
    expect(rule).toContain('Apple Symbols');
    expect(rule).toContain('font-size: var(--cinder-text-base);');
  });
});
