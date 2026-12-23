/// <reference lib="dom" />
/**
 * A Timeline entry's header keeps its time beside the title however long the title is, and a
 * `titleMonospace` title computes the monospace family. Measured on the `timeline` assertion
 * fixture with `?longTitle=1`, which adds three entries (a 120-character title with no spaces, one
 * with spaces, and a short one) without touching the default fixture's baselines.
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test } from '@playwright/test';

const configurations = [
  { name: '320px', viewport: { width: 320, height: 800 }, touch: false },
  { name: '1280px', viewport: { width: 1280, height: 800 }, touch: false },
  { name: '375px with touch', viewport: { width: 375, height: 800 }, touch: true },
];

for (const { name, viewport, touch } of configurations) {
  test.describe(`at ${name}`, () => {
    test.use({ viewport, hasTouch: touch });

    test('the time stays on the title’s first line, beside it, and nothing scrolls sideways', async ({
      page,
    }) => {
      await page.goto(`${fixtureRoute('timeline')}&longTitle=1`, { waitUntil: 'load' });
      const root = page.locator('[data-testid="long-title-timelines"]');
      await root.waitFor({ state: 'visible' });
      const read = await root.evaluate((element) =>
        Array.from(element.querySelectorAll('.cinder-timeline-item__header')).map((header) => {
          const title = header.querySelector('.cinder-timeline-item__title')!;
          const time = header.querySelector('.cinder-timeline-item__time')!;
          // The title is a block-level flex item with no padding or border, so its first line box
          // starts at its top edge and is one computed line-height tall. A text Range would give the
          // glyphs' content area instead, which sits a pixel or two inside the line box and is not
          // what the criterion names.
          const titleStyle = getComputedStyle(title);
          const titleTop = title.getBoundingClientRect().top;
          const firstLine = {
            top: titleTop,
            bottom: titleTop + Number.parseFloat(titleStyle.lineHeight),
          };
          const timeBox = time.getBoundingClientRect();
          const titleBox = title.getBoundingClientRect();
          const headerBox = header.getBoundingClientRect();
          return {
            firstLineTop: firstLine.top,
            firstLineBottom: firstLine.bottom,
            timeTop: timeBox.top,
            timeLeft: timeBox.left,
            timeRight: timeBox.right,
            titleLeft: titleBox.left,
            titleRight: titleBox.right,
            headerRight: headerBox.right,
          };
        }),
      );
      expect(read).toHaveLength(3);
      for (const entry of read) {
        // The time sits on the title's first line box, not on a line of its own below it.
        expect(entry.timeTop).toBeGreaterThanOrEqual(entry.firstLineTop - 1);
        expect(entry.timeTop).toBeLessThan(entry.firstLineBottom);
        // Side by side on the inline axis: the time precedes the title and never overlaps it.
        expect(entry.timeRight).toBeLessThanOrEqual(entry.titleLeft + 0.5);
        // The title wraps inside the header, so it never pushes past it.
        expect(entry.titleRight).toBeLessThanOrEqual(entry.headerRight + 0.5);
      }
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      );
      expect(overflow).toBe(true);
    });

    test('a run’s chevron keeps its size beside a long duration', async ({ page }) => {
      await page.goto(`${fixtureRoute('timeline')}&longTitle=1`, { waitUntil: 'load' });
      const chevron = page.locator('.cinder-timeline-item__run svg');
      await chevron.waitFor({ state: 'attached' });
      // Longer than any row has room for, so the icon would be the part to give way.
      await page
        .locator('.cinder-timeline-item__duration')
        .evaluate((duration) => (duration.textContent = '23 hours, 59 minutes, '.repeat(12)));
      expect(await chevron.evaluate((icon) => icon.getBoundingClientRect().width)).toBe(16);
    });
  });
}

test('a titleMonospace title computes the first family of --cinder-font-mono, a plain one the sans family', async ({
  page,
}) => {
  await resizeAndSettle(page, { width: 1280, height: 800 });
  await page.goto(`${fixtureRoute('timeline')}&longTitle=1`, { waitUntil: 'load' });
  const root = page.locator('[data-testid="long-title-timelines"]');
  await root.waitFor({ state: 'visible' });
  const read = await root.evaluate((element) => {
    const first = (value: string) => value.split(',')[0]!.trim().replaceAll(/["']/g, '');
    const titles = element.querySelectorAll('.cinder-timeline-item__title');
    return {
      mono: first(getComputedStyle(titles[0]!).fontFamily),
      plain: first(getComputedStyle(titles[2]!).fontFamily),
      token: first(getComputedStyle(element).getPropertyValue('--cinder-font-mono')),
      sans: first(getComputedStyle(element).getPropertyValue('--cinder-font-sans')),
    };
  });
  expect(read.token).not.toBe('');
  expect(read.mono).toBe(read.token);
  expect(read.plain).not.toBe(read.token);
  expect(read.plain).toBe(read.sans);
});
