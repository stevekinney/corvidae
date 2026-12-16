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
