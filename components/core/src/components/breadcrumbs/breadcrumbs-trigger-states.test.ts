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
  test('the current-page popover stays anchored to its trigger on a phone, never a bottom sheet', async () => {
    const source = await Bun.file(new URL('./breadcrumbs.svelte', import.meta.url)).text();
    expect(source).toMatch(/<Popover[^>]*focusManagement="preserve"[^>]*sheetBelow=\{false\}/s);
  });

  test('the list leaves room for the first crumb link padding as well as its ring, so the ring is not cut flat', () => {
    const list = declarations('.cinder-breadcrumbs__list');
    expect(list.get('--_cinder-breadcrumbs-list-inline')).toContain(
      'var(--_cinder-breadcrumbs-focus-reach) + var(--cinder-space-1)',
    );
    expect(list.get('padding')).toContain('var(--_cinder-breadcrumbs-list-inline)');
    expect(list.get('margin')).toContain('calc(var(--_cinder-breadcrumbs-list-inline) * -1)');
  });

  test('the trail line grows with the text, so a crumb is never clipped at a large text size', () => {
    expect(declarations('.cinder-breadcrumbs__list').get('line-height')).toBe('1.5385');
  });

  test('a crumb link has inline padding, given back by a negative margin, so its ring does not hug the text', async () => {
    const css = await Bun.file(new URL('./breadcrumbs.css', import.meta.url)).text();
    expect(css).toMatch(
      /\.cinder-breadcrumbs__link\s*\{[^}]*padding-inline:\s*var\(--cinder-space-1\);\s*margin-inline:\s*calc\(var\(--cinder-space-1\) \* -1\);/,
    );
  });
});
