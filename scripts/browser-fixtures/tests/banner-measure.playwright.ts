/// <reference lib="dom" />
/**
 * A Banner's message keeps the readable measure and wraps evenly, and its action sits at the band's
 * trailing edge: at 1280px the action's right edge is within the band's end padding and it is
 * centred on the message; at 375px the action drops below the message. Measured in a browser on
 * the `alignment` fixture's Unreachable preset, which carries a retry action, in both themes.
 */

import { loadManifest } from '@lostgradient/testing';
import { test } from '@lostgradient/testing/playwright/component-page-fixture';
import { expect } from '@playwright/test';
import { boxOf } from './first-line-alignment.ts';

const entry = loadManifest().find((candidate) => candidate.slug === 'banner');
const fixture = entry?.fixtures?.find((candidate) => candidate.name === 'alignment');

/** Sub-pixel rounding in layout. */
const TOLERANCE = 2;

for (const theme of ['light', 'dark'] as const) {
  for (const viewport of [
    { name: 'desktop', width: 1280, height: 900 },
    { name: 'mobile', width: 375, height: 800 },
  ] as const) {
    test(`the banner action trails the message (${theme}, ${viewport.name})`, async ({
      componentPage,
    }) => {
      if (entry === undefined || fixture === undefined)
        throw new Error('No banner alignment fixture.');
      const page = await componentPage.open({
        entry,
        theme,
        viewport,
        fixtureName: 'alignment',
        fixtureContentHash: fixture.fixtureContentHash,
      });
      const banner = page.locator('[data-testid="unreachable"] .cinder-banner');
      const actions = banner.locator('.cinder-banner__actions');
      await actions.locator('button').first().waitFor({ state: 'visible' });
      const bandBox = await boxOf(banner);
      const content = await boxOf(banner.locator('.cinder-banner__content'));
      const action = await boxOf(actions);
      const dismiss = banner.locator('.cinder-banner__dismiss');
      // The band's end padding and border: the trailing edge of whatever sits last in the row.
      const endInset = await banner.evaluate((root) => {
        const style = getComputedStyle(root);
        return (
          Number.parseFloat(style.paddingInlineEnd) + Number.parseFloat(style.borderInlineEndWidth)
        );
      });
      const dismissBox = (await dismiss.count()) > 0 ? await boxOf(dismiss) : undefined;
      const lastRight = dismissBox === undefined ? action.right : dismissBox.right;

      if (viewport.width >= 1280) {
        // The row's last item ends within the band's end padding, not beside the capped message.
        expect(bandBox.right - lastRight).toBeLessThanOrEqual(endInset + TOLERANCE);
        expect(bandBox.right - lastRight).toBeGreaterThanOrEqual(-TOLERANCE);
        expect(action.left).toBeGreaterThanOrEqual(content.right - TOLERANCE);
        expect(Math.abs(action.center - content.center)).toBeLessThanOrEqual(TOLERANCE);
      } else {
        expect(action.top).toBeGreaterThan(content.bottom - TOLERANCE);
      }
    });
  }
}
