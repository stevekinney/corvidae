/// <reference lib="dom" />
import { describe, expect, test } from 'bun:test';

import { requiredInstance, setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { render } = await import('@testing-library/svelte');
const { default: GridList } = await import('./grid-list.svelte');
const { createRawSnippet } = await import('svelte');

function textSnippet(text: string) {
  return createRawSnippet(() => ({
    render: () => `<span>${text}</span>`,
  }));
}

function liSnippet() {
  return createRawSnippet(() => ({
    render: () => `<li class="probe">item</li>`,
  }));
}

describe('GridList', () => {
  test('renders a <ul> with role="list"', () => {
    const { container } = render(GridList, {
      props: { children: textSnippet('') },
    });
    const list = container.querySelector('ul.cinder-grid-list');
    expect(list).not.toBeNull();
    expect(list?.classList.contains('cinder-grid')).toBe(true);
    expect(list?.getAttribute('role')).toBe('list');
  });

  test('consumer-supplied role cannot strip list semantics', () => {
    const { container } = render(GridList, {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      props: { children: textSnippet(''), role: 'navigation' } as any,
    });
    const list = container.querySelector('ul.cinder-grid-list');
    expect(list?.getAttribute('role')).toBe('list');
  });

  test('minColumnWidth prop drives the CSS custom property', () => {
    const { container } = render(GridList, {
      props: { minColumnWidth: '20rem', children: textSnippet('') },
    });
    const list = requiredInstance(container.querySelector('ul.cinder-grid-list'), HTMLElement);
    expect(list?.style.getPropertyValue('--cinder-grid-min-item-width')).toBe('20rem');
  });

  test('no minColumnWidth → shared Grid default is used', () => {
    const { container } = render(GridList, {
      props: { children: textSnippet('') },
    });
    const list = requiredInstance(container.querySelector('ul.cinder-grid-list'), HTMLElement);
    expect(list?.style.getPropertyValue('--cinder-grid-min-item-width')).toBe('16rem');
  });

  test('empty-string minColumnWidth is treated as unset', () => {
    const { container } = render(GridList, {
      props: { minColumnWidth: '', children: textSnippet('') },
    });
    const list = requiredInstance(container.querySelector('ul.cinder-grid-list'), HTMLElement);
    expect(list?.style.getPropertyValue('--cinder-grid-min-item-width')).toBe('16rem');
  });

  test('class prop is merged', () => {
    const { container } = render(GridList, {
      props: { class: 'my-custom-class', children: textSnippet('') },
    });
    const list = container.querySelector('ul.cinder-grid-list');
    expect(list?.getAttribute('class')).toContain('cinder-grid-list');
    expect(list?.getAttribute('class')).toContain('my-custom-class');
  });

  test('rest props are forwarded', () => {
    const { container } = render(GridList, {
      props: { 'aria-label': 'Team members', children: textSnippet('') },
    });
    const list = container.querySelector('ul.cinder-grid-list');
    expect(list?.getAttribute('aria-label')).toBe('Team members');
  });

  test('children snippet renders inside the <ul>', () => {
    const { container } = render(GridList, {
      props: { children: liSnippet() },
    });
    const items = container.querySelectorAll('ul.cinder-grid-list li.probe');
    expect(items.length).toBe(1);
  });

  test('linked items lift on hover via :has()', async () => {
    const css = await Bun.file(new URL('./grid-list.css', import.meta.url)).text();
    expect(css).toContain("@import '@lostgradient/grid/components/grid/grid.css';");
    expect(css).not.toContain('grid-template-columns');
    expect(css).toMatch(
      /\.cinder-grid-list__item:has\(\.cinder-grid-list__link:hover\)\s*\{[\s\S]*?box-shadow:\s*var\(--cinder-shadow-md\)/,
    );
    expect(css).toMatch(
      /\.cinder-grid-list__item:has\(\.cinder-grid-list__link:hover\)\s*\{[\s\S]*?border-color:\s*var\(--cinder-border\)/,
    );
  });
});

describe('GridList selection checkbox', () => {
  test('the checkbox is never hidden at rest, so a selectable card has no blank gutter', async () => {
    const css = await Bun.file(new URL('./grid-list.css', import.meta.url)).text();
    const rule = css.slice(css.indexOf('.cinder-grid-list__item .cinder-grid-list__select {'));
    expect(rule.slice(0, rule.indexOf('}')).includes('opacity')).toBe(false);
  });

  test('a highlighted card carries a shape cue, not only an accent border', async () => {
    const css = await Bun.file(new URL('./grid-list.css', import.meta.url)).text();
    const start = css.indexOf('.cinder-grid-list__item[data-cinder-highlighted]::before {');
    expect(start).toBeGreaterThan(-1);
    const rule = css.slice(start, css.indexOf('}', start));
    // The bar is a strip painted along the top of a rounded overlay, so it follows the card's corners.
    expect(rule).toContain('border-radius: var(--cinder-radius-lg)');
    expect(rule).toContain('linear-gradient(var(--cinder-accent-solid) 0 0)');
    expect(rule).toContain('pointer-events: none');
  });

  test('a selected card tints its fill, so selection reads without the outline', async () => {
    const css = await Bun.file(new URL('./grid-list.css', import.meta.url)).text();
    const start = css.indexOf('.cinder-grid-list .cinder-grid-list__item[data-cinder-selected] {');
    const rule = css.slice(start, css.indexOf('}', start));
    expect(rule).toContain('background: var(--cinder-accent-soft-background)');
  });

  test('the sidecar brings the checkbox styles the item draws', async () => {
    const css = await Bun.file(new URL('./grid-list.css', import.meta.url)).text();
    expect(css).toContain("@import '@lostgradient/checkbox/components/checkbox/checkbox.css';");
  });
});
