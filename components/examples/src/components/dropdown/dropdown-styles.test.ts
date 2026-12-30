/**
 * COR-2680: the shape of a disabled Dropdown item's reason in CSS. A reason never reads brighter
 * than the disabled label it explains, so it takes the same disabled colour at a smaller size.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { declarationsFor } from '@lostgradient/component-tooling/test/css.ts';
import { describe, expect, test } from 'bun:test';
import { parse, type Rule } from 'postcss';

const dropdownCss = readFileSync(
  fileURLToPath(
    new URL('../../../../dropdown/src/components/dropdown/dropdown.css', import.meta.url),
  ),
  'utf8',
);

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
    // The band stays put and covers the rows that scroll under it.
    expect(declaration(grabber, 'position')).toBe('sticky');
    expect(declaration(grabber, 'background')).toContain('var(--cinder-surface-raised)');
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
  // The shared floating surface reserves no gutter for a menu (Loupe audit round two, 2026-12-16)
  // or a listbox (round four, 2026-12-17: a gutter left dead space and an off-centre active row on
  // a list that did not scroll), so the rows run the full width.
  test('a menu and a listbox reserve no scrollbar gutter, so their rows run the full width', async () => {
    const shared = await Bun.file(
      new URL(import.meta.resolve('@lostgradient/foundation/components/_floating-surface.css')),
    ).text();
    expect(shared).not.toContain('scrollbar-gutter: stable');
    expect(shared).not.toMatch(/\[role='(menu|listbox)'\][^{]*\{[^}]*scrollbar-gutter/);
    expect(dropdownCss).not.toContain('scrollbar-gutter: ');
  });

  test('a hovered trigger pulls the surface toward the ink, so it moves by more than a few of 255', () => {
    const hover = ruleFor(
      ".cinder-dropdown-trigger:hover:not([aria-expanded='true']):not([aria-disabled='true'])",
    );
    expect(declaration(hover, 'background')).toBe(
      'color-mix(in oklch, var(--cinder-surface), var(--cinder-border-ink) 12%)',
    );
  });

  test('a group label in the bracketed menu takes the items inline margin, so their text aligns', () => {
    const label = ruleFor('.cinder-dropdown__menu .cinder-dropdown-label');
    const item = ruleFor('.cinder-dropdown__menu .cinder-dropdown-item');
    expect(declaration(label, 'margin-inline')).toBeDefined();
    expect(declaration(label, 'margin-inline')).toBe(declaration(item, 'margin-inline'));
  });

  test('a danger item directly after a safe item is divided from it by default', () => {
    const selector =
      ".cinder-dropdown-item:not([data-cinder-variant='danger']) + .cinder-dropdown-item[data-cinder-variant='danger']";
    // The selector wraps across lines in the stylesheet, so match with whitespace collapsed.
    const flat = (rule: Rule | undefined) => rule?.selector.replace(/\s+/g, ' ');
    let gap: Rule | undefined;
    let divider: Rule | undefined;
    parse(dropdownCss).walkRules((rule) => {
      if (flat(rule) === selector) gap = rule;
      if (flat(rule) === `${selector}::before`) divider = rule;
    });
    expect(declaration(gap, 'margin-block-start')).toContain('--cinder-space-1');
    expect(declaration(divider, 'background')).toBe('var(--cinder-border-faint)');
  });
});

describe('Dropdown open example', () => {
  // The part pages (item, group, label, separator, menu) render the parent's examples, and a menu
  // only shows its parts while open, so one example holds every part. It stays closed until asked:
  // a menu mounted open is a docked sheet with a page-wide scrim on a phone.
  test('an example holds a group, a label, a separator and a danger item, and starts closed', () => {
    const source = readFileSync(
      fileURLToPath(
        new URL(
          '../../../../examples/src/components/dropdown/examples/open-menu.example.svelte',
          import.meta.url,
        ),
      ),
      'utf8',
    );
    expect(source).not.toMatch(/\$state\(true\)/);
    expect(source).not.toContain('bind:open');
    for (const part of ['Group', 'Label', 'Separator', 'Item variant="danger"']) {
      expect(source).toContain(`<Dropdown.${part}`);
    }
  });
});

describe('dropdown adjacent groups', () => {
  test('a group directly after another group is divided from it by a hairline in a larger gap', () => {
    const gap = ruleFor('.cinder-dropdown-group + .cinder-dropdown-group');
    expect(declaration(gap, 'margin-block-start')).toContain('var(--cinder-border-width)');
    const rule = ruleFor('.cinder-dropdown-group + .cinder-dropdown-group::before');
    expect(declaration(rule, 'background')).toBe('var(--cinder-border-faint)');
    expect(declaration(rule, 'block-size')).toBe('var(--cinder-border-width)');
  });
});

describe('dropdown menu where the browser has no popovers', () => {
  test('a menu still marked as a popover, which nothing can open, is hidden', () => {
    const rules: Rule[] = [];
    parse(dropdownCss).walkAtRules('supports', (guard) => {
      if (guard.params !== 'not selector(:popover-open)') return;
      guard.walkRules((rule) => {
        rules.push(rule);
      });
    });
    expect(rules.flatMap((rule) => rule.selectors)).toEqual([
      '.cinder-dropdown-menu[popover]',
      '.cinder-dropdown__menu[popover]',
    ]);
    expect(rules.map((rule) => declaration(rule, 'display'))).toEqual(['none']);
  });
});
