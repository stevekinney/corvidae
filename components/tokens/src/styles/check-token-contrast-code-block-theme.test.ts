/**
 * `<CodeBlock surface="theme">` paints the block in the highlighter's own colors (COR-3470), so
 * what Cinder draws on that ground is mixed from those two colors in `code-block.css`. These tests
 * compute those mixes over Shiki's Night Owl, with the tone fills of both Cinder themes.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { Glob } from 'bun';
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

/** The parts of a Shiki theme module read here. */
type Theme = {
  type?: string;
  bg?: string;
  fg?: string;
  colors?: Record<string, string>;
  tokenColors?: { settings?: { foreground?: string } }[];
  settings?: { settings?: { foreground?: string } }[];
};

/** Gamma-encoded sRGB, the space `color-mix(in srgb, …)` interpolates in. */
type Encoded = readonly [number, number, number];

function fromHex(hex: string): Encoded {
  const full = hex.length < 6 ? hex.replaceAll(/[0-9a-f]/gi, (digit) => digit + digit) : hex;
  const channel = (offset: number): number => Number.parseInt(full.slice(offset, offset + 2), 16);
  return [channel(1) / 255, channel(3) / 255, channel(5) / 255];
}

/** Oklab lightness, the `l` that `oklch(from …)` reads. */
function oklabLightness([r, g, b]: Encoded): number {
  const [red, green, blue] = [decodeSrgb(r), decodeSrgb(g), decodeSrgb(b)];
  const long = Math.cbrt(0.4122214708 * red + 0.5363325363 * green + 0.0514459929 * blue);
  const medium = Math.cbrt(0.2119034982 * red + 0.6806995451 * green + 0.1073969566 * blue);
  const short = Math.cbrt(0.0883024619 * red + 0.2817188376 * green + 0.6299787005 * blue);
  return 0.2104542553 * long + 0.793617785 * medium - 0.0040720468 * short;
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

  it('the highlight bar is the theme text, which clears 3 to 1 on the ground and the tint', () => {
    expect(css).toMatch(
      /\.cinder-code-block__annotation--highlighted\s*\)::after \{\s*background: var\(--_cinder-code-block-theme-text\);/,
    );
    expect(ratio(text, background)).toBeGreaterThanOrEqual(NON_TEXT);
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

  it('every token color on a marked line clears AA, in every bundled theme', async () => {
    const folder = dirname(Bun.resolveSync('@shikijs/themes/night-owl', import.meta.dir));
    const files = [...new Glob('*.mjs').scanSync(folder)].filter((file) => file !== 'index.mjs');
    expect(files.length).toBeGreaterThan(50);

    const tints = ['highlight', 'danger', 'warning', 'info'].flatMap((tone) => {
      const token =
        tone === 'highlight' ? '--cinder-accent-solid' : `--cinder-status-${tone}-solid`;
      const percent = share(`--_cinder-code-block-theme-${tone}`, token);
      return (['light', 'dark'] as const).map((scheme) => {
        const solid = values.readOklchToken(token)[scheme];
        const [r, g, b] = clampRgb(oklchToLinearSrgb(solid.l, solid.c, solid.h));
        const fill: Encoded = [encodeSrgb(r), encodeSrgb(g), encodeSrgb(b)];
        return { name: `${tone} (${scheme})`, fill, percent };
      });
    });

    // Without a rule that repaints a marked line, each token keeps the color the theme gave it.
    const repainted =
      /\.cinder-code-block__line:where\([^)]*\)\s+\*[^{}]*\{\s*color: var\(--_cinder-code-block-theme-marked\) !important;/.test(
        css,
      );
    const threshold = Number(
      /--_cinder-code-block-theme-marked: oklch\(\s*from var\(--_cinder-code-block-theme-background\) clamp\(0, calc\(\(([\d.]+) - l\) \* 1000\), 1\) 0 0\s*\);/.exec(
        css,
      )?.[1],
    );

    const failures: string[] = [];
    for (const file of files) {
      const theme = ((await import(join(folder, file))) as { default: Theme }).default;
      const light = theme.type === 'light';
      const ground = fromHex(
        theme.colors?.['editor.background'] ?? theme.bg ?? (light ? '#ffffff' : '#1e1e1e'),
      );
      const foreground = fromHex(
        theme.colors?.['editor.foreground'] ?? theme.fg ?? (light ? '#333333' : '#bbbbbb'),
      );
      const marked: Encoded = oklabLightness(ground) < threshold ? [1, 1, 1] : [0, 0, 0];
      const tokens = (theme.tokenColors ?? theme.settings ?? [])
        .map((entry) => entry.settings?.foreground)
        .filter((color): color is string => color?.startsWith('#') === true);
      const drawn = repainted ? [marked] : [foreground, ...tokens.map(fromHex)];
      for (const tint of tints) {
        const under = mix(tint.fill, tint.percent, ground);
        const worst = Math.min(...drawn.map((color) => ratio(color, under)));
        if (!(worst >= AA_TEXT)) failures.push(`${file} ${tint.name}: ${worst.toFixed(2)}`);
      }
    }
    expect(failures).toEqual([]);
  });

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
