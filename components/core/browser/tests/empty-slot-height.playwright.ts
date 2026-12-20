/// <reference lib="dom" />
import { expect, test, type Locator } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

const tolerance = 0.5;
const profiles = [
  { width: 1280, touch: false },
  { width: 375, touch: true },
  { width: 320, touch: true },
];

async function measure(row: Locator, slotSelector: string) {
  return row.evaluate((element, selector) => {
    const { height, width } = element.getBoundingClientRect();
    const slot = element.querySelector(selector);
    const subtitle = element.querySelector('.cinder-grouped-list-item__subtitle');
    const subtitleStyle = subtitle && getComputedStyle(subtitle);
    return {
      height,
      width,
      slotDisplay: slot ? getComputedStyle(slot).display : 'none',
      slotHeight: slot?.getBoundingClientRect().height ?? 0,
      subtitleOrder: subtitleStyle?.order,
      subtitleBasis: subtitleStyle?.flexBasis,
    };
  }, slotSelector);
}

type Measurement = Awaited<ReturnType<typeof measure>>;

function expectEmptyLikeAbsent(empty: Measurement, absent: Measurement) {
  expect.soft(empty.slotDisplay).toBe('none');
  expect.soft(empty.slotHeight).toBe(0);
  expect.soft(Math.abs(empty.height - absent.height)).toBeLessThanOrEqual(tolerance);
  expect.soft(Math.abs(empty.width - absent.width)).toBeLessThanOrEqual(tolerance);
  expect.soft(empty.subtitleOrder).toBe(absent.subtitleOrder);
  expect.soft(empty.subtitleBasis).toBe(absent.subtitleBasis);
}

for (const { width, touch } of profiles) {
  test.describe(`Empty slots at ${width}px`, () => {
    test.use({ viewport: { width, height: 900 }, hasTouch: touch, isMobile: touch });

    test('SelectableRow meta occupies space only when populated', async ({ page }, testInfo) => {
      await page.goto(`${fixtureRoute('selectable-row')}&emptySlot=1`, { waitUntil: 'load' });
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      const row = (id: string) => page.getByTestId(id).locator('.cinder-selectable-row');
      const meta = '.cinder-selectable-row__meta';

      for (const form of ['button', 'link']) {
        for (const emptyForm of ['empty', 'conditional']) {
          const prefix = `meta-${form}-${emptyForm}`;
          const empty = await measure(row(`${prefix}-empty`), meta);
          const absent = await measure(row(`${prefix}-absent`), meta);
          const filled = await measure(row(`${prefix}-filled`), meta);
          await testInfo.attach(prefix, {
            body: JSON.stringify({ empty, absent, filled }),
            contentType: 'application/json',
          });
          expectEmptyLikeAbsent(empty, absent);
          expect.soft(filled.slotHeight).toBeGreaterThan(0);
          expect.soft(filled.height).toBeGreaterThan(absent.height);
        }
      }

      const absent = await measure(row('meta-link-empty-absent'), meta);
      const filled = await measure(row('meta-link-empty-filled'), meta);
      const toggleRow = row('toggle-meta-row');
      const toggle = page.getByTestId('toggle-meta');
      expectEmptyLikeAbsent(await measure(toggleRow, meta), absent);

      await toggle.click();
      await expect(toggleRow.locator(meta)).toBeVisible();
      const shown = await measure(toggleRow, meta);
      expect(Math.abs(shown.height - filled.height)).toBeLessThanOrEqual(tolerance);
      expect(shown.height - absent.height).toBeGreaterThanOrEqual(shown.slotHeight - tolerance);

      await toggle.click();
      await expect(toggleRow.locator(meta)).toBeHidden();
      expectEmptyLikeAbsent(await measure(toggleRow, meta), absent);
    });

    test('GroupedListItem trailing layout requires populated content', async ({
      page,
    }, testInfo) => {
      const route = `${fixtureRoute('grouped-list')}&emptySlot=1`;
      await page.goto(route, { waitUntil: 'load' });
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      const trailing = '.cinder-grouped-list-item__trailing';

      for (const emptyForm of ['empty', 'conditional']) {
        const prefix = `trailing-${emptyForm}`;
        const empty = await measure(page.getByTestId(`${prefix}-empty`), trailing);
        const absent = await measure(page.getByTestId(`${prefix}-absent`), trailing);
        const filled = await measure(page.getByTestId(`${prefix}-filled`), trailing);
        await testInfo.attach(prefix, {
          body: JSON.stringify({ empty, absent, filled }),
          contentType: 'application/json',
        });
        expectEmptyLikeAbsent(empty, absent);
        expect.soft(absent.subtitleOrder).toBe('0');
        expect.soft(absent.subtitleBasis).toBe('auto');
        expect.soft(filled.slotHeight).toBeGreaterThan(0);
        expect.soft(filled.subtitleOrder).toBe(touch ? '1' : '0');
        expect.soft(filled.subtitleBasis).toBe(touch ? '100%' : 'auto');
      }

      const absent = await measure(page.getByTestId('trailing-empty-absent'), trailing);
      const toggleRow = page.getByTestId('toggle-trailing-row');
      const toggle = page.getByTestId('toggle-trailing');
      const before = await measure(toggleRow, trailing);
      expectEmptyLikeAbsent(before, absent);

      await toggle.click();
      await expect(toggleRow.locator(trailing)).toBeVisible();
      const shown = await measure(toggleRow, trailing);
      expect(shown.slotHeight).toBeGreaterThan(0);
      expect(shown.height - absent.height).toBeGreaterThan(tolerance);
      expect(shown.subtitleOrder).toBe(touch ? '1' : '0');

      await toggle.click();
      await expect(toggleRow.locator(trailing)).toBeHidden();
      const after = await measure(toggleRow, trailing);
      expectEmptyLikeAbsent(after, absent);

      // The inline desktop and reflowed mobile layouts give the same badge different
      // contributions to row height. Compare with this exact row populated on load.
      await page.goto(`${route}&trailingPopulated=1`, { waitUntil: 'load' });
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      await expect(toggleRow.locator(trailing)).toBeVisible();
      const populatedOnLoad = await measure(toggleRow, trailing);
      expect(Math.abs(shown.height - populatedOnLoad.height)).toBeLessThanOrEqual(tolerance);
      expect(Math.abs(shown.slotHeight - populatedOnLoad.slotHeight)).toBeLessThanOrEqual(
        tolerance,
      );
      await testInfo.attach('trailing-toggle-geometry', {
        body: JSON.stringify({ before, shown, after, absent, populatedOnLoad }),
        contentType: 'application/json',
      });
    });
  });
}
