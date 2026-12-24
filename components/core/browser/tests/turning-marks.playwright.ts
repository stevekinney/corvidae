/// <reference lib="dom" />
/**
 * COR-3578: a turning mark never makes the slot it sits in scroll. A turning box reaches past
 * itself by its corners, so what turns stays inside a still box. Each case draws the component's
 * shipped stylesheet over the markup the component renders around its mark, and reads that slot's
 * own scroll size all through a turn.
 */

import { turningReach } from '@lostgradient/testing/playwright/turning-geometry';
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const stylesheet = (specifier: string): string =>
  readFileSync(require.resolve(specifier), 'utf8').replace(/@import[^;]+;/gu, '');

const icon = (size: number, className = ''): string =>
  `<svg class="${className}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M21 12a9 9 0 1 1-6.219-8.56"/></svg>`;

const cases = [
  {
    name: 'RestartState, restarting',
    css: '@lostgradient/restart-state/components/restart-state/restart-state.css',
    markup: `<div class="cinder-restart-state__card" data-cinder-phase="restarting"><h2 class="cinder-restart-state__title"><span class="cinder-restart-state__icon">${icon(18)}</span>Restarting</h2></div>`,
    slot: '.cinder-restart-state__icon',
  },
  {
    name: 'MediaPlayer, loading',
    css: '@lostgradient/media-player/components/_internal/media-controls.css',
    markup: `<span class="cinder-media-controls__icon">${icon(16, 'cinder-media-controls__svg cinder-media-controls__svg--loading')}</span>`,
    slot: '.cinder-media-controls__icon',
  },
  {
    name: 'ConnectionIndicator, connecting',
    css: '@lostgradient/connection-indicator/components/connection-indicator/connection-indicator.css',
    markup: `<span class="cinder-connection-indicator" data-cinder-status="connecting"><span class="cinder-connection-indicator__icon">${icon(16)}</span><span>Connecting</span></span>`,
    slot: '.cinder-connection-indicator__icon',
  },
  {
    name: 'Steps, current status',
    css: '@lostgradient/steps/components/steps/steps.css',
    markup:
      '<ol class="cinder-steps" data-cinder-variant="status"><li><span class="cinder-steps__marker"><span class="cinder-steps__spinner"></span></span></li></ol>',
    slot: '.cinder-steps__marker',
  },
];

const base = `:root { --cinder-duration-spin: 1s; }
*, *::before, *::after { box-sizing: border-box; }
body { padding: 40px; }`;

for (const { name, css, markup, slot } of cases) {
  test(`${name}: the slot of the turning mark never scrolls`, async ({ page }) => {
    await page.setContent(`<style>${base}\n${stylesheet(css)}</style>${markup}`);
    const read = await page.locator(slot).evaluate((element) => {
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
    // Nothing is cut off either: what turns stays within the svg's inscribed circle.
    for (const svg of await page.locator(`${slot} svg`).all()) {
      expect(await turningReach(svg)).toBeLessThanOrEqual(1);
    }
  });
}
