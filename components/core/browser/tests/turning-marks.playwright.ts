/// <reference lib="dom" />
/**
 * COR-3578: a turning mark never makes a tight box around it scroll. A turning square reaches past
 * its own box by its corners, so each component clips it. Each case draws the component's shipped
 * stylesheet over its markup, puts a box exactly the mark's size around the part that clips, and
 * reads that box all through a turn.
 */

import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const stylesheet = (specifier: string): string =>
  readFileSync(require.resolve(specifier), 'utf8').replace(/@import[^;]+;/gu, '');

const icon = (size: number, className = ''): string =>
  `<svg class="${className}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M21 12a9 9 0 1 1-6.219-8.56"/></svg>`;

const tight = (markup: string): string => `<div class="tight">${markup}</div>`;

const cases = [
  {
    name: 'RestartState, restarting',
    css: '@lostgradient/restart-state/components/restart-state/restart-state.css',
    markup: `<div class="cinder-restart-state__card" data-cinder-phase="restarting">${tight(`<span class="cinder-restart-state__icon">${icon(18)}</span>`)}</div>`,
  },
  {
    name: 'MediaPlayer, loading',
    css: '@lostgradient/media-player/components/_internal/media-controls.css',
    markup: tight(
      `<span class="cinder-media-controls__icon">${icon(16, 'cinder-media-controls__svg cinder-media-controls__svg--loading')}</span>`,
    ),
  },
  {
    name: 'ConnectionIndicator, connecting',
    css: '@lostgradient/connection-indicator/components/connection-indicator/connection-indicator.css',
    markup: `<span class="cinder-connection-indicator" data-cinder-status="connecting">${tight(`<span class="cinder-connection-indicator__icon">${icon(16)}</span>`)}</span>`,
  },
  {
    name: 'SettingRow, saving',
    css: '@lostgradient/setting-row/components/setting-row/setting-row.css',
    markup: tight(
      `<span class="cinder-setting-row__status-line" data-cinder-status="saving">${icon(14, 'cinder-setting-row__glyph cinder-setting-row__glyph--spinning')}</span>`,
    ),
  },
  {
    name: 'Steps, current status',
    css: '@lostgradient/steps/components/steps/steps.css',
    markup: `<ol class="cinder-steps" data-cinder-variant="status"><li>${tight('<span class="cinder-steps__marker"><span class="cinder-steps__spinner"></span></span>')}</li></ol>`,
  },
  {
    name: 'Toggle, pending',
    css: '@lostgradient/toggle/components/toggle/toggle.css',
    markup: `<span class="cinder-toggle" data-cinder-pending>${tight('<span class="cinder-toggle__thumb" style="inline-size: 16px; block-size: 16px"></span>')}</span>`,
  },
];

const base = `:root { --cinder-duration-spin: 1s; }
*, *::before, *::after { box-sizing: border-box; }
body { padding: 40px; }`;

// After the component's own rules: the tight box is the size of what it holds, and nothing moves.
const tightBox = `.tight { display: flex; inline-size: max-content; line-height: 0; }
.tight > * { position: relative !important; inset: auto !important; margin: 0 !important; }
/* The thumb is placed by a transform, which the tight box does not want. */
.tight > .cinder-toggle__thumb { transform: none !important; }`;

for (const { name, css, markup } of cases) {
  test(`${name}: a tight box around the turning mark never scrolls`, async ({ page }) => {
    await page.setContent(`<style>${base}\n${stylesheet(css)}\n${tightBox}</style>${markup}`);
    const read = await page.locator('.tight').evaluate((element) => {
      const turning = element
        .getAnimations({ subtree: true })
        .filter((animation) => animation.effect?.getTiming().iterations === Infinity);
      for (const animation of turning) animation.pause();
      let overflow = 0;
      for (let step = 0; step < 16; step += 1) {
        for (const animation of turning) {
          const duration = Number(animation.effect!.getTiming().duration);
          animation.currentTime = (step / 16) * duration;
        }
        overflow = Math.max(
          overflow,
          element.scrollWidth - element.clientWidth,
          element.scrollHeight - element.clientHeight,
        );
      }
      return { turning: turning.length, overflow };
    });

    expect(read.turning).toBeGreaterThan(0);
    expect(read.overflow).toBe(0);
  });
}
