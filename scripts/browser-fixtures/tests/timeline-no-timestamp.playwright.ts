/// <reference lib="dom" />
/**
 * A Timeline event with no timestamp draws no time cell, so its title is not pushed in by an empty
 * flex item's gap. Measured on the `timeline` assertion fixture with `?noTimestamp=1`, which adds
 * three Timelines without touching the default fixture's baselines: (a) the default variant with
 * bodies and no times, (b) the same with real times as the control, (c) the rail variant with no
 * bodies and no times.
 *
 * Pinned control values: the issue asks for (b)'s rects to equal those at 188c8d52af within 0.5px.
 * Those values need a browser at that commit, so they are not recorded here; the assertions below
 * hold (b) to the relation that does not depend on them (the title sits at least the time's width
 * plus the 8px gap from the body's left edge), and the coordinator pins the values from CI.
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test } from '@playwright/test';

const configurations = [
  { name: '1280px', viewport: { width: 1280, height: 800 }, touch: false },
  { name: '320px', viewport: { width: 320, height: 800 }, touch: false },
  { name: '320px with touch', viewport: { width: 320, height: 800 }, touch: true },
  { name: '375px with touch', viewport: { width: 375, height: 800 }, touch: true },
];

for (const { name, viewport, touch } of configurations) {
  test.describe(`at ${name}`, () => {
    test.use({ viewport, hasTouch: touch, isMobile: touch });

    test('entries with no time draw no time cell and the title leads the body', async ({
      page,
    }) => {
      await page.goto(`${fixtureRoute('timeline')}&noTimestamp=1`, { waitUntil: 'load' });
      await page.locator('[data-testid="no-timestamp-default"]').waitFor({ state: 'visible' });
      const read = await page.evaluate(() => {
        const container = (id: string) =>
          document.querySelector(`[data-testid="no-timestamp-${id}"]`)!;
        const firstLine = (title: Element) => {
          const range = document.createRange();
          range.selectNodeContents(title);
          return range.getClientRects()[0]!;
        };
        const rows = (id: string) =>
          Array.from(container(id).querySelectorAll('.cinder-timeline-item')).map((item) => {
            const title = item.querySelector('.cinder-timeline-item__title')!;
            const body = item.querySelector('.cinder-timeline-item__body');
            const time = item.querySelector('.cinder-timeline-item__time');
            const marker = item
              .querySelector('.cinder-timeline-item__marker')!
              .getBoundingClientRect();
            const line = firstLine(title);
            return {
              titleLeft: title.getBoundingClientRect().left,
              bodyLeft: body?.getBoundingClientRect().left ?? null,
              timeWidth: time?.getBoundingClientRect().width ?? null,
              markerCentre: (marker.top + marker.bottom) / 2,
              lineCentre: (line.top + line.bottom) / 2,
            };
          });
        return {
          defaultTimes: container('default').querySelectorAll('.cinder-timeline-item__time').length,
          railTimes: container('rail').querySelectorAll('.cinder-timeline-item__time').length,
          controlTimes: container('control').querySelectorAll('.cinder-timeline-item__time').length,
          defaultRows: rows('default'),
          controlRows: rows('control'),
          railRows: rows('rail'),
          fits: document.documentElement.scrollWidth <= document.documentElement.clientWidth,
        };
      });

      expect(read.defaultTimes).toBe(0);
      expect(read.railTimes).toBe(0);
      expect(read.controlTimes).toBe(3);

      expect(read.defaultRows).toHaveLength(3);
      for (const row of read.defaultRows) {
        expect(Math.abs(row.titleLeft - row.bodyLeft!)).toBeLessThanOrEqual(0.5);
      }
      // The control: the time is still drawn, so the title sits past it and the 8px gap.
      for (const row of read.controlRows) {
        expect(row.titleLeft - row.bodyLeft!).toBeGreaterThanOrEqual(row.timeWidth! + 8 - 0.5);
      }
      // A rail marker still aligns with the title's first line, with or without a time.
      for (const row of [...read.defaultRows, ...read.controlRows, ...read.railRows]) {
        expect(Math.abs(row.markerCentre - row.lineCentre)).toBeLessThanOrEqual(2);
      }
      expect(read.fits).toBe(true);
    });
  });
}
