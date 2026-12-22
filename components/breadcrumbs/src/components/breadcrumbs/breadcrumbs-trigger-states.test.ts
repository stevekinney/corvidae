/**
 * The title switcher answers the pointer and keeps its second line on a phone-width trail. There
 * is no layout engine here, so these pin the declarations.
 */
import { describe, expect, test } from 'bun:test';

import { parse } from 'postcss';

const css = await Bun.file(new URL('./breadcrumbs.css', import.meta.url)).text();

/** The declarations of every rule with `selector`, found anywhere in the sheet. */
function declarations(selector: string): Map<string, string> {
  const found = new Map<string, string>();
  parse(css).walkRules(selector, (rule) => {
    rule.walkDecls((declaration) => {
      found.set(declaration.prop, declaration.value);
    });
  });
  return found;
}

describe('Breadcrumbs title switcher', () => {
  test('fills on hover and on press', () => {
    expect(declarations('.cinder-breadcrumbs__trigger:hover').get('background')).toBe(
      'var(--cinder-surface-hover)',
    );
    expect(declarations('.cinder-breadcrumbs__trigger:active').get('background')).toBe(
      'var(--cinder-surface-pressed)',
    );
  });

  test('a trail up to a phone width gives the title a second line before cutting it', () => {
    let clampQuery: string | undefined;
    parse(css).walkAtRules('container', (atRule) => {
      atRule.walkRules('.cinder-breadcrumbs__trigger-label', () => {
        clampQuery = atRule.params;
      });
    });
    expect(clampQuery).toBe('cinder-breadcrumbs (max-width: 30rem)');
  });
});

describe('docked sheet and focus air', () => {
  test('a text-only popover hides the docked sheet title that repeats it, and clears the Close button', async () => {
    const css = await Bun.file(new URL('./breadcrumbs.css', import.meta.url)).text();
    expect(css).toMatch(
      /\.cinder-popover\[data-cinder-sheet='docked'\]:has\(\.cinder-breadcrumbs__popover-text\)\s*>\s*\.cinder-popover__sheet-title\s*\{[^}]*display:\s*none;/,
    );
    expect(css).toMatch(
      /\.cinder-popover\[data-cinder-sheet='docked'\]\s+\.cinder-breadcrumbs__popover-text\s*\{[^}]*padding-inline-end:\s*calc\(var\(--_cinder-popover-close-size\) \+ var\(--cinder-space-1\)\);/,
    );
  });

  test('the current-page popover docks as a bottom sheet on a phone (COR-2438 16g)', async () => {
    const source = await Bun.file(new URL('./breadcrumbs.svelte', import.meta.url)).text();
    expect(source).not.toContain('sheetBelow={false}');
  });

  test('the list leaves room for the first crumb link padding as well as its ring, so the ring is not cut flat', () => {
    const list = declarations('.cinder-breadcrumbs__list');
    expect(list.get('--_cinder-breadcrumbs-list-inline-start')).toContain(
      'var(--_cinder-breadcrumbs-focus-reach) + var(--cinder-space-1)',
    );
    expect(list.get('padding')).toContain('var(--_cinder-breadcrumbs-list-inline-start)');
    expect(list.get('margin')).toContain('calc(var(--_cinder-breadcrumbs-list-inline-start) * -1)');
    expect(list.get('padding-inline-end')).toBe('var(--_cinder-breadcrumbs-focus-reach)');
    expect(list.get('margin-inline-end')).toBe('calc(var(--_cinder-breadcrumbs-focus-reach) * -1)');
  });

  test("the trail line is the type scale's 20px line (COR-2438)", () => {
    expect(declarations('.cinder-breadcrumbs__list').get('line-height')).toBe(
      'max(1.25rem, 1.25em)',
    );
  });

  test('a crumb link has inline padding, given back by a negative margin, so its ring does not hug the text', async () => {
    const css = await Bun.file(new URL('./breadcrumbs.css', import.meta.url)).text();
    expect(css).toMatch(
      /\.cinder-breadcrumbs__link\s*\{[^}]*padding-inline:\s*var\(--cinder-space-1\);\s*margin-inline:\s*calc\(var\(--cinder-space-1\) \* -1\);/,
    );
  });
});
