/// <reference lib="dom" />
import { describe, expect, test } from 'bun:test';
import { createRawSnippet } from 'svelte';

import { readComponentVariables } from '@lostgradient/component-tooling/scripts/lib/metadata-files.ts';
import { declarationsFor } from '@lostgradient/component-tooling/test/css.ts';
import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { render } = await import('@testing-library/svelte');
const { default: SideNavigation } = await import('./side-navigation.svelte');
const sideNavigationVariables = readComponentVariables('side-navigation');

function emptySnippet() {
  return createRawSnippet(() => ({
    render: () => `<li></li>`,
    setup: () => {},
  }));
}

describe('SideNavigation', () => {
  test('renders a <nav> element', () => {
    const { container } = render(SideNavigation, {
      props: { ariaLabel: 'Sections', children: emptySnippet() },
    });
    expect(container.querySelector('nav')).not.toBeNull();
  });

  test('nav has aria-label matching the ariaLabel prop', () => {
    const { container } = render(SideNavigation, {
      props: { ariaLabel: 'Workspace', children: emptySnippet() },
    });
    expect(container.querySelector('nav')?.getAttribute('aria-label')).toBe('Workspace');
  });

  test('empty ariaLabel does not throw and renders without an aria-label attribute', () => {
    const { container } = render(SideNavigation, {
      props: { ariaLabel: '', children: emptySnippet() },
    });
    expect(container.querySelector('nav')?.hasAttribute('aria-label')).toBe(false);
  });

  test('whitespace-only ariaLabel does not throw and renders without an aria-label attribute', () => {
    const { container } = render(SideNavigation, {
      props: { ariaLabel: '   ', children: emptySnippet() },
    });
    expect(container.querySelector('nav')?.hasAttribute('aria-label')).toBe(false);
  });

  test('renders a <ul> with class cinder-side-navigation__list', () => {
    const { container } = render(SideNavigation, {
      props: { ariaLabel: 'Sections', children: emptySnippet() },
    });
    const list = container.querySelector('ul.cinder-side-navigation__list');
    expect(list).not.toBeNull();
  });

  test('nav carries cinder-side-navigation class', () => {
    const { container } = render(SideNavigation, {
      props: { ariaLabel: 'Sections', children: emptySnippet() },
    });
    expect(container.querySelector('nav.cinder-side-navigation')).not.toBeNull();
  });

  test('consumer class prop merges onto the <nav>', () => {
    const { container } = render(SideNavigation, {
      props: { ariaLabel: 'Sections', class: 'my-nav', children: emptySnippet() },
    });
    const nav = container.querySelector('nav');
    expect(nav?.classList.contains('cinder-side-navigation')).toBe(true);
    expect(nav?.classList.contains('my-nav')).toBe(true);
  });

  test('rest attributes spread onto the <nav>', () => {
    const { container } = render(SideNavigation, {
      props: {
        ariaLabel: 'Sections',
        'data-testid': 'side-nav',
        children: emptySnippet(),
      } as never,
    });
    expect(container.querySelector('nav')?.getAttribute('data-testid')).toBe('side-nav');
  });

  test('children snippet renders inside the <ul>', () => {
    const snippet = createRawSnippet(() => ({
      render: () => `<li class="test-child"></li>`,
      setup: () => {},
    }));
    const { container } = render(SideNavigation, {
      props: { ariaLabel: 'Sections', children: snippet },
    });
    const list = container.querySelector('ul.cinder-side-navigation__list');
    expect(list?.querySelector('.test-child')).not.toBeNull();
  });

  test('aria-label in rest spread cannot override the required ariaLabel prop', () => {
    // Cast through unknown to simulate an untyped JS consumer passing aria-label in rest.
    const { container } = render(SideNavigation, {
      props: {
        ariaLabel: 'Sections',
        'aria-label': 'Overridden',
        children: emptySnippet(),
      } as unknown as Parameters<typeof render>[1]['props'],
    });
    // The component writes aria-label={validatedLabel} after {...rest}, so the required
    // label always wins.
    expect(container.querySelector('nav')?.getAttribute('aria-label')).toBe('Sections');
  });

  test('aria-labelledby in rest spread is not forwarded', () => {
    // aria-labelledby is blocked at the TypeScript type level (Omit), so typed consumers
    // cannot pass it. This test simulates an untyped JS consumer forcing it through a cast
    // and verifies that it cannot replace the component-owned aria-label.
    const { container } = render(SideNavigation, {
      props: {
        ariaLabel: 'Sections',
        'aria-labelledby': 'external-label',
        children: emptySnippet(),
      } as unknown as Parameters<typeof render>[1]['props'],
    });
    const nav = container.querySelector('nav');
    expect(nav?.getAttribute('aria-label')).toBe('Sections');
    expect(nav?.hasAttribute('aria-labelledby')).toBe(false);
  });

  test('public CSS variable controls list spacing without targeting internal list classes', async () => {
    expect(sideNavigationVariables).toEqual(['--cinder-side-navigation-list-gap']);

    const css = await Bun.file(new URL('./side-navigation.css', import.meta.url)).text();
    expect(css).toContain('gap: var(--cinder-side-navigation-list-gap,');
  });
});

describe('SideNavigation brand and primaryAction slots (COR-2315)', () => {
  test('centres the brand within the shared shell header minimum', async () => {
    const css = await Bun.file(new URL('./side-navigation.css', import.meta.url)).text();
    const brand = declarationsFor(css, '.cinder-side-navigation__brand');
    expect(brand.get('min-block-size')).toBe(
      'max(var(--cinder-shell-header-height), var(--_cinder-painted-height-md))',
    );
    expect(brand.get('align-items')).toBe('center');
    expect(brand.has('padding-block-end')).toBe(false);
  });

  function slot(markup: string) {
    return createRawSnippet(() => ({ render: () => markup, setup: () => {} }));
  }

  test('draw neither slot unless they are passed', () => {
    const { container } = render(SideNavigation, {
      props: { ariaLabel: 'Sections', children: emptySnippet() },
    });
    expect(container.querySelector('.cinder-side-navigation__brand')).toBeNull();
    expect(container.querySelector('.cinder-side-navigation__primary-action')).toBeNull();
  });

  test('draw the brand, then the primary action, then the list, inside the nav landmark', () => {
    const { container } = render(SideNavigation, {
      props: {
        ariaLabel: 'Sections',
        brand: slot('<span data-testid="brand">Corvidae</span>'),
        primaryAction: slot('<button type="button">New chat</button>'),
        children: emptySnippet(),
      },
    });
    const nav = container.querySelector('nav');
    expect([...(nav?.children ?? [])].map((child) => child.className)).toEqual([
      'cinder-side-navigation__brand',
      'cinder-side-navigation__primary-action',
      'cinder-side-navigation__list',
    ]);
    expect(nav?.querySelector('[data-testid="brand"]')?.textContent).toBe('Corvidae');
    expect(nav?.querySelector('.cinder-side-navigation__primary-action button')).not.toBeNull();
  });

  test('the primary action is a neutral, sidebar-wide control with a leading accent plus and a plain shortcut', async () => {
    const css = await Bun.file(new URL('./side-navigation.css', import.meta.url)).text();
    const control = css.match(
      /\.cinder-side-navigation__primary-action > :is\(a, button\)\s*\{[^}]*\}/,
    )?.[0];
    expect(control).toContain('inline-size: 100%;');
    expect(control).toContain('padding-inline: var(--cinder-space-2) var(--cinder-space-3);');
    expect(control).toContain('background: var(--cinder-surface-raised);');
    expect(control).not.toContain('accent');
    const plus = css.match(
      /\.cinder-side-navigation__primary-action > :is\(a, button\)::before\s*\{[^}]*\}/,
    )?.[0];
    expect(plus).toContain("content: '+';");
    expect(plus).toContain('color: var(--cinder-accent-text);');
    const shortcut = css.match(
      /\.cinder-side-navigation__primary-action > :is\(a, button\) \[data-cinder-shortcut\]\s*\{[^}]*\}/,
    )?.[0];
    expect(shortcut).toContain('margin-inline-start: auto;');
    expect(shortcut).toContain('color: var(--cinder-text-subtle);');
    // A key cap would draw a border and a fill around the glyph.
    expect(shortcut).toContain('background: none;');
    expect(shortcut).toContain('border: none;');
  });

  test('on a touch screen the primary action stays 2rem and reaches 44px through a hit area (COR-2445)', async () => {
    const css = await Bun.file(new URL('./side-navigation.css', import.meta.url)).text();
    const coarse = css.match(/@media \(pointer: coarse\)\s*\{[\s\S]*?\n {2}\}\n/)?.[0] ?? '';
    expect(coarse).toContain('min-block-size: 2rem;');
    expect(coarse).toMatch(/::after\s*\{[^}]*position:\s*absolute;/);
    expect(coarse).toContain('var(--cinder-touch-target-min)');
    const hint = css.match(/@media \(hover: none\)\s*\{[\s\S]*?\n {2}\}\n/)?.[0] ?? '';
    expect(hint).toContain('[data-cinder-shortcut]');
    expect(hint).toContain('display: none;');
  });

  test('the slots never reach the nav as attributes', () => {
    const { container } = render(SideNavigation, {
      props: {
        ariaLabel: 'Sections',
        brand: slot('<span>Corvidae</span>'),
        primaryAction: slot('<button type="button">New chat</button>'),
        children: emptySnippet(),
      },
    });
    const nav = container.querySelector('nav');
    expect(nav?.hasAttribute('brand')).toBe(false);
    expect(nav?.hasAttribute('primaryaction')).toBe(false);
  });

  test('the column is bounded and a group label starts on its rows\' edge', async () => {
    const css = await Bun.file(new URL('./side-navigation.css', import.meta.url)).text();
    expect(css).toMatch(/\.cinder-side-navigation\s*\{[^}]*max-inline-size:\s*20rem;/);
    const groupCss = await Bun.file(
      new URL('../side-navigation-group/side-navigation-group.css', import.meta.url),
    ).text();
    expect(groupCss).toMatch(
      /\.cinder-side-navigation-group__trigger\s*\{[^}]*padding-inline:\s*var\(--cinder-space-2\);/,
    );
  });
});
