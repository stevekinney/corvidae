/// <reference lib="dom" />
import { describe, expect, spyOn, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { render } = await import('@testing-library/svelte');
const { default: KeyFacts } = await import('./key-facts.svelte');

describe('KeyFacts', () => {
  test('renders one list item per fact, in order', () => {
    const { container } = render(KeyFacts, {
      items: [{ value: 'Cocktail bar' }, { value: 'LoDo' }, { value: '$$' }],
    });
    const items = [...container.querySelectorAll('li')];
    expect(items.map((item) => item.textContent?.trim())).toEqual(['Cocktail bar', 'LoDo', '$$']);
  });

  test('draws no middle dot between facts', () => {
    const { container } = render(KeyFacts, { items: [{ value: 'A' }, { value: 'B' }] });
    expect(container.textContent).not.toContain(String.fromCodePoint(0xb7));
  });

  test('a fact with an href renders its value as a link', () => {
    const { container } = render(KeyFacts, {
      items: [{ value: 'LoDo', href: '/neighborhoods/lodo' }, { value: '$$' }],
    });
    const links = container.querySelectorAll('a');
    expect(links).toHaveLength(1);
    expect(links[0]?.getAttribute('href')).toBe('/neighborhoods/lodo');
    expect(links[0]?.textContent).toBe('LoDo');
  });

  test('names the fact kind for assistive technology and names the list', () => {
    const { container } = render(KeyFacts, {
      label: 'Details',
      items: [{ value: 'LoDo', label: 'Neighborhood' }],
    });
    expect(container.querySelector('ul')?.getAttribute('aria-label')).toBe('Details');
    expect(container.querySelector('.cinder-sr-only')?.textContent).toBe('Neighborhood: ');
  });

  test('labelsVisible draws each fact’s kind before its value instead of hiding it', () => {
    const { container } = render(KeyFacts, {
      labelsVisible: true,
      items: [{ value: 'LoDo', label: 'Neighborhood' }],
    });
    expect(container.querySelector('.cinder-key-facts__label')?.textContent).toBe('Neighborhood');
    expect(container.querySelector('.cinder-sr-only')).toBeNull();
  });

  test('a drawn label and its value read as two words', () => {
    const { container } = render(KeyFacts, {
      labelsVisible: true,
      items: [{ value: 'LoDo', label: 'Neighborhood' }],
    });
    expect(container.querySelector('li')?.textContent?.trim()).toBe('Neighborhood LoDo');
  });

  test('sets a marked value in the monospace font, linked or not, and leaves its label', () => {
    const { container } = render(KeyFacts, {
      labelsVisible: true,
      items: [
        { value: '/checkout', label: 'Route', monospace: true },
        { value: '8f4708a', label: 'Commit', href: '/commits/8f4708a', monospace: true },
        { value: 'LoDo', label: 'Neighborhood' },
      ],
    });
    const marked = [...container.querySelectorAll('.cinder-key-facts__monospace')];
    expect(marked.map((element) => [element.tagName, element.textContent])).toEqual([
      ['SPAN', '/checkout'],
      ['A', '8f4708a'],
    ]);
    const css = readFileSync(new URL('./key-facts.css', import.meta.url), 'utf8');
    expect(css).toMatch(
      /\.cinder-key-facts__monospace \{[^}]*font-family: var\(--cinder-font-mono\)/,
    );
  });

  test('a linked fact keeps its underline in a row of muted text', () => {
    const { container } = render(KeyFacts, {
      items: [{ value: 'LoDo', href: '/lodo', label: 'Neighborhood' }],
    });
    expect(container.querySelector('a')?.getAttribute('data-underline')).toBe('always');
  });

  test('warns in development when a fact has neither an icon nor a visible label', () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      render(KeyFacts, { items: [{ value: 'LoDo', label: 'Neighborhood' }] });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).toContain('neither an icon nor a visible label');
      warn.mockClear();
      render(KeyFacts, { labelsVisible: true, items: [{ value: 'LoDo', label: 'Neighborhood' }] });
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  test('merges a custom class', () => {
    const { container } = render(KeyFacts, { items: [], class: 'extra' });
    expect(container.querySelector('ul')?.classList.contains('cinder-key-facts')).toBe(true);
    expect(container.querySelector('ul')?.classList.contains('extra')).toBe(true);
  });

  test('stylesheet wraps between facts and wraps a too-long fact inside itself', () => {
    const css = readFileSync(new URL('./key-facts.css', import.meta.url), 'utf8');
    expect(css).toMatch(/\.cinder-key-facts \{[^}]*flex-wrap: wrap/);
    // A label or value longer than the row wraps; it is neither nowrap (which runs past the row)
    // nor clipped (which hides the end of it).
    expect(css).not.toContain('nowrap');
    expect(css).not.toContain('overflow-x: clip');
    expect(css).toMatch(/\.cinder-key-facts__value \{[^}]*overflow-wrap: anywhere/);
    expect(css).toMatch(/\.cinder-key-facts__label \{[^}]*flex: 0 1 auto/);
  });

  test('stylesheet separates facts by a wide gap and sets a drawn label apart by weight too', () => {
    const css = readFileSync(new URL('./key-facts.css', import.meta.url), 'utf8');
    expect(css).toMatch(
      /\.cinder-key-facts \{[^}]*gap: var\(--cinder-space-1-5\) var\(--cinder-space-6\)/,
    );
    expect(css).toMatch(
      /\[data-cinder-labels-visible\] span\.cinder-key-facts__value \{[^}]*font-weight: var\(--cinder-font-medium\)/,
    );
  });
});
