/// <reference lib="dom" />
/**
 * COR-3578: a turning mark never makes the box it sits in scroll. A turning square reaches past its
 * own box by its corners. Each case draws the component's shipped stylesheet over the markup the
 * component renders around its mark, and reads that box all through a turn.
 */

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
    box: '.cinder-restart-state__icon',
  },
  {
    name: 'MediaPlayer, loading',
    css: '@lostgradient/media-player/components/_internal/media-controls.css',
    markup: `<span class="cinder-media-controls__icon">${icon(16, 'cinder-media-controls__svg cinder-media-controls__svg--loading')}</span>`,
    box: '.cinder-media-controls__icon',
  },
  {
    name: 'ConnectionIndicator, connecting',
    css: '@lostgradient/connection-indicator/components/connection-indicator/connection-indicator.css',
    markup: `<span class="cinder-connection-indicator" data-cinder-status="connecting"><span class="cinder-connection-indicator__icon">${icon(13)}</span><span>Connecting</span></span>`,
    box: '.cinder-connection-indicator',
  },
  {
    name: 'SettingRow, saving',
    css: '@lostgradient/setting-row/components/setting-row/setting-row.css',
    markup: `<span class="cinder-setting-row__status-line" data-cinder-status="saving">${icon(14, 'cinder-setting-row__glyph cinder-setting-row__glyph--spinning')}Saving</span>`,
    box: '.cinder-setting-row__status-line',
  },
  {
    name: 'Steps, current status',
    css: '@lostgradient/steps/components/steps/steps.css',
    markup:
      '<ol class="cinder-steps" data-cinder-variant="status"><li><span class="cinder-steps__marker"><span class="cinder-steps__spinner"></span></span></li></ol>',
    box: '.cinder-steps__marker',
  },
  {
    name: 'Toggle, pending',
    css: '@lostgradient/toggle/components/toggle/toggle.css',
    markup:
      '<span class="cinder-toggle" data-cinder-pending><span class="cinder-toggle__thumb" style="inline-size: 20px; block-size: 20px"></span></span>',
    box: '.cinder-toggle__thumb',
  },
];

const page_ = `:root { --cinder-duration-spin: 1s; --cinder-space-2: 8px; --cinder-space-1-5: 6px; --cinder-text-sm: 14px; --cinder-text-xs: 12px; --cinder-leading-normal: 1.5; }
*, *::before, *::after { box-sizing: border-box; } body { font: 14px/1.5 sans-serif; padding: 40px; }`;

for (const { name, css, markup, box } of cases) {
  test(`${name}: the box around the turning mark never scrolls`, async ({ page }) => {
    await page.setContent(`<style>${page_}\n${stylesheet(css)}</style>${markup}`);
    const read = await page.locator(box).evaluate((element) => {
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
