/**
 * COR-2681: the shape of a Dropdown menu item in CSS. A modern menu row: 32px on a fine pointer
 * and 44px on a coarse one, one 8px inset shared by items and group labels, a neutral ink hover
 * overlay that shows on the raised menu in both themes, and a check gutter only as wide as the mark,
 * with a checkable group's label starting where its items' text starts.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'bun:test';
import { parse, type Rule } from 'postcss';

const dropdownCss = readFileSync(fileURLToPath(new URL('./dropdown.css', import.meta.url)), 'utf8');

function rulesFor(selector: string): Rule[] {
  const wanted = selector.replaceAll(/\s+/g, '');
  const matches: Rule[] = [];
  parse(dropdownCss).walkRules((rule) => {
    if (rule.selectors.some((candidate) => candidate.replaceAll(/\s+/g, '') === wanted)) {
      matches.push(rule);
    }
  });
  return matches;
}

function declaration(selector: string, property: string): string | undefined {
  let value: string | undefined;
  for (const rule of rulesFor(selector)) {
    rule.walkDecls(property, (decl) => {
      value = decl.value.replaceAll(/\s+/g, ' ').replaceAll('( ', '(').replaceAll(' )', ')');
    });
  }
  return value;
}

const ITEM = '.cinder-dropdown-item';
const HOVER_FILL = 'color-mix(in oklch, var(--cinder-border-ink), transparent 92%)';
const PRESSED_FILL = 'color-mix(in oklch, var(--cinder-border-ink), transparent 88%)';

describe('dropdown menu row', () => {
  test('is 32px on a fine pointer and reaches the list-row minimum on a coarse one', () => {
    expect(declaration(ITEM, 'min-block-size')).toBe(
      'max(2rem, var(--cinder-list-row-min-height))',
    );
    expect(declaration(ITEM, 'padding-block')).toBe('var(--cinder-space-1-5)');
    expect(declaration(ITEM, 'min-height')).toBeUndefined();
  });

  test('items and group labels share one 8px inset', () => {
    expect(declaration(ITEM, 'padding-inline')).toBe('var(--cinder-space-2)');
    expect(declaration('.cinder-dropdown-label', 'padding-inline')).toBe('var(--cinder-space-2)');
  });

  test('hover and keyboard focus are a neutral ink overlay, and press a deeper one', () => {
    expect(declaration(`${ITEM}[data-cinder-variant='default']:hover`, 'background')).toBe(
      HOVER_FILL,
    );
    expect(declaration(`${ITEM}[data-cinder-variant='default']:focus-visible`, 'background')).toBe(
      HOVER_FILL,
    );
    expect(declaration(`${ITEM}[data-cinder-variant='default']:active`, 'background')).toBe(
      PRESSED_FILL,
    );
  });
});

describe('dropdown check gutter', () => {
  test('the slot and its mark are only as wide as the mark', () => {
    expect(declaration('.cinder-dropdown-item__check', 'inline-size')).toBe(
      'var(--_cinder-dropdown-check-size)',
    );
    expect(declaration('.cinder-dropdown-item__check > svg', 'inline-size')).toBe(
      'var(--_cinder-dropdown-check-size)',
    );
    expect(dropdownCss).toContain('--_cinder-dropdown-check-size: 0.875rem;');
  });

  test("a checkable group's label and an inset item start where the items' text starts", () => {
    const textStart =
      'calc(var(--cinder-space-2) + var(--_cinder-dropdown-check-size) + var(--cinder-space-2))';
    expect(
      declaration(
        ".cinder-dropdown-group:has(> .cinder-dropdown-item:is([role='menuitemradio'], [role='menuitemcheckbox'])) > .cinder-dropdown-label",
        'padding-inline-start',
      ),
      // Dropdown.Label measures past a leading icon and sets the indent; the check column is the
      // fallback until it does, and in server HTML.
    ).toBe(`var(--_cinder-dropdown-label-indent, ${textStart})`);
    expect(declaration('.cinder-dropdown-item--inset', 'padding-inline-start')).toBe(textStart);
  });
});
