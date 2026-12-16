/**
 * COR-2680: the shape of a disabled Dropdown item's reason in CSS. A reason never reads brighter
 * than the disabled label it explains, so it takes the same disabled colour at a smaller size.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { declarationsFor } from '@lostgradient/component-tooling/test/css.ts';
import { describe, expect, test } from 'bun:test';
import { parse, type Rule } from 'postcss';

const dropdownCss = readFileSync(fileURLToPath(new URL('./dropdown.css', import.meta.url)), 'utf8');

function ruleFor(selector: string): Rule | undefined {
  let match: Rule | undefined;
  parse(dropdownCss).walkRules((rule) => {
    if (rule.selectors.includes(selector)) match = rule;
  });
  return match;
}

function declaration(rule: Rule | undefined, property: string): string | undefined {
  let value: string | undefined;
  rule?.walkDecls(property, (decl) => {
    value = decl.value;
  });
  return value;
}

describe('dropdown item reason', () => {
  test('is drawn in the disabled colour, like the label it explains, at the extra-small size', () => {
    const reason = ruleFor('.cinder-dropdown-item__reason');
    expect(declaration(reason, 'color')).toBe('var(--cinder-text-disabled)');
    expect(declaration(reason, 'font-size')).toBe('var(--cinder-text-xs)');
    expect(declaration(ruleFor('.cinder-dropdown-item[data-disabled]'), 'color')).toBe(
      'var(--cinder-text-disabled)',
    );
  });
});

describe('dropdown trigger sizing', () => {
  test.each(['.cinder-dropdown', '.cinder-dropdown__trigger', '.cinder-dropdown-trigger'])(
    '%s can shrink to its container',
    (selector) => {
      const declarations = declarationsFor(dropdownCss, selector);
      expect(declarations.get('max-inline-size')).toBe('100%');
      expect(declarations.get('min-inline-size')).toBe('0');
    },
  );

  test('an icon-only trigger keeps its square face and minimum width', () => {
    const declarations = declarationsFor(
      dropdownCss,
      '.cinder-dropdown-trigger:not(.cinder-button)[data-cinder-icon-only]',
    );
    expect(declarations.get('aspect-ratio')).toBe('1');
    expect(declarations.get('min-inline-size')).toBe('var(--cinder-button-height-md)');
  });
});

describe('dropdown trigger caret', () => {
  test('is as large as the label text and readable, not a faint speck beside it', () => {
    const caret = ruleFor('.cinder-dropdown-trigger__caret');
    expect(declaration(caret, 'inline-size')).toBe('1em');
    expect(declaration(caret, 'block-size')).toBe('1em');
    expect(declaration(caret, 'opacity')).toBe('0.8');
  });
});
