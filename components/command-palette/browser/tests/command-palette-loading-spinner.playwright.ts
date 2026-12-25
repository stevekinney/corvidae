/// <reference lib="dom" />
/**
 * COR-3578: the loading spinner turns inside its 16px slot without ever making the slot scroll. A
 * turning square reaches past its own box by its corners, so the slot is read all through a turn,
 * the diagonal included, by stepping the animation rather than waiting for it.
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test } from '@playwright/test';

test('the loading spinner never makes its slot scroll while it turns', async ({ page }) => {
  // Not snapshot mode, which stills every element's motion and would leave nothing to measure.
  const route = fixtureRoute('command-palette', {
    fixtureName: 'status-loading',
    snapshot: false,
  });
  await page.goto(route, { waitUntil: 'load' });
  const slot = page.locator('.cinder-command-palette__status-icon:visible');
  await expect(slot).toBeVisible();

  const read = await slot.evaluate((element) => {
    const turning = element
      .getAnimations({ subtree: true })
      .filter((animation) => animation.effect?.getTiming().iterations === Infinity);
    for (const animation of turning) animation.pause();
    const overflow: string[] = [];
    for (let step = 0; step < 16; step += 1) {
      for (const animation of turning) {
        const duration = Number(animation.effect!.getTiming().duration);
        animation.currentTime = (step / 16) * duration;
      }
      const width = element.scrollWidth - element.clientWidth;
      const height = element.scrollHeight - element.clientHeight;
      if (width > 0 || height > 0) overflow.push(`${step}/16 of a turn: ${width}px, ${height}px`);
    }
    return { turning: turning.length, client: element.clientWidth, overflow };
  });

  // A spinner that did not turn would pass the sizes without proving anything.
  expect(read.turning).toBeGreaterThan(0);
  expect(read.client).toBe(16);
  expect(read.overflow).toEqual([]);
});
