/**
 * COR-2010 (B02, rows 02m to 02q, 03b): the shape of the sidebar row's CSS. A sidebar row is one
 * 30px control whose hover, focus and active fill paint the whole box; the media queries and the
 * forced-colors fallbacks cannot be evaluated here, so these pin the declarations.
 */
import { readFileSync } from 'node:fs';

import { describe, expect, test } from 'bun:test';
import { parse, type Rule } from 'postcss';

import { isUnderForcedColors } from '@lostgradient/component-tooling/test/focus-ring-helpers.ts';

import {
  cinderPath,
  importsComponent,
} from '@lostgradient/component-tooling/test/cinder-source.test-support.ts';

function loadCss(relativePath: string): string {
  return readFileSync(cinderPath(relativePath, import.meta.url), 'utf8');
}

const navigationItemCss = loadCss(
  '../../../../navigation-item/src/components/navigation-item/navigation-item.css',
);
const sideNavigationItemCss = loadCss(
  '../../../../side-navigation/src/components/side-navigation-item/side-navigation-item.css',
);

function rulesFor(css: string, selector: string): Rule[] {
  const matches: Rule[] = [];
  const squashed = selector.replaceAll(/\s+/g, ' ');
  parse(css).walkRules((rule) => {
    if (rule.selectors.some((candidate) => candidate.replaceAll(/\s+/g, ' ') === squashed)) {
      matches.push(rule);
    }
  });
  return matches;
}

function declaration(rule: Rule | undefined, property: string): string | undefined {
  let value: string | undefined;
  rule?.walkDecls(property, (decl) => {
    value = decl.value.replaceAll(/\s+/g, ' ');
  });
  return value;
}

const VERTICAL = ".cinder-navigation-item[data-variant='vertical']";
const ACTIVE = `${VERTICAL}[data-active='true']`;

describe('vertical navigation item: one 30px control (rows 02m, 02n)', () => {
  const [row] = rulesFor(navigationItemCss, VERTICAL);

  test('is 30px tall, raised to the list-row minimum by a coarse pointer', () => {
    expect(declaration(row, 'min-block-size')).toBe(
      'max(1.875rem, var(--cinder-list-row-min-height))',
    );
  });

  // UI-223: the row and the text in it grow with the text. The only fixed block sizes in the row's
  // stylesheets are the icon box, the count dot, and the label a collapsed rail hides visually.
  test('sets no fixed height on the row or the text in it, so the row grows with its text', () => {
    const sideItem = '.cinder-side-navigation-item';
    const rules = [
      ...rulesFor(navigationItemCss, VERTICAL),
      ...rulesFor(navigationItemCss, '.cinder-navigation-item'),
      ...rulesFor(sideNavigationItemCss, sideItem),
      ...rulesFor(
        sideNavigationItemCss,
        `${sideItem}[data-cinder-reason]:not([data-cinder-collapsed])`,
      ),
      ...rulesFor(sideNavigationItemCss, `${sideItem}__label`),
      ...rulesFor(sideNavigationItemCss, `${sideItem}__text`),
      ...rulesFor(sideNavigationItemCss, `${sideItem}__reason`),
    ];
    // Each selector above is a rule the stylesheets hold, so a rename cannot empty the check.
    expect(rules.length).toBeGreaterThanOrEqual(7);
    for (const rule of rules) {
      for (const property of ['block-size', 'height', 'max-block-size', 'max-height']) {
        expect(declaration(rule, property)).toBeUndefined();
      }
    }
  });

  test('has the row radius, padding, gap, weight and a real line height', () => {
    expect(declaration(row, 'border-radius')).toBe('var(--cinder-radius-sm)');
    expect(declaration(row, 'padding-inline')).toBe('var(--cinder-space-2)');
    expect(declaration(row, 'padding-block')).toBe('0');
    expect(declaration(row, 'gap')).toBe('var(--cinder-space-2)');
    expect(declaration(row, 'font-weight')).toBe('var(--cinder-font-medium)');
    expect(declaration(row, 'line-height')).toBe('1.5385');
  });

  test('paints no fill of its own and reads as secondary text until hovered', () => {
    expect(declaration(row, 'background')).toBeUndefined();
    expect(declaration(row, 'background-color')).toBeUndefined();
    const [base] = rulesFor(navigationItemCss, '.cinder-navigation-item');
    expect(declaration(base, 'color')).toBe('var(--cinder-text-muted)');
    expect(declaration(base, 'cursor')).toBe('pointer');
  });

  test('hover tints the whole row and turns the text primary', () => {
    const hover = rulesFor(
      navigationItemCss,
      ".cinder-navigation-item:hover:not([aria-disabled='true'])",
    );
    expect(declaration(hover[0], 'color')).toBe('var(--cinder-text-default)');
    expect(declaration(hover[0], 'background-color')).toBe('var(--cinder-surface-hover)');
  });

  test('a sidebar row hovers to a neutral ink tint lighter than the active row, never the accent wash of --cinder-surface-hover', () => {
    const strip = (selector: string) => selector.replaceAll(/\s+/g, '');
    const wanted = strip(`${VERTICAL}:hover:not([aria-disabled='true'],[data-active='true'])`);
    let tint: string | undefined;
    parse(navigationItemCss).walkRules((rule) => {
      if (rule.selectors.some((candidate) => strip(candidate) === wanted)) {
        tint = declaration(rule, 'background-color');
      }
    });
    expect(tint).toBe('color-mix(in oklch, var(--cinder-border-ink), transparent 96%)');
    expect(tint).not.toContain('accent');
    expect(tint).not.toContain('surface-hover');
  });
});

describe('vertical navigation item: active (rows 02n, 02p, COR-2315)', () => {
  // The one selected fill (owner, 2026-11-16): the light surface and raised surface are both
  // white, so a raised pill no longer reads on the sidebar.
  const SELECTED_FILL = 'var(--cinder-selected-background)';

  test('is a flat selected fill with no shadow, default text and semibold weight (AC2, AC9)', () => {
    const rule = rulesFor(navigationItemCss, ACTIVE).find(
      (candidate) => !isUnderForcedColors(candidate),
    );
    expect(declaration(rule, 'background-color')).toBe(SELECTED_FILL);
    expect(declaration(rule, 'box-shadow')).toBeUndefined();
    expect(declaration(rule, 'color')).toBe('var(--cinder-text-default)');
    expect(declaration(rule, 'font-weight')).toBe('var(--cinder-font-semibold)');
  });

  test('a focused active row draws the vertical inset ring, which no active rule overrides', () => {
    expect(rulesFor(navigationItemCss, `${ACTIVE}:focus-visible`)).toEqual([]);
    const rule = rulesFor(navigationItemCss, `${VERTICAL}:focus-visible`).find(
      (candidate) => !isUnderForcedColors(candidate),
    );
    const shadow = declaration(rule, 'box-shadow');
    expect(shadow).toContain('inset 0 0 0 var(--cinder-ring-width)');
    expect(shadow).toContain('var(--_cinder-navigation-item-ring, var(--cinder-ring-color))');
  });

  test('never colours its label with the accent: the accent text is for actions and links', () => {
    for (const rule of rulesFor(navigationItemCss, ACTIVE).concat(
      rulesFor(navigationItemCss, `${ACTIVE}:hover`),
    )) {
      if (isUnderForcedColors(rule)) continue;
      expect(declaration(rule, 'color')).not.toContain('accent');
    }
  });

  test('takes no hover change', () => {
    const rule = rulesFor(navigationItemCss, `${ACTIVE}:hover`).find(
      (candidate) => !isUnderForcedColors(candidate),
    );
    expect(declaration(rule, 'background-color')).toBe(SELECTED_FILL);
    expect(declaration(rule, 'color')).toBe('var(--cinder-text-default)');
  });

  test('keeps the system selected-item pair under forced colors, hovered or not', () => {
    const rule = rulesFor(navigationItemCss, ACTIVE).find((candidate) =>
      isUnderForcedColors(candidate),
    );
    expect(declaration(rule, 'background-color')).toBe('SelectedItem');
    expect(declaration(rule, 'color')).toBe('SelectedItemText');
    const hovered = rulesFor(navigationItemCss, `${ACTIVE}:hover`).find((candidate) =>
      isUnderForcedColors(candidate),
    );
    expect(declaration(hovered, 'background-color')).toBe('SelectedItem');
  });
});

describe('vertical navigation item: keyboard focus (row 02o)', () => {
  test('wraps the whole row in the quiet ring, on keyboard focus only', () => {
    const rule = rulesFor(navigationItemCss, `${VERTICAL}:focus-visible`).find(
      (candidate) => !isUnderForcedColors(candidate),
    );
    expect(declaration(rule, 'box-shadow')).toContain('inset 0 0 0 var(--cinder-ring-width)');
    expect(declaration(rule, 'box-shadow')).toContain('var(--cinder-ring-color)');
    // No bare `:focus` rule paints the ring, so a mouse click never shows it.
    expect(rulesFor(navigationItemCss, `${VERTICAL}:focus`)).toEqual([]);
  });
});

describe('side navigation item: indicators and the collapsed rail (rows 02q, 03b)', () => {
  // The rail rules leave a row in an open drawer alone.
  const COLLAPSED =
    '.cinder-side-navigation-item[data-cinder-collapsed][data-cinder-has-icon]:not( :where(.cinder-sidebar:popover-open *) )';

  test('the count is plain muted 13px text at the trailing edge, never a pill; the dot sits against the label', () => {
    const [count] = rulesFor(sideNavigationItemCss, '.cinder-side-navigation-item__count');
    expect(declaration(count, 'margin-inline-start')).toBe('auto');
    expect(declaration(count, 'color')).toBe('var(--cinder-text-subtle)');
    expect(declaration(count, 'font-size')).toBe('var(--cinder-text-sm)');
    expect(declaration(count, 'text-align')).toBe('end');
    expect(declaration(count, 'background')).toBeUndefined();
    expect(declaration(count, 'border-radius')).toBeUndefined();
  });

  test('a collapsed row is a 40px target centred in the rail with its label clipped, not removed', () => {
    const [row] = rulesFor(sideNavigationItemCss, COLLAPSED);
    expect(declaration(row, 'inline-size')).toBe('2.5rem');
    expect(declaration(row, 'justify-content')).toBe('center');
    const [label] = rulesFor(
      sideNavigationItemCss,
      `${COLLAPSED} .cinder-side-navigation-item__label`,
    );
    expect(declaration(label, 'clip')).toBe('rect(0, 0, 0, 0)');
    expect(declaration(label, 'display')).toBeUndefined();
    expect(declaration(label, 'visibility')).toBeUndefined();
  });

  test('the collapsed count and dot ride the icon corner, the count as a small accent dot', () => {
    const [count] = rulesFor(
      sideNavigationItemCss,
      `${COLLAPSED} .cinder-side-navigation-item__count`,
    );
    expect(declaration(count, 'position')).toBe('absolute');
    expect(declaration(count, 'background')).toBe('var(--cinder-accent-solid)');
    expect(declaration(count, 'background')).not.toMatch(/warning|danger/);
    expect(declaration(count, 'font-size')).toBe('0');
    expect(declaration(count, 'inline-size')).toBe(declaration(count, 'block-size'));
    const [dot] = rulesFor(sideNavigationItemCss, `${COLLAPSED} .cinder-side-navigation-item__dot`);
    expect(declaration(dot, 'position')).toBe('absolute');
  });

  test('the badge takes the count’s trailing edge, is never shrunk, and steps aside on the rail (COR-2213)', () => {
    const [badge] = rulesFor(sideNavigationItemCss, '.cinder-side-navigation-item__badge');
    expect(declaration(badge, 'margin-inline-start')).toBe('auto');
    expect(declaration(badge, 'flex')).toBe('none');
    const [collapsedBadge] = rulesFor(
      sideNavigationItemCss,
      `${COLLAPSED} .cinder-side-navigation-item__badge`,
    );
    expect(declaration(collapsedBadge, 'display')).toBe('none');
    // The label is what gives up room: it shrinks and ends in an ellipsis.
    const [label] = rulesFor(sideNavigationItemCss, '.cinder-side-navigation-item__label');
    expect(declaration(label, 'text-overflow')).toBe('ellipsis');
    expect(declaration(label, 'flex')).toBe('0 1 auto');
  });

  test('carries the StatusDot, Badge and Tooltip styles it renders', () => {
    const source = loadCss(
      '../../../../side-navigation/src/components/side-navigation-item/side-navigation-item.svelte',
    );
    for (const component of ['status-dot', 'badge', 'tooltip']) {
      expect(importsComponent(source, component), component).toBe(true);
    }
  });
});

describe('vertical navigation item: disabled (COR-2665)', () => {
  const DISABLED = `${VERTICAL}[aria-disabled='true']`;

  test('a disabled row differs from an enabled one by weight, not by colour alone', () => {
    const [row] = rulesFor(navigationItemCss, VERTICAL);
    const [disabled] = rulesFor(navigationItemCss, DISABLED);
    expect(declaration(row, 'font-weight')).toBe('var(--cinder-font-medium)');
    expect(declaration(disabled, 'font-weight')).toBe('var(--cinder-font-normal)');
    expect(declaration(disabled, 'color')).toBe('var(--cinder-text-disabled)');
  });

  test("a disabled row's reason is a quieter, extra-small second line that wraps (COR-2680)", () => {
    // Never brighter than the disabled name it explains: the same disabled colour, smaller.
    const [reason] = rulesFor(sideNavigationItemCss, '.cinder-side-navigation-item__reason');
    expect(declaration(reason, 'color')).toBe('var(--cinder-text-disabled)');
    expect(declaration(reason, 'font-size')).toBe('var(--cinder-text-xs)');
    expect(declaration(reason, 'white-space')).toBe('normal');
  });
});

describe('side navigation group: shared reason (COR-2680)', () => {
  const groupCss = loadCss(
    '../../../../side-navigation/src/components/side-navigation-group/side-navigation-group.css',
  );

  test('the group reason is in the disabled colour at the extra-small size', () => {
    const [reason] = rulesFor(groupCss, '.cinder-side-navigation-group__reason');
    expect(declaration(reason, 'color')).toBe('var(--cinder-text-disabled)');
    expect(declaration(reason, 'font-size')).toBe('var(--cinder-text-xs)');
  });

  test('the group reason sits with its header, not with its rows', () => {
    const [reason] = rulesFor(groupCss, '.cinder-side-navigation-group__reason');
    expect(declaration(reason, 'margin')).toBe('calc(var(--cinder-space-1) * -1) 0 0');
    expect(declaration(reason, 'padding-block')).toBe('0 var(--cinder-space-2)');
  });

  test('a collapsed rail clips the group reason and keeps it for its rows', () => {
    const [clipped] = rulesFor(
      groupCss,
      '.cinder-side-navigation-group__reason[data-cinder-collapsed]:not( :where(.cinder-sidebar:popover-open *) )',
    );
    expect(declaration(clipped, 'position')).toBe('absolute');
    expect(declaration(clipped, 'clip')).toBe('rect(0, 0, 0, 0)');
    expect(declaration(clipped, 'display')).toBeUndefined();
  });
});

describe('side navigation item: hover feedback for a tooltip (COR-2680)', () => {
  test('a disabled row that answers hover with a tooltip shows a hover tint', () => {
    const strip = (selector: string) => selector.replaceAll(/\s+/g, '');
    const wanted = strip(
      ".cinder-side-navigation-item[aria-disabled='true'][data-cinder-tooltip]:hover",
    );
    let tint: string | undefined;
    parse(sideNavigationItemCss).walkRules((rule) => {
      if (rule.selectors.some((candidate) => strip(candidate) === wanted)) {
        tint = declaration(rule, 'background-color');
      }
    });
    expect(tint).toBe('color-mix(in oklch, var(--cinder-border-ink), transparent 96%)');
  });
});
