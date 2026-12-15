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

import { cinderSource } from '../styles/cinder-source.test-support.ts';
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

const modalCss = await Bun.file(cinderSource('components/modal/modal.css')).text();
const drawerCss = await Bun.file(cinderSource('components/drawer/drawer.css')).text();
const popoverCss = await Bun.file(cinderSource('components/popover/popover.css')).text();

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
    expect(panel.get('border') ?? panel.get('border-color')).toMatch(/--cinder-modal-edge/);
  });
});

/** The colour token the panel's own rule draws in each theme: one token, or a `light-dark()` pair. */
function panelEdgeTiers(): Record<'light' | 'dark', string> {
  let color: string | undefined;
  parse(modalCss).walkRules('.cinder-modal__panel', (rule) => {
    // The base rule, not the `@starting-style` or preference rules under the same selector.
    const parent = rule.parent;
    if (parent?.type !== 'atrule' || (parent as AtRule).name !== 'layer') return;
    rule.walkDecls(/^border(-color)?$/, (declaration) => {
      // The longhand after the shorthand wins; either may name the colour.
      const named = /(?:light-dark\(.+\)|var\(--cinder-(?!border-width)[\w-]*\))$/.exec(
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
    throw new Error(`The Modal panel edge names no colour token: ${String(color)}`);
  }
  return { light, dark };
}

/**
 * COR-2985: the panel's edge is a structural hairline: the border over the panel's fill, at most
 * 1.5:1 (the rubric's structural limit) against the surface drawn outside it. An open dialog is
 * never drawn beside a bare page: outside the panel is the page under the dimmed backdrop, so the
 * backdrop is composed over every surface the panel can sit on, a card or another dialog included.
 */
describe('Modal structural edge (COR-2985)', () => {
  const raised = readOklchToken('--cinder-surface-raised');
  const backdrop = readTranslucentToken('--cinder-overlay-backdrop');
  const surfaces = [
    '--cinder-surface-canvas',
    '--cinder-surface',
    '--cinder-surface-inset',
    '--cinder-surface-raised',
  ];
  // The browser rounds every composed channel to 8 bits, which can move a ratio by about 0.02:
  // the margin under the limit keeps rounding from deciding it.
  const limit = 1.5 - 0.05;
  const toRgb = (color: { l: number; c: number; h: number }) =>
    clampRgb(oklchToLinearSrgb(color.l, color.c, color.h));

  function edge(theme: 'light' | 'dark') {
    const ink = readTranslucentToken(panelEdgeTiers()[theme])[theme];
    return compositeOver(toRgb(ink), toRgb(raised[theme]), ink.alpha);
  }

  const contrast = (first: ReturnType<typeof edge>, second: ReturnType<typeof edge>) =>
    contrastRatio(relativeLuminance(first), relativeLuminance(second));

  for (const surface of surfaces) {
    test(`dark: the edge is quiet against ${surface} under the backdrop`, () => {
      const outside = compositeOver(
        toRgb(backdrop.dark),
        toRgb(readOklchToken(surface).dark),
        backdrop.dark.alpha,
      );
      expect(contrast(edge('dark'), outside)).toBeLessThanOrEqual(limit);
      expect(contrast(edge('dark'), outside), 'the edge still reads').toBeGreaterThanOrEqual(1.14);
    });
  }

  test('light: the thin edge still parts the white panel from the white page', () => {
    expect(readTranslucentToken(panelEdgeTiers().light).light).toEqual(
      readTranslucentToken('--cinder-border').light,
    );
    const onPage = contrast(edge('light'), toRgb(readOklchToken('--cinder-surface-canvas').light));
    expect(onPage).toBeGreaterThanOrEqual(1.14);
    expect(onPage).toBeLessThanOrEqual(1.5);
  });
});
