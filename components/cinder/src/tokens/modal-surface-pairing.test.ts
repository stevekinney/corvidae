/**
 * COR-2448 AC6: in light, the Modal surface is the popover white.
 *
 * The pairing is by token: the dialog paints every one of its surfaces (panel, header, body,
 * footer, docked sheet) with the token a popover paints with, `--cinder-surface-raised`, and never
 * with the canvas or the inset band. The light theme's value for that token is read from the
 * resolved context, so the test fails if either side of the pairing drifts.
 */

import { describe, expect, test } from 'bun:test';
import { parse, type AtRule } from 'postcss';

import {
  readJsonRecord,
  readOklchToken,
  readTranslucentToken,
} from '../styles/token-contrast-test-readers.ts';
import {
  clampRgb,
  compositeOver,
  contrastRatio,
  oklchToLinearSrgb,
  relativeLuminance,
} from './runtime/contrast/index.ts';

const modalCss = await Bun.file(new URL('../components/modal/modal.css', import.meta.url)).text();
const drawerCss = await Bun.file(
  new URL('../components/drawer/drawer.css', import.meta.url),
).text();
const popoverCss = await Bun.file(
  new URL('../components/popover/popover.css', import.meta.url),
).text();

/** Every `background` value a rule of `css` declares, keyed by its selector. */
function backgrounds(css: string): Map<string, string> {
  const result = new Map<string, string>();
  parse(css).walkRules((rule) => {
    rule.walkDecls('background', (declaration) => {
      result.set(rule.selector, declaration.value);
    });
  });
  return result;
}

function lightValue(property: string): number[] | undefined {
  const context = readJsonRecord(import.meta.dirname, 'resolved', 'light.json');
  for (const token of Object.values(context)) {
    const { $value: value, $extensions: extensions } = token as {
      $value?: { components?: number[] };
      $extensions?: { 'com.lostgradient.cinder'?: { cssProperty?: string } };
    };
    if (extensions?.['com.lostgradient.cinder']?.cssProperty === property) {
      return value?.components;
    }
  }
  return undefined;
}

describe('Modal surface pairing (COR-2448 AC6)', () => {
  test('the Modal paints with the token the popover paints with', () => {
    const popover = backgrounds(popoverCss).get('.cinder-popover');
    expect(popover).toBe('var(--cinder-surface-raised)');
    const modal = backgrounds(modalCss);
    for (const selector of [
      '.cinder-modal__panel',
      '.cinder-modal__header',
      '.cinder-modal__body',
      '.cinder-modal__footer',
      ".cinder-modal[data-cinder-sheet='docked'] .cinder-modal__panel",
    ]) {
      expect(modal.get(selector), selector).toBe(popover);
    }
  });

  // The Drawer is the same sheet in the same dark theme: a bottom drawer and a docked dialog must
  // not paint two different surfaces (header and body on the page surface under a lighter strip).
  test('the Drawer paints every one of its surfaces with the Modal token', () => {
    const popover = backgrounds(popoverCss).get('.cinder-popover');
    const drawer = backgrounds(drawerCss);
    for (const selector of [
      '.cinder-drawer__panel',
      '.cinder-drawer__header',
      '.cinder-drawer__body',
      '.cinder-drawer__footer',
      '.cinder-drawer__peek',
    ]) {
      expect(drawer.get(selector), selector).toBe(popover);
    }
  });

  // COR-2697: the light page is white too, so the raised sheet parts from it by its border and
  // shadow, not by fill.
  test('in light that token is the popover white, parted from the white page by its border', () => {
    expect(lightValue('--cinder-surface-raised')).toEqual([1, 0, 255]);
    expect(lightValue('--cinder-surface-canvas')).toEqual([1, 0, 255]);
    const panel = new Map<string, string>();
    parse(modalCss).walkRules('.cinder-modal__panel', (rule) => {
      rule.walkDecls((declaration) => {
        panel.set(declaration.prop, declaration.value);
      });
    });
    expect(panel.get('border') ?? panel.get('border-color')).toMatch(/--cinder-border/);
  });
});

/** The border tier the panel's own rule draws in each theme: a token, or a `light-dark()` pair. */
function panelEdgeTiers(): Record<'light' | 'dark', string> {
  let color: string | undefined;
  parse(modalCss).walkRules('.cinder-modal__panel', (rule) => {
    // The base rule, not the `@starting-style` or preference rules under the same selector.
    const parent = rule.parent;
    if (parent?.type !== 'atrule' || (parent as AtRule).name !== 'layer') return;
    rule.walkDecls(/^border(-color)?$/, (declaration) => {
      // The longhand after the shorthand wins; either may name the colour.
      const named = /(?:light-dark\(.+\)|var\(--cinder-border(?!-width)[\w-]*\))$/.exec(
        declaration.value,
      );
      color = named?.[0] ?? color;
    });
  });
  const pair = /^light-dark\(var\((--[\w-]+)\), var\((--[\w-]+)\)\)$/.exec(color ?? '');
  const single = /^var\((--[\w-]+)\)$/.exec(color ?? '');
  const light = pair?.[1] ?? single?.[1];
  const dark = pair?.[2] ?? single?.[1];
  if (light === undefined || dark === undefined) {
    throw new Error(`The Modal panel edge names no border token: ${String(color)}`);
  }
  return { light, dark };
}

/**
 * COR-2985: the panel's edge is a structural hairline, measured as the design-review probe
 * measures it: the border over the panel's fill, against the surface the dialog stands in, to two
 * decimals. The rubric's limit for a structural border is 1.5:1.
 */
describe('Modal structural edge (COR-2985)', () => {
  const raised = readOklchToken('--cinder-surface-raised');
  const outside = ['--cinder-surface-canvas', '--cinder-surface', '--cinder-surface-inset'];

  function edgeContrast(theme: 'light' | 'dark', surface: string): number {
    const ink = readTranslucentToken(panelEdgeTiers()[theme])[theme];
    const toRgb = (color: { l: number; c: number; h: number }) =>
      clampRgb(oklchToLinearSrgb(color.l, color.c, color.h));
    const edge = compositeOver(toRgb(ink), toRgb(raised[theme]), ink.alpha);
    const ground = toRgb(readOklchToken(surface)[theme]);
    const ratio = contrastRatio(relativeLuminance(edge), relativeLuminance(ground));
    return Math.round(ratio * 100) / 100;
  }

  for (const surface of outside) {
    test(`dark: the edge is at most 1.5:1 against ${surface}`, () => {
      expect(edgeContrast('dark', surface)).toBeLessThanOrEqual(1.5);
    });
  }

  test('light: the thin edge still parts the white panel from the white page', () => {
    expect(panelEdgeTiers().light).toBe('--cinder-border');
    expect(edgeContrast('light', '--cinder-surface-canvas')).toBeGreaterThanOrEqual(1.14);
    expect(edgeContrast('light', '--cinder-surface-canvas')).toBeLessThanOrEqual(1.5);
  });
});
