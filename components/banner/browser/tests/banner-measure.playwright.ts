/// <reference lib="dom" />
/**
 * A Banner's message keeps the readable measure and its action sits at the band's trailing edge: at
 * 1280px the action's right edge is within the band's end padding; a message of one line has its
 * capitals on the centre of the action's face (within a pixel), and a message of two lines is
 * taller than the face, so the action is centred on the row; at 375px the action drops below the
 * message. Measured in a browser on the `alignment` fixture's Unreachable preset (which carries a
 * retry action) and its `one-line` and `two-line` banners, in both themes.
 */

import { loadManifest } from '@lostgradient/testing';
import { test } from '@lostgradient/testing/playwright/component-page-fixture';
import { expect, type Locator } from '@playwright/test';
import { boxOf } from '../../../../testing/testing/src/playwright/first-line-alignment.ts';

const entry = loadManifest().find((candidate) => candidate.slug === 'banner');
const fixture = entry?.fixtures?.find((candidate) => candidate.name === 'alignment');

/** Sub-pixel rounding in layout. */
const TOLERANCE = 2;

/** The one-line centre line: the message's capitals against the action's face. */
const CENTRE_TOLERANCE = 1;

/** The vertical centre of the capitals of the message's first line, in page coordinates. */
async function firstLineCapitalsCentre(banner: Locator): Promise<number> {
  return banner.evaluate((root) => {
    const content = root.querySelector('.cinder-banner__content');
    if (!(content instanceof HTMLElement)) throw new Error('No message.');
    const first = content.querySelector('.cinder-banner__title') ?? content;
    // A zero-height inline box sits on the baseline; a 1cap one is the capitals' height.
    const baseline = document.createElement('span');
    baseline.style.cssText = 'display:inline-block;inline-size:0;block-size:0';
    const cap = document.createElement('span');
    cap.style.cssText = 'display:inline-block;inline-size:0;block-size:1cap';
    first.prepend(baseline, cap);
    const baselineY = baseline.getBoundingClientRect().bottom;
    const capHeight = cap.getBoundingClientRect().height;
    baseline.remove();
    cap.remove();
    return baselineY - capHeight / 2;
  });
}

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
        expect(bandBox.right - lastRight).toBeGreaterThanOrEqual(endInset - TOLERANCE);
        expect(action.left).toBeGreaterThanOrEqual(content.right - TOLERANCE);
      } else {
        expect(action.top).toBeGreaterThan(content.bottom - TOLERANCE);
      }
    });

    test(`a one-line message sits on the action's centre and a two-line one has the action centred on the row (${theme}, ${viewport.name})`, async ({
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
      const oneLine = page.locator('[data-testid="one-line"] .cinder-banner');
      const twoLine = page.locator('[data-testid="two-line"] .cinder-banner');
      await oneLine.locator('.cinder-banner__actions button').waitFor({ state: 'visible' });
      await twoLine.locator('.cinder-banner__actions button').waitFor({ state: 'visible' });
      const oneLineAction = await boxOf(oneLine.locator('.cinder-banner__actions button'));
      const twoLineContent = await boxOf(twoLine.locator('.cinder-banner__content'));
      const twoLineAction = await boxOf(twoLine.locator('.cinder-banner__actions button'));

      if (viewport.width >= 1280) {
        // The message is on one line, and its capitals are centred on the action's face.
        const capitals = await firstLineCapitalsCentre(oneLine);
        expect(Math.abs(oneLineAction.center - capitals)).toBeLessThanOrEqual(CENTRE_TOLERANCE);
        // The two-line message is taller than the face, so the action is centred on the row.
        const lineHeight = await twoLine
          .locator('.cinder-banner__content')
          .evaluate((element) => Number.parseFloat(getComputedStyle(element).lineHeight));
        expect(twoLineContent.bottom - twoLineContent.top).toBeGreaterThan(lineHeight * 1.5);
        // The text's own line boxes (a Range over the message), not the content box: the action is
        // within a pixel of the middle of the ink, and the ink fills the content box from its top,
        // so no space is added above the first line.
        const ink = await twoLine.locator('.cinder-banner__content').evaluate((element) => {
          const range = document.createRange();
          range.selectNodeContents(element);
          const rects = [...range.getClientRects()].filter((rect) => rect.height > 0);
          return {
            top: Math.min(...rects.map((rect) => rect.top)),
            bottom: Math.max(...rects.map((rect) => rect.bottom)),
            lines: new Set(rects.map((rect) => Math.round(rect.top))).size,
          };
        });
        expect(ink.lines).toBeGreaterThan(1);
        expect(Math.abs(twoLineAction.center - (ink.top + ink.bottom) / 2)).toBeLessThanOrEqual(
          CENTRE_TOLERANCE,
        );
        expect(Math.abs(ink.top - twoLineContent.top)).toBeLessThanOrEqual(CENTRE_TOLERANCE);
      } else {
        // A narrow banner puts the action under the message, in both banners.
        const oneLineContent = await boxOf(oneLine.locator('.cinder-banner__content'));
        expect(oneLineAction.top).toBeGreaterThan(oneLineContent.bottom - TOLERANCE);
        expect(twoLineAction.top).toBeGreaterThan(twoLineContent.bottom - TOLERANCE);
      }
    });
  }
}
