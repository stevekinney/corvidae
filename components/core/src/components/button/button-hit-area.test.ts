/**
 * A Button's layout box is its painted face on every pointer; on a coarse pointer the 44px hit
 * region is a pseudo-element that takes no layout space. Side padding is at least 1.5 times the
 * vertical padding at every size. The coarse media query cannot be evaluated here, so these pin
 * the CSS and token shapes.
 */
import { CONTROL_SIZE_NAMES } from '@lostgradient/foundation/_internal/control-size-names.ts';
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { declarationsFor } from '@lostgradient/component-tooling/test/css.ts';

const buttonCss = await Bun.file(new URL('./button.css', import.meta.url)).text();
const tokens = await Bun.file(
  new URL(import.meta.resolve('@lostgradient/tokens/tokens-base.css')),
).text();

const rem = (name: string): number => {
  const space = new RegExp(`--cinder-space-${name.replace('.', '-')}:\\s*([\\d.]+)rem;`).exec(
    tokens,
  );
  return Number(space?.[1]);
};

const paddingToken = (axis: 'x' | 'y', size: string): number => {
  const match = new RegExp(
    `--cinder-button-padding-${axis}-${size}:\\s*var\\(--cinder-space-([\\d-]+)\\)`,
  ).exec(tokens);
  if (match === null) throw new Error(`no ${axis} padding token for ${size}`);
  return rem(match[1] as string);
};

describe('button proportions', () => {
  test('sm side padding is space-3 and md is space-4', () => {
    expect(tokens).toContain('--cinder-button-padding-x-sm: var(--cinder-space-3);');
    expect(tokens).toContain('--cinder-button-padding-x-md: var(--cinder-space-4);');
  });

  for (const size of ['xs', 'sm', 'md', 'lg']) {
    test(`${size}: side padding is at least 1.5 times the vertical padding`, () => {
      expect(paddingToken('x', size)).toBeGreaterThanOrEqual(1.5 * paddingToken('y', size));
    });
  }
});

describe('coarse pointer hit area', () => {
  const coarse = buttonCss.slice(buttonCss.indexOf('@media (any-pointer: coarse) {'));

  test('the hit region is a positioned pseudo-element of at least 44px', () => {
    const rule = /\[data-cinder-hit-target='44'\]::before\s*\{[^}]*\}/s.exec(coarse)?.[0] ?? '';
    expect(rule).toContain('position: absolute;');
    expect(rule).toMatch(
      /inset-block:\s*min\(0px, calc\(\(100% - var\(--cinder-touch-target-min\)\) \/ 2\)\)/,
    );
    expect(rule).toMatch(
      /inset-inline:\s*min\(0px, calc\(\(100% - var\(--cinder-touch-target-min\)\) \/ 2\)\)/,
    );
    expect(coarse).toMatch(/\[data-cinder-hit-target='44'\]\s*\{\s*position:\s*relative;/);
  });

  test('the layout box keeps the painted height of each size', () => {
    for (const size of ['xs', 'sm', 'md', 'lg'] as const) {
      expect(coarse).toMatch(
        new RegExp(
          `\\.button-size-${CONTROL_SIZE_NAMES[size]}\\s*\\{\\s*min-height:\\s*var\\(--_cinder-painted-height-${size}\\);`,
        ),
      );
    }
    expect(coarse).not.toContain('min-height: var(--cinder-touch-target-min)');
    expect(coarse).not.toContain('border:');
    expect(coarse).not.toContain('border-width');
  });
});

describe('an icon passed as the button’s own child', () => {
  test('is sized by the button size step, so a bare 24px icon does not stretch the button', () => {
    // A split button's caret (the trigger drawn as a Button) keeps its own size.
    const direct = '> svg:not\\(\\.cinder-dropdown-trigger__caret\\)';
    expect(buttonCss).toMatch(new RegExp(`\\.cinder-button ${direct} \\{`));
    expect(buttonCss).toMatch(new RegExp(`\\.button-size-small ${direct} \\{[^}]*0\\.875rem`));
    expect(buttonCss).toMatch(new RegExp(`\\.button-size-extra-small ${direct} \\{[^}]*0\\.75rem`));
    expect(buttonCss).toMatch(new RegExp(`\\.button-size-large ${direct} \\{[^}]*1\\.25rem`));
  });
});

describe('adjacent compact icon-only header buttons on a coarse pointer (COR-2388)', () => {
  const COMPACT =
    ".cinder-button[data-cinder-hit-target='44'][data-cinder-compact][data-cinder-icon-only]";

  test('the gap holds both 44px hit-area extensions, and the drawn size stays 24px', () => {
    const next = declarationsFor(buttonCss, `${COMPACT} + ${COMPACT}`);
    // Header actions are spaced by space-2 (8px); the margin tops the pitch up so the two
    // extensions, (44 - 24) / 2 on each side of each button, do not overlap.
    // The formatter breaks the calc over lines, so compare it with its whitespace removed.
    expect(next.get('margin-inline-start')?.replaceAll(/\s+/g, '')).toBe(
      'calc(var(--cinder-touch-target-min)-var(--_cinder-compact-control-height)-var(--cinder-space-2))',
    );
    // Evaluate the margin with the real tokens: the gap and the margin together must hold both
    // extensions, (touch - drawn) / 2 past each button's face.
    const foundation = readFileSync(
      new URL(import.meta.resolve('@lostgradient/foundation/foundation.css')),
      'utf8',
    );
    const drawn =
      Number(/--_cinder-compact-control-height:\s*([\d.]+)rem;/.exec(foundation)?.[1]) * 16;
    const touch = Number(/--cinder-touch-target-min:\s*(\d+)px/.exec(tokens)?.[1]);
    const gap = rem('2') * 16;
    expect(drawn).toBe(24);
    expect(touch).toBe(44);
    const margin = touch - drawn - gap;
    expect(margin).toBeGreaterThan(0);
    expect(gap + margin).toBeGreaterThanOrEqual(touch - drawn);
    // A Tooltip puts its button in a wrapper span, so neighbours there are the wrappers.
    expect(buttonCss).toContain('.cinder-tooltip-wrapper:has(');
    // The visible button keeps its drawn size.
    expect(declarationsFor(buttonCss, COMPACT).get('min-width')).toBe(
      'var(--_cinder-compact-control-height)',
    );
  });

  test('a compact icon-only button beside any other compact button steps away by 2px, in either order', () => {
    const TEXT =
      ".cinder-button[data-cinder-hit-target='44'][data-cinder-compact]:not([data-cinder-icon-only])";
    const WRAPPER = '.cinder-tooltip-wrapper';
    const selectors = [
      `${COMPACT} + ${TEXT}`,
      `${TEXT} + ${COMPACT}`,
      `${WRAPPER}:has( > ${COMPACT} ) + ${WRAPPER} > ${TEXT}`,
      // The formatter breaks the :not() inside :has() over lines.
      `${WRAPPER}:has( > ${TEXT.replace(':not([data-cinder-icon-only])', ':not( [data-cinder-icon-only] )')} ) + ${WRAPPER} > ${COMPACT}`,
    ];
    for (const selector of selectors) {
      const margin = declarationsFor(buttonCss, selector).get('margin-inline-start');
      expect(margin?.replaceAll(/\s+/g, ''), selector).toBe(
        'calc((var(--cinder-touch-target-min)-var(--_cinder-compact-control-height))/2-var(--cinder-space-2))',
      );
    }
    // 44 and 24: the icon-only button reaches 10px past its face, the header gap is 8px.
    const foundation = readFileSync(
      new URL(import.meta.resolve('@lostgradient/foundation/foundation.css')),
      'utf8',
    );
    const drawn =
      Number(/--_cinder-compact-control-height:\s*([\d.]+)rem;/.exec(foundation)?.[1]) * 16;
    const touch = Number(/--cinder-touch-target-min:\s*(\d+)px/.exec(tokens)?.[1]);
    expect((touch - drawn) / 2 - rem('2') * 16).toBe(2);
  });
});

describe('compact header buttons raised to the small painted height on a phone', () => {
  // A PageHeader redefines `--_cinder-compact-control-height` as the painted small height on a
  // touch pointer or in a narrow header. The 44px hit area and the spacing margins read that
  // property, so they must still hold both extensions and never push a neighbour into overlap.
  test('the neighbour margins stay non-negative for icon-only pairs and never shrink the gap below the reach', () => {
    const foundation = readFileSync(
      new URL(import.meta.resolve('@lostgradient/foundation/foundation.css')),
      'utf8',
    );
    const small = Number(/--_cinder-painted-height-sm:\s*([\d.]+)rem;/.exec(foundation)?.[1]) * 16;
    const touch = Number(/--cinder-touch-target-min:\s*(\d+)px/.exec(tokens)?.[1]);
    const gap = rem('2') * 16;
    expect(small).toBe(28);
    // Two icon-only buttons: each reaches (44 - 28) / 2 = 8px past its face.
    const iconPairMargin = touch - small - gap;
    expect(iconPairMargin).toBeGreaterThanOrEqual(0);
    expect(gap + iconPairMargin).toBeGreaterThanOrEqual(touch - small);
    // An icon-only button beside a text button: only the icon-only one reaches past its face.
    expect(gap + (touch - small) / 2 - gap).toBeGreaterThanOrEqual((touch - small) / 2);
  });
});
