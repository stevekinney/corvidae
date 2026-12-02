/// <reference lib="dom" />
/**
 * A Timeline event with no timestamp draws no time cell, so its title is not pushed in by an empty
 * flex item's gap. Measured on the `timeline` assertion fixture with `?noTimestamp=1`, which adds
 * three Timelines without touching the default fixture's baselines: (a) the default variant with
 * bodies and no times, (b) the same with real times as the control, (c) the rail variant with no
 * bodies and no times.
 *
 * Pinned control values: (b)'s rects equal those at 188c8d52af within 0.5px. Main's CSS stands in
 * for that commit, so the values come from a probe of this fixture on main (CI run 46296092919).
 * They are compared as offsets from the body's left edge and the title's top edge, plus widths and
 * heights, never as page coordinates, because the page's own offsets differ from the probe's.
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test } from '@playwright/test';

const configurations = [
  { name: '1280px', viewport: { width: 1280, height: 800 }, touch: false },
  { name: '320px', viewport: { width: 320, height: 800 }, touch: false },
  { name: '320px with touch', viewport: { width: 320, height: 800 }, touch: true },
  { name: '375px with touch', viewport: { width: 375, height: 800 }, touch: true },
];

// The three control titles' widths in the probe, the same at every viewport.
const pinnedControl = [
  { titleWidth: 144.359375 },
  { titleWidth: 195.203125 },
  { titleWidth: 140.984375 },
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
            const titleBox = title.getBoundingClientRect();
            const timeBox = time?.getBoundingClientRect();
            const bodyBox = body?.getBoundingClientRect();
            return {
              // Offsets from the body's left edge and the title's top edge, so the page's own
              // position (which differs between fixtures) never enters a comparison.
              titleOffset: titleBox.left - (bodyBox?.left ?? 0),
              titleWidth: titleBox.width,
              titleHeight: titleBox.height,
              timeOffset: timeBox ? timeBox.left - (bodyBox?.left ?? 0) : null,
              timeWidthExact: timeBox?.width ?? null,
              timeHeight: timeBox?.height ?? null,
              timeDrop: timeBox ? timeBox.top - titleBox.top : null,
              bodyDrop: bodyBox ? bodyBox.top - titleBox.top : null,
              bodyHeight: bodyBox?.height ?? null,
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
      // The control is unchanged from main's CSS, which stands in for 188c8d52af (the change only
      // removes an empty cell). Pinned from CI run 46296092919 of a probe on main, as offsets and
      // sizes relative to each body's left edge and title's top edge, within 0.5px.
      expect(read.controlRows).toHaveLength(pinnedControl.length);
      read.controlRows.forEach((row, index) => {
        const pinned = pinnedControl[index]!;
        expect(Math.abs(row.titleOffset - 53.328125)).toBeLessThanOrEqual(0.5);
        expect(Math.abs(row.titleWidth - pinned.titleWidth)).toBeLessThanOrEqual(0.5);
        expect(Math.abs(row.titleHeight - 19.5)).toBeLessThanOrEqual(0.5);
        expect(Math.abs(row.timeOffset! - 0)).toBeLessThanOrEqual(0.5);
        expect(Math.abs(row.timeWidthExact! - 45.328125)).toBeLessThanOrEqual(0.5);
        expect(Math.abs(row.timeHeight! - 18)).toBeLessThanOrEqual(0.5);
        expect(Math.abs(row.timeDrop! - 1)).toBeLessThanOrEqual(0.5);
        expect(Math.abs(row.bodyDrop! - 23.5)).toBeLessThanOrEqual(0.5);
        expect(Math.abs(row.bodyHeight! - 19.5)).toBeLessThanOrEqual(0.5);
      });
      // A rail marker still aligns with the title's first line, with or without a time.
      for (const row of [...read.defaultRows, ...read.controlRows, ...read.railRows]) {
        expect(Math.abs(row.markerCentre - row.lineCentre)).toBeLessThanOrEqual(2);
      }
      expect(read.fits).toBe(true);
    });
  });
}
