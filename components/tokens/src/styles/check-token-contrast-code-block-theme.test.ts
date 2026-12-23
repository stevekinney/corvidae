/**
 * `<CodeBlock surface="theme">` paints the block in the highlighter's own colors (COR-3470), so
 * what Cinder draws on that ground is mixed from those two colors in `code-block.css`. These tests
 * compute those mixes over Shiki's Night Owl, with the tone fills of both Cinder themes.
 */
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'bun:test';

import nightOwl from '@shikijs/themes/night-owl';

import type { Rgb } from '../tokens/runtime/contrast/index.ts';

import {
  AA_TEXT,
  clampRgb,
  contrastRatio,
  decodeSrgb,
  encodeSrgb,
  NON_TEXT,
  oklchToLinearSrgb,
  relativeLuminance,
} from '../tokens/runtime/contrast/index.ts';
import * as values from './check-token-contrast-test-values.ts';
import { cinderSource } from './cinder-source.test-support.ts';

const css = readFileSync(cinderSource('components/code-block/code-block.css'), 'utf8');
const rule = /\.cinder-code-block\.cinder-code-block--surface-theme \{([^}]*)\}/.exec(css)?.[1];

/** Gamma-encoded sRGB, the space `color-mix(in srgb, …)` interpolates in. */
type Encoded = readonly [number, number, number];

function fromHex(hex: string): Encoded {
  const channel = (offset: number): number => Number.parseInt(hex.slice(offset, offset + 2), 16);
  return [channel(1) / 255, channel(3) / 255, channel(5) / 255];
}

const mix = (first: Encoded, percent: number, second: Encoded): Encoded => {
  const at = (index: 0 | 1 | 2): number =>
    (first[index] * percent + second[index] * (100 - percent)) / 100;
  return [at(0), at(1), at(2)];
};

const luminance = ([r, g, b]: Encoded): number =>
  relativeLuminance([decodeSrgb(r), decodeSrgb(g), decodeSrgb(b)] satisfies Rgb);

const ratio = (first: Encoded, second: Encoded): number =>
  contrastRatio(luminance(first), luminance(second));

const background = fromHex(nightOwl.colors?.['editor.background'] ?? '');
const text = fromHex(nightOwl.colors?.['editor.foreground'] ?? '');

/** The share of `color` the theme rule mixes into the theme background for `property`. */
function share(property: string, color: string): number {
  const pattern = new RegExp(
    `${property}:\\s*color-mix\\(\\s*in srgb,\\s*var\\(${color}\\) (\\d+)%,\\s*` +
      'var\\(--_cinder-code-block-theme-background\\)\\s*\\)',
  );
  const found = pattern.exec(rule ?? '')?.[1];
  if (found === undefined)
    throw new Error(`The theme rule does not mix ${color} into ${property}.`);
  return Number(found);
}

const themeText = '--_cinder-code-block-theme-text';
const muted = mix(text, share('--_cinder-code-block-theme-muted', themeText), background);

describe('CodeBlock surface="theme" contrast over Night Owl', () => {
  it('grounds the block on the theme and colors what it draws there from the two colors', () => {
    expect(rule).toContain(
      '--cinder-code-block-background: var(--_cinder-code-block-theme-background);',
    );
    for (const [element, color] of [
      ['.cinder-code-block__annotation', themeText],
      ['.cinder-code-block__line::before', '--_cinder-code-block-theme-muted'],
      ['.cinder-copy-button', '--_cinder-code-block-theme-muted'],
    ]) {
      const painted = new RegExp(
        `\\.cinder-code-block--surface-theme[^{}]*${element?.replaceAll('.', '\\.')}[^{}]*\\{\\s*color: var\\(${color}\\);`,
      );
      expect(css, element).toMatch(painted);
    }
  });

  it('default code text, the label, line numbers and the copied mark clear AA', () => {
    expect(ratio(text, background), 'code text').toBeGreaterThanOrEqual(AA_TEXT);
    // The language label, the streaming status and the line numbers take the muted mix.
    expect(ratio(muted, background), 'label and line numbers').toBeGreaterThanOrEqual(AA_TEXT);
  });

  it('the copy icon clears 3 to 1 at rest, on hover and pressed', () => {
    expect(ratio(muted, background), 'at rest').toBeGreaterThanOrEqual(NON_TEXT);
    for (const wash of ['--_cinder-code-block-theme-hover', '--_cinder-code-block-theme-pressed']) {
      expect(
        ratio(text, mix(text, share(wash, themeText), background)),
        wash,
      ).toBeGreaterThanOrEqual(NON_TEXT);
    }
  });

  for (const scheme of ['light', 'dark'] as const) {
    it(`code on a highlighted line clears AA on its tint (${scheme})`, () => {
      const solid = values.readOklchToken('--cinder-accent-solid')[scheme];
      const fill = clampRgb(oklchToLinearSrgb(solid.l, solid.c, solid.h));
      const tint = mix(
        [encodeSrgb(fill[0]), encodeSrgb(fill[1]), encodeSrgb(fill[2])],
        share('--_cinder-code-block-theme-highlight', '--cinder-accent-solid'),
        background,
      );

      expect(ratio(text, tint)).toBeGreaterThanOrEqual(AA_TEXT);
    });
  }

  for (const tone of ['danger', 'warning', 'info']) {
    for (const scheme of ['light', 'dark'] as const) {
      it(`a ${tone} note, its line number and its code clear AA on the tint (${scheme})`, () => {
        const solid = values.readOklchToken(`--cinder-status-${tone}-solid`)[scheme];
        const fill = clampRgb(oklchToLinearSrgb(solid.l, solid.c, solid.h));
        const tint = mix(
          [encodeSrgb(fill[0]), encodeSrgb(fill[1]), encodeSrgb(fill[2])],
          share(`--_cinder-code-block-theme-${tone}`, `--cinder-status-${tone}-solid`),
          background,
        );

        expect(ratio(text, tint)).toBeGreaterThanOrEqual(AA_TEXT);
      });
    }
  }
});
