/// <reference lib="dom" />
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

// COR-3622: the focus ring of a link in the title is whole, and a long title still truncates.

async function open(page: Page, theme: 'light' | 'dark', direction: 'ltr' | 'rtl', forced = false) {
  await page.addInitScript((value) => localStorage.setItem('browser-fixture-theme', value), theme);
  await page.emulateMedia({ colorScheme: theme, forcedColors: forced ? 'active' : 'none' });
  await resizeAndSettle(page, { width: 390, height: 700 });
  await page.goto(fixtureRoute('app-bar-linked-title'), { waitUntil: 'load' });
  await page.evaluate((value) => (document.documentElement.dir = value), direction);
  await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; }' });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

/** How far the focused link's ring reaches past each box that clips it, and what is cut. */
function ring(page: Page, testId: string) {
  return page.getByTestId(testId).evaluate((root) => {
    const link = root.querySelector<HTMLElement>('a.cinder-link')!;
    const style = getComputedStyle(link);
    const shadow = style.boxShadow
      .split(/,(?![^(]*\))/)
      .map((layer) => Number.parseFloat(layer.match(/(-?[\d.]+)px(?!.*px)/)?.[1] ?? '0'));
    const outline =
      style.outlineStyle === 'none' || style.outlineColor === 'rgba(0, 0, 0, 0)'
        ? 0
        : Number.parseFloat(style.outlineWidth) + Number.parseFloat(style.outlineOffset);
    const spread = Math.max(outline, ...(style.boxShadow === 'none' ? [0] : shadow));
    const box = link.getBoundingClientRect();
    const past: number[] = [];
    for (let node = link.parentElement; node; node = node.parentElement) {
      const own = getComputedStyle(node);
      if (own.overflowX === 'visible' && own.overflowY === 'visible') continue;
      const clip = node.getBoundingClientRect();
      past.push(
        clip.left - (box.left - spread),
        box.right + spread - clip.right,
        clip.top - (box.top - spread),
        box.bottom + spread - clip.bottom,
      );
    }
    const title = root
      .querySelector<HTMLElement>('.cinder-app-bar__title')!
      .getBoundingClientRect();
    return {
      spread,
      cut: Math.max(0, ...past),
      // What is hidden of the words, in whichever of the two boxes ends them.
      hidden: Math.max(
        ...[link, link.parentElement!].map((node) => node.scrollWidth - node.clientWidth),
      ),
      pastTitle: Math.max(title.left - box.left, box.right - title.right),
      pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      height: root.getBoundingClientRect().height,
    };
  });
}

for (const theme of ['light', 'dark'] as const) {
  for (const direction of ['ltr', 'rtl'] as const) {
    for (const forced of [false, true]) {
      const mode = `${theme} ${direction}${forced ? ' forced colors' : ''}`;
      test(`a linked title shows its whole ring in ${mode}`, async ({ page }) => {
        await open(page, theme, direction, forced);
        for (const testId of ['short', 'long', 'bare']) {
          const resting = await ring(page, testId);
          await page.keyboard.press('Shift');
          await page.getByTestId(testId).locator('a.cinder-link').focus();
          const focused = await ring(page, testId);
          expect.soft(focused.spread, `${testId} draws a ring`).toBeGreaterThan(0);
          expect.soft(focused.cut, `${testId} ring is not clipped`).toBeLessThanOrEqual(0);
          // The link box may use its own padding outside the title's room, never more.
          expect.soft(focused.pastTitle, `${testId} stays in its room`).toBeLessThanOrEqual(4);
          expect.soft(focused.pageOverflow, testId).toBeLessThanOrEqual(0);
          expect.soft(focused.height, `${testId} keeps the bar's height`).toBe(resting.height);
          if (testId === 'short') expect.soft(focused.hidden).toBeLessThanOrEqual(0);
          else expect.soft(focused.hidden, `${testId} truncates`).toBeGreaterThan(0);
        }
      });
    }
  }
}

// COR-3626: the back chevron points the way back in both directions.
const MIRRORED = 'matrix(-1, 0, 0, 1, 0, 0)';

for (const direction of ['ltr', 'rtl'] as const) {
  test(`the back chevron points the way back ${direction}`, async ({ page }) => {
    await open(page, 'light', direction);
    const glyph = (testId: string) =>
      page.getByTestId(testId).locator('.cinder-app-bar__leading svg');
    const turned = direction === 'rtl' ? MIRRORED : 'none';
    // `text` draws Back as a link, `back-button` as a button.
    await expect.soft(glyph('text')).toHaveCSS('transform', turned);
    await expect.soft(glyph('back-button')).toHaveCSS('transform', turned);
    await expect.soft(glyph('left-to-right-region')).toHaveCSS('transform', 'none');
    // An action's own icon is never mirrored.
    await expect
      .soft(page.getByTestId('long').locator('.cinder-app-bar__trailing svg'))
      .toHaveCSS('transform', 'none');
  });
}
