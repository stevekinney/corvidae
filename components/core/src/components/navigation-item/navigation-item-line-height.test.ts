/**
 * A navigation item's label never sits in a line box that is only as tall as its font: that clips
 * descenders and the enlarged text a person who zooms text sees. There is no layout engine here,
 * so this pins the declaration.
 */
import { describe, expect, test } from 'bun:test';
import { parse } from 'postcss';

const css = await Bun.file(new URL('./navigation-item.css', import.meta.url)).text();

describe('NavigationItem line height', () => {
  test('is a real leading, never 1', () => {
    let lineHeight: string | undefined;
    parse(css).walkRules('.cinder-navigation-item', (rule) => {
      if (rule.parent?.type === 'atrule' && (rule.parent as { name?: string }).name !== 'layer') {
        return;
      }
      rule.walkDecls('line-height', (declaration) => {
        lineHeight ??= declaration.value;
      });
    });
    expect(lineHeight).toBe('var(--cinder-leading-snug)');
  });
});

describe('NavigationItem long labels and dividers', () => {
  test('a long label wraps inside the item instead of running out of it', () => {
    expect(css).toMatch(/\.cinder-navigation-item\s*\{[^}]*overflow-wrap:\s*anywhere;/);
  });

  test('side-by-side items draw no row divider, in a bar or on their own', () => {
    expect(css).toMatch(
      /^\s*\.cinder-navigation-item\[data-variant='horizontal'\]\[data-cinder-row-divider\]::after,/m,
    );
  });
});
