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

describe('docked Dropdown sheet', () => {
  const docked = "[data-cinder-sheet='docked']";

  test('dims the page behind it with the shared scrim and draws a grabber', () => {
    const scrim = ruleFor(`.cinder-dropdown__menu${docked}::backdrop`);
    expect(declaration(scrim, 'background-color')).toBe(
      'var(--cinder-modal-backdrop, var(--cinder-overlay-backdrop))',
    );
    const grabber = ruleFor(`.cinder-dropdown__menu${docked}::before`);
    expect(declaration(grabber, 'content')).toBe("''");
    expect(declaration(grabber, 'inline-size')).toBe('2.25rem');
  });

  test('rows are 44px targets and the last row clears the screen edge', () => {
    const rows = ruleFor(`.cinder-dropdown__menu${docked} .cinder-dropdown-item`);
    expect(declaration(rows, 'min-block-size')).toBe('var(--cinder-touch-target-min)');
    const sheet = ruleFor(`.cinder-dropdown__menu${docked}`);
    expect(declaration(sheet, 'padding-bottom')).toBe(
      'max(var(--cinder-space-4), env(safe-area-inset-bottom))',
    );
  });
});

describe('Dropdown menu geometry', () => {
  // The shared floating surface now reserves a gutter for listboxes only (Loupe audit round two,
  // 2026-12-16), so the menu needs no override of its own and its rows run the full width.
  test('a menu reserves no scrollbar gutter, so its rows run the full width', async () => {
    const shared = await Bun.file(
      new URL('../../styles/components/_floating-surface.css', import.meta.url),
    ).text();
    expect(shared).toMatch(
      /\.cinder-_floating-surface:where\(\[role='listbox'\]\)\s*\{[^}]*scrollbar-gutter:\s*stable;/,
    );
    expect(shared).not.toMatch(/\[role='menu'\][^{]*\{[^}]*scrollbar-gutter/);
    expect(dropdownCss).not.toContain('scrollbar-gutter: ');
  });

  test('a hovered trigger fills with the inset surface, not the near-invisible hover tint', () => {
    const hover = ruleFor(
      ".cinder-dropdown-trigger:hover:not([aria-expanded='true']):not([aria-disabled='true'])",
    );
    expect(declaration(hover, 'background')).toBe('var(--cinder-surface-inset)');
  });
});

describe('Dropdown open example', () => {
  // The part pages (item, group, label, separator, menu) render the parent's examples, and a menu
  // only shows its parts while open, so one example mounts the menu open with every part in it.
  test('an example mounts the menu open with a group, a label, a separator and a danger item', () => {
    const source = readFileSync(
      fileURLToPath(new URL('./examples/open-menu.example.svelte', import.meta.url)),
      'utf8',
    );
    expect(source).toContain('let open = $state(true)');
    for (const part of ['Group', 'Label', 'Separator', 'Item variant="danger"']) {
      expect(source).toContain(`<Dropdown.${part}`);
    }
  });
});
