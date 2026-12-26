/**
 * The unfilled channel of a bar (Progress, Meter, a ring chart, an AttemptsIndicator, a Sparkbar)
 * is `--cinder-fill-track`. It used to be `surface.inset`, which sat 1.14:1 from the white page and
 * 1.05:1 from the dark surface, so at 0% the bar had no visible extent. The track is a share of a
 * whole, not a boundary, so it is held to "clearly visible" rather than 3:1; a rail that is itself
 * the control's boundary (a Slider) is drawn with `border.control`, which does clear 3:1.
 */
import { describe, expect, it } from 'bun:test';

import { contrastRatio, NON_TEXT, wcagLuminance } from '../tokens/runtime/contrast/index.ts';
import * as values from './check-token-contrast-test-values.ts';
import { cinderSource } from './cinder-source.test-support.ts';

const fillTrack = values.readOklchToken('--cinder-fill-track');

// The lowest ratio the track measures on any surface in light is 2.3:1 (on white). Loupe audit
// round three, 2026-12-16: at 82% lightness (1.75:1) attempt dots, sparkbar tracks and a spinner
// ring still read as missing on a white page, so the light track was 78% (2.0:1). Round four,
// 2026-12-17: an unfilled Meter track still failed to clear a non-text read on white and tinted
// surfaces, so it is 74% (2.31:1) and the floor 2.2.
const TRACK_FLOOR = 2.2;
// Loupe audit round two, 2026-12-16: at 38% the dark track measured 1.66:1 on the raised surface and
// meter, quota and progress channels vanished. At 46% the lowest ratio is 2.2:1.
const DARK_TRACK_FLOOR = 2.0;

describe('the bar track', () => {
  const surfaces = {
    canvas: values.bg,
    surface: values.surface,
    raised: values.surfaceRaised,
  } as const;

  for (const arm of ['light', 'dark'] as const) {
    for (const [name, ground] of Object.entries(surfaces)) {
      it(`${arm}: fill.track is clearly visible on ${name}`, () => {
        const ratio = contrastRatio(wcagLuminance(fillTrack[arm]), wcagLuminance(ground[arm]));
        expect(ratio).toBeGreaterThanOrEqual(arm === 'dark' ? DARK_TRACK_FLOOR : TRACK_FLOOR);
      });
    }

    it(`${arm}: fill.track is clearly visible where surface.inset used to be the track`, () => {
      const before = contrastRatio(
        wcagLuminance(values.surfaceInset[arm]),
        wcagLuminance(values.surface[arm]),
      );
      const after = contrastRatio(
        wcagLuminance(fillTrack[arm]),
        wcagLuminance(values.surface[arm]),
      );
      expect(before).toBeLessThan(1.2);
      expect(after).toBeGreaterThanOrEqual(1.7);
    });
  }

  it('the quiet track is fainter than the track and still visible on every surface', () => {
    const quiet = values.readTranslucentToken('--cinder-fill-track-quiet');
    for (const arm of ['light', 'dark'] as const) {
      for (const ground of Object.values(surfaces)) {
        const ratio = values.translucentContrastOn(quiet[arm], ground[arm]);
        expect(ratio).toBeGreaterThanOrEqual(1.2);
        expect(ratio).toBeLessThan(
          contrastRatio(wcagLuminance(fillTrack[arm]), wcagLuminance(ground[arm])),
        );
      }
    }
  });

  it('a slider rail (border.control) reaches 3:1 on the page in both themes', () => {
    for (const arm of ['light', 'dark'] as const) {
      expect(
        values.translucentContrastOn(values.borderControl[arm], values.surface[arm]),
      ).toBeGreaterThanOrEqual(NON_TEXT);
    }
  });
});

describe('components that draw a track read the token', () => {
  const read = (path: string) => Bun.file(cinderSource(path)).text();

  it('draws every bar and ring channel with fill.track', async () => {
    expect(await read('components/progress/progress.css')).not.toContain('--cinder-surface-inset');
    expect(await read('components/meter/meter.css')).not.toContain('--cinder-surface-inset');
    expect(await read('components/ring-chart/ring-chart.css')).not.toContain(
      '--cinder-surface-inset',
    );
    expect(await read('components/progress/progress.css')).toContain('var(--cinder-fill-track)');
    expect(await read('components/ring-chart/ring-chart.css')).toContain(
      'var(--cinder-fill-track)',
    );
  });

  // Track token assertion (Loupe audit decisions, 2026-12-15). Catches the invisible-track defect
  // class: a bar channel painted with `surface.inset`, which sits about 1.05:1 from the surface.
  // Review on 2027-03-15: it stays only if it has caught a new consumer by then.
  it('every track consumer reads fill.track and none paints a bar channel with surface.inset', async () => {
    for (const component of ['progress', 'meter', 'ring-chart', 'sparkbar']) {
      const css = await read(`components/${component}/${component}.css`);
      expect(css, `${component} reads fill.track`).toContain('var(--cinder-fill-track)');
      expect(css, `${component} does not paint with surface.inset`).not.toContain(
        '--cinder-surface-inset',
      );
    }
    // The attempts indicator draws an empty segment as a hollow ring in the contrast border (round
    // four), not a track fill, so it reads no fill.track; it still never paints with surface.inset.
    const attempts = await read('components/attempts-indicator/attempts-indicator.css');
    expect(attempts).toContain('var(--cinder-border-contrast)');
    expect(attempts).not.toContain('--cinder-surface-inset');
  });

  it('draws a slider rail with the control edge', async () => {
    const slider = await read('components/slider/slider.css');
    expect(slider).toMatch(/__track \{[^}]*background: var\(--cinder-border-control\);/);
  });
});
