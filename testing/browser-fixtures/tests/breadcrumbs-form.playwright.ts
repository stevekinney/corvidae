/// <reference lib="dom" />

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test, type Locator, type Page } from '@playwright/test';

async function bounds(locator: Locator) {
  const box = await locator.boundingBox();
  if (box === null) throw new Error('Expected a visible breadcrumb trail or label.');
  return box;
}

async function expectMonospace(label: Locator) {
  await expect(label).toBeVisible();
  const fonts = await label.evaluate((element) => {
    const style = getComputedStyle(element);
    const normalize = (family: string) => family.replace(/[\s"']/gu, '');
    return {
      label: normalize(style.fontFamily),
      token: normalize(style.getPropertyValue('--cinder-font-mono')),
    };
  });
  expect(fonts.token).not.toBe('');
  expect(fonts.label).toBe(fonts.token);
}

async function openTrails(page: Page, phoneLayout: 'inline' | 'stacked') {
  await page.goto(`${fixtureRoute('breadcrumbs')}&phoneLayout=${phoneLayout}`, {
    waitUntil: 'load',
  });
  const trail = page.getByRole('navigation', { name: 'Run trail' });
  await expect(trail).toBeVisible();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  return trail;
}

for (const width of [1280, 375]) {
  const hasTouch = width === 375;
  test.describe(`Breadcrumbs form at ${width}px`, () => {
    test.use({ viewport: { width, height: 800 }, hasTouch, isMobile: hasTouch });

    for (const phoneLayout of ['inline', 'stacked'] as const) {
      for (const theme of ['light', 'dark'] as const) {
        test(`${phoneLayout} in ${theme} draws identifiers in monospace`, async ({
          page,
        }, testInfo) => {
          await page.addInitScript(
            (scheme) => localStorage.setItem('browser-fixture-theme', scheme),
            theme,
          );
          const trail = await openTrails(page, phoneLayout);
          await expect(page.locator('html')).toHaveCSS('color-scheme', theme);
          const fixture = page.getByTestId('identifier-trails');
          const current = trail.locator('[aria-current="page"]');
          const back = trail.locator('.cinder-breadcrumbs__back');
          if (hasTouch) {
            await expectMonospace(back.locator('.cinder-breadcrumbs__back-label'));
            const geometry = {
              back: await bounds(back),
              current: await bounds(current),
              trail: await bounds(trail),
              container: await bounds(fixture),
            };
            console.log('Phone breadcrumb geometry', geometry);
            expect(geometry.trail.width).toBeLessThanOrEqual(geometry.container.width);
            if (phoneLayout === 'stacked') {
              expect(geometry.back.y + geometry.back.height).toBeLessThanOrEqual(
                geometry.current.y,
              );
              expect(Math.abs(geometry.back.x - geometry.current.x)).toBeLessThanOrEqual(1);
            } else {
              const backCentre = geometry.back.y + geometry.back.height / 2;
              const currentCentre = geometry.current.y + geometry.current.height / 2;
              expect(Math.abs(backCentre - currentCentre)).toBeLessThanOrEqual(0.5);
            }
          } else {
            await expect(back).toBeHidden();
            const link = trail.getByRole('link', { name: 'workflow-4472' });
            await expectMonospace(link);
            const linkBox = await bounds(link);
            const currentBox = await bounds(current);
            expect(Math.abs(linkBox.y - currentBox.y)).toBeLessThanOrEqual(0.5);
          }
          await expectMonospace(current);
          const details = page.getByRole('navigation', { name: 'Run details trail' });
          const trigger = details.getByRole('button', { name: 'run-9c10b3e2' });
          await expectMonospace(trigger.locator('.cinder-breadcrumbs__trigger-label'));
          await testInfo.attach(`breadcrumbs-${width}-${phoneLayout}-${theme}`, {
            body: await fixture.screenshot({ animations: 'disabled' }),
            contentType: 'image/png',
          });
          await trigger.click();
          await expectMonospace(page.locator('.cinder-breadcrumbs__popover-text'));
        });
      }
    }
  });
}

test('a coarse pointer opens a crumb from both edges of its 44px target without moving the trail', async ({
  browser,
}) => {
  const viewport = { width: 1280, height: 800 };
  const fine = await browser.newPage({ viewport });
  const coarse = await browser.newPage({ viewport, hasTouch: true, isMobile: true });
  try {
    const fineTrail = await openTrails(fine, 'inline');
    expect(await fine.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(false);
    const fineBox = await bounds(fineTrail);
    for (const offset of [-21, 21]) {
      const coarseTrail = await openTrails(coarse, 'inline');
      expect(await coarse.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(true);
      const coarseBox = await bounds(coarseTrail);
      const link = coarseTrail.getByRole('link', { name: 'workflow-4472' });
      const hitHeight = await link.evaluate((element) =>
        Number.parseFloat(getComputedStyle(element, '::before').height),
      );
      const box = await bounds(link);
      const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 + offset };
      const hitsLink = await link.evaluate(
        (element, { x, y }) => element.contains(document.elementFromPoint(x, y)),
        point,
      );
      console.log('Crumb touch geometry', { fineBox, coarseBox, box, offset, hitHeight, hitsLink });
      expect(hitHeight).toBeGreaterThanOrEqual(44);
      expect(Math.abs(coarseBox.y - fineBox.y)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(coarseBox.height - fineBox.height)).toBeLessThanOrEqual(0.5);
      expect(hitsLink).toBe(true);
      const outside = { x: point.x, y: box.y + box.height / 2 + Math.sign(offset) * 22.5 };
      expect(
        await link.evaluate(
          (element, { x, y }) => element.contains(document.elementFromPoint(x, y)),
          outside,
        ),
      ).toBe(false);
      await coarse.touchscreen.tap(point.x, point.y);
      await expect(coarse).toHaveURL(/#workflow-4472$/u);
    }
  } finally {
    await Promise.all([fine.close(), coarse.close()]);
  }
});
