/// <reference lib="dom" />
import { describe, expect, test } from 'bun:test';
import { createRawSnippet } from 'svelte';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { render } = await import('@testing-library/svelte');
const { default: Sidebar } = await import('./sidebar.svelte');

// The rail rules all leave the open drawer alone. The selectors below are read without that clause,
// and on one line, because the clause changes where the formatter breaks them.
const stylesheet = await Bun.file(new URL('./sidebar.css', import.meta.url)).text();
const sidebarCss = stylesheet
  .replaceAll(/:not\(\s*:where\(\.cinder-sidebar--mobile,\s*:popover-open\)\s*\)/g, '')
  .replaceAll(/\s+/g, ' ')
  .replaceAll('( ', '(')
  .replaceAll(' )', ')');

function navigation() {
  return createRawSnippet(() => ({
    render: () => '<ul><li>items</li></ul>',
    setup: () => {},
  }));
}

describe('Sidebar rail rows without an icon', () => {
  test('show the first letter of the label, never a word broken across lines', () => {
    const selector =
      /\.cinder-sidebar\[data-cinder-collapsed\]:not\(\[data-cinder-rail-labels\]\)\s*:is\(\.cinder-side-navigation, \.cinder-sidebar__footer\)\s*:is\(a, button\)\.cinder-navigation-item:not\(\[data-cinder-has-icon\]\):not\(\s*:has\(> svg, > img\)\s*\)/;
    const row = sidebarCss.match(new RegExp(`${selector.source}\\s*\\{([^}]*)\\}`))?.[1];
    expect(row).toBeDefined();
    expect(row).toContain('white-space: nowrap');
    expect(row).not.toContain('overflow-wrap');
    expect(row).not.toContain('word-break');
    const letter = sidebarCss.match(
      new RegExp(`${selector.source}::first-letter\\s*\\{([^}]*)\\}`),
    )?.[1];
    expect(letter).toBeDefined();
    expect(letter).toContain('font-size: var(--cinder-text-xs)');
    // The label's own sentence case is the letter shown; an uppercase transform would also be a
    // section-label style (see sentence-case-labels.slow.test.ts).
    expect(letter).not.toContain('text-transform');
  });

  test('the folded group trigger centres its icon and clips enlarged text to the rail', () => {
    const rule = sidebarCss.match(
      /\.cinder-sidebar\[data-cinder-collapsed\] \.cinder-side-navigation-group__trigger \{([^}]*)\}/,
    )?.[1];
    expect(rule).toContain('align-items: center');
    expect(rule).toContain('overflow: clip');
  });
});

describe('Sidebar railLabels (COR-2315)', () => {
  test('marks the aside only when it is asked to draw the labelled rail', () => {
    const plain = render(Sidebar, { props: { navigation: navigation() } });
    expect(plain.container.querySelector('aside')?.hasAttribute('data-cinder-rail-labels')).toBe(
      false,
    );
    plain.unmount();
    const labelled = render(Sidebar, { props: { railLabels: true, navigation: navigation() } });
    expect(labelled.container.querySelector('aside')?.hasAttribute('data-cinder-rail-labels')).toBe(
      true,
    );
  });

  test('the prop never reaches the aside as an attribute of its own name', () => {
    const { container } = render(Sidebar, {
      props: { railLabels: true, navigation: navigation() },
    });
    expect(container.querySelector('aside')?.hasAttribute('raillabels')).toBe(false);
  });

  test('the labelled rail is 76px wide, an icon over its label, and the label is drawn', () => {
    expect(sidebarCss).toMatch(
      /\.cinder-sidebar\[data-cinder-collapsed\]\[data-cinder-rail-labels\]:not\(\.cinder-sidebar--mobile\)\s*\{\s*inline-size:\s*4\.75rem;/,
    );
    expect(sidebarCss).toMatch(
      /\[data-cinder-rail-labels\]\s+\.cinder-side-navigation\s+:is\(a, button\)\.cinder-side-navigation-item\s*\{[^}]*flex-direction:\s*column;[^}]*inline-size:\s*100%;/,
    );
    // The label is put back where the folded rail clips it.
    expect(sidebarCss).toMatch(
      /> \.cinder-side-navigation-item__label\s*\{[^}]*position:\s*static;[^}]*clip:\s*auto;[^}]*clip-path:\s*none;/,
    );
  });

  test('the labelled rail gives its items 68px and never ends a label in an ellipsis (COR-2445)', () => {
    // The nav hands back its inline padding, down to one step, and the item has none of its own.
    expect(sidebarCss).toMatch(
      /\[data-cinder-rail-labels\]:not\(\.cinder-sidebar--mobile\)\s+\.cinder-sidebar__nav\s*\{\s*padding-inline:\s*var\(--cinder-space-1\);/,
    );
    expect(sidebarCss).toMatch(
      /:is\(a, button\)\.cinder-side-navigation-item\s*\{[^}]*padding-inline:\s*0;/,
    );
    const labelRule =
      sidebarCss.match(/> \.cinder-side-navigation-item__label\s*\{[^}]*\}/)?.[0] ?? '';
    expect(labelRule).not.toContain('text-overflow: ellipsis');
    expect(labelRule).toContain('white-space: normal');
    // The group break is a margin and a padding of one step each side of the hairline; a group with
    // no heading draws no hairline and takes its own gap instead.
    expect(sidebarCss).toMatch(
      /\[data-cinder-rail-labels\]\s+\.cinder-side-navigation-group\[data-cinder-static\]:not\(\[data-cinder-label-hidden\]\)\s*\{\s*margin-block-start:\s*calc\(\s*var\(--cinder-space-2\) - var\(--cinder-side-navigation-list-gap, var\(--cinder-space-1\)\)\s*\);\s*padding-block-start:\s*var\(--cinder-space-2\);/,
    );
  });

  test('the labelled rules outrank the folded rules they undo, so load order cannot decide', () => {
    // The folded label rule is `.cinder-sidebar[data-cinder-collapsed] .cinder-side-navigation
    // a.cinder-navigation-item > :not([aria-hidden]):not(svg):not(img):not(.count)`, six classes
    // and attributes and three elements; the labelled label rule names seven classes and
    // attributes before it reaches its one element.
    const labelled = sidebarCss.match(
      /(\.cinder-sidebar\[data-cinder-collapsed\]\[data-cinder-rail-labels\][^{]*?> \.cinder-side-navigation-item__label)\s*\{/,
    )?.[1];
    expect(labelled).toBeDefined();
    const classesAndAttributes = (labelled?.match(/\.[a-z][\w-]*|\[[^\]]+\]/g) ?? []).length;
    expect(classesAndAttributes).toBeGreaterThanOrEqual(7);
  });
});
