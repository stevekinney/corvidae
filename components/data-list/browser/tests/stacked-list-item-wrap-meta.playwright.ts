/// <reference lib="dom" />
import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test } from '@playwright/test';

test('block facts stay inside their row and above the next activation area', async ({ page }) => {
  await resizeAndSettle(page, { width: 375, height: 800 });
  await page.goto(fixtureRoute('stacked-list-item', { fixtureName: 'block-facts' }));
  const rows = page.locator('[data-testid="wrap-meta-blocks"] .cinder-stacked-list-item');
  await expect(rows).toHaveCount(2);
  await expect(rows.first().locator('.cinder-stacked-list-item__meta')).toHaveCSS(
    '-webkit-line-clamp',
    'none',
  );
  await expect(
    page.locator('[data-testid="clamped-meta"] .cinder-stacked-list-item__meta'),
  ).toHaveCSS('-webkit-line-clamp', '2');
  const first = await rows.nth(0).boundingBox();
  const fact = await rows.nth(0).locator('.fact').last().boundingBox();
  const next = await rows.nth(1).boundingBox();
  expect(first).not.toBeNull();
  expect(fact).not.toBeNull();
  expect(next).not.toBeNull();
  expect(fact!.y + fact!.height).toBeLessThanOrEqual(first!.y + first!.height);
  expect(fact!.y + fact!.height).toBeLessThanOrEqual(next!.y);
});

for (const width of [320, 375] as const) {
  test.describe(`wrap-meta at ${width}px with a coarse pointer`, () => {
    test.use({ viewport: { width, height: 800 }, hasTouch: true, isMobile: true });

    test('every meta continuation starts at the title edge', async ({ page }, testInfo) => {
      await page.goto(fixtureRoute('stacked-list-item', { fixtureName: 'wrap-meta' }), {
        waitUntil: 'load',
      });
      const row = page.locator('[data-testid="wrap-meta"] .cinder-stacked-list-item');
      await expect(row).toBeVisible();
      await page.evaluate(() => document.fonts.ready.then(() => undefined));

      const read = await row.evaluate((element, viewportWidth) => {
        const meta = element.querySelector('.cinder-stacked-list-item__meta');
        const title = element.querySelector('.cinder-stacked-list-item__title');
        const inline = element.querySelector('.cinder-stacked-list-item__status-inline');
        const column = element.querySelector(
          '.cinder-stacked-list-item__layout > .cinder-stacked-list-item__status',
        );
        if (!meta || !title) throw new Error('Missing wrap-meta fixture text');
        const range = document.createRange();
        range.selectNodeContents(meta);
        const fragments = [...range.getClientRects()]
          .filter((rect) => rect.width > 0 && rect.height > 0)
          .map(({ left, top, height }) => ({ left, top, middle: top + height / 2 }));
        return {
          viewportWidth,
          matchesViewport: matchMedia(`(width: ${viewportWidth}px)`).matches,
          rowWidth: element.getBoundingClientRect().width,
          coarsePointer: matchMedia('(pointer: coarse)').matches,
          titleLeft: title.getBoundingClientRect().left,
          inlineBottom: inline?.getBoundingClientRect().bottom,
          inlineShown: inline !== null && getComputedStyle(inline).display !== 'none',
          columnDrawn: column !== null,
          statusImages: element.querySelectorAll('[role="img"][aria-label^="Check not met"]')
            .length,
          fragmentCount: fragments.length,
          fragments,
        };
      }, width);
      await testInfo.attach('wrap-meta geometry.json', {
        body: JSON.stringify(read, null, 2),
        contentType: 'application/json',
      });
      await testInfo.attach('wrap-meta row.png', {
        body: await row.screenshot(),
        contentType: 'image/png',
      });

      expect(read.matchesViewport).toBe(true);
      expect(read.coarsePointer).toBe(true);
      expect(read.inlineShown).toBe(true);
      expect(read.columnDrawn).toBe(false);
      expect(read.statusImages).toBe(1);
      expect(new Set(read.fragments.map(({ top }) => top)).size).toBeGreaterThanOrEqual(2);
      for (const [index, fragment] of read.fragments.entries()) {
        // The first fragment shares the status line only when their vertical boxes overlap.
        if (index === 0 && fragment.middle <= (read.inlineBottom ?? 0)) continue;
        expect(Math.abs(fragment.left - read.titleLeft)).toBeLessThanOrEqual(0.5);
      }
    });
  });
}

for (const width of [320, 375] as const) {
  test(`with a trailing action at ${String(width)}px, line two wraps beside the action and never runs under it`, async ({
    page,
  }) => {
    await resizeAndSettle(page, { width, height: 800 });
    await page.goto(fixtureRoute('stacked-list-item', { fixtureName: 'wrap-meta' }), {
      waitUntil: 'load',
    });
    const row = page.locator('[data-testid="wrap-meta-action"] .cinder-stacked-list-item');
    await row.waitFor({ state: 'visible' });
    const read = await row.evaluate((element) => {
      const box = (selector: string) => {
        const found = element.querySelector(selector);
        if (!found) return null;
        const { top, bottom, left, right } = found.getBoundingClientRect();
        return { top, bottom, left, right };
      };
      return {
        lineTwo: box('.cinder-stacked-list-item__line-two'),
        trailing: box('.cinder-stacked-list-item__trailing'),
        statusImages: element.querySelectorAll('[role="img"][aria-label^="Check not met"]').length,
      };
    });
    const { lineTwo, trailing } = read;
    expect(read.statusImages).toBe(1);
    expect(lineTwo).not.toBeNull();
    expect(trailing).not.toBeNull();
    // The two boxes do not intersect: line two ends before the actions' column starts, or the
    // actions sit on a line of their own.
    const intersects =
      lineTwo!.left < trailing!.right &&
      trailing!.left < lineTwo!.right &&
      lineTwo!.top < trailing!.bottom &&
      trailing!.top < lineTwo!.bottom;
    expect(intersects).toBe(false);
  });
}
