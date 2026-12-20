/// <reference lib="dom" />
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page } from '@playwright/test';

import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

const ROUTE = `${fixtureRoute('steps')}&compact=1`;
const TOLERANCE = 0.5;

const stepper = (page: Page, name: string) => page.getByRole('navigation', { name });

async function open(page: Page, width: number): Promise<void> {
  await resizeAndSettle(page, { width, height: 900 });
  await page.goto(ROUTE, { waitUntil: 'load' });
  await expect(stepper(page, 'Compact setup')).toBeVisible();
}

/** Boxes of one stepper's parts, relative to its own inline and block start. */
async function measure(page: Page, name: string) {
  return stepper(page, name).evaluate((nav) => {
    const origin = nav.getBoundingClientRect();
    const box = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return {
        left: rect.left - origin.left,
        right: rect.right - origin.left,
        top: rect.top - origin.top,
        bottom: rect.bottom - origin.top,
        width: rect.width,
        height: rect.height,
      };
    };
    const all = (selector: string) => [...nav.querySelectorAll(selector)].map(box);
    const caption = nav.querySelector('.cinder-steps__caption');
    return {
      nav: box(nav),
      overflow: nav.scrollWidth - nav.clientWidth,
      items: all('.cinder-steps__item'),
      markers: all('.cinder-steps__marker'),
      bodies: all('.cinder-steps__body'),
      labels: all('.cinder-steps__label'),
      caption: caption && caption.getClientRects().length > 0 ? box(caption) : null,
      captionOverflow: caption ? caption.scrollWidth - caption.clientWidth : 0,
    };
  });
}

for (const width of [320, 375]) {
  test(`stays one row at ${width}px with nothing clipped or scrolled sideways`, async ({
    page,
  }) => {
    await open(page, width);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(0);

    for (const name of ['Compact setup', 'Compact release']) {
      const geometry = await measure(page, name);
      expect(geometry.overflow).toBeLessThanOrEqual(0);
      // One row: every marker shares a top, each after the one before it, inside the component.
      for (const [index, marker] of geometry.markers.entries()) {
        expect(Math.abs(marker.top - geometry.markers[0]!.top)).toBeLessThanOrEqual(TOLERANCE);
        const previous = geometry.markers[index - 1];
        if (previous) expect(marker.left).toBeGreaterThanOrEqual(previous.right - TOLERANCE);
        expect(marker.left).toBeGreaterThanOrEqual(-TOLERANCE);
        expect(marker.right).toBeLessThanOrEqual(geometry.nav.width + TOLERANCE);
      }
      // Each target is round, centred on its marker, no smaller than the 24px minimum, and takes
      // no layout space.
      for (const [index, body] of geometry.bodies.entries()) {
        const marker = geometry.markers[index]!;
        expect(geometry.items[index]!.height).toBeCloseTo(marker.height, 0);
        expect(Math.abs(body.width - body.height)).toBeLessThanOrEqual(1);
        expect(body.height).toBeLessThanOrEqual(32 + TOLERANCE);
        expect(Math.min(body.width, body.height)).toBeGreaterThanOrEqual(24 - TOLERANCE);
        expect(Math.abs(body.left + body.right - marker.left - marker.right)).toBeLessThanOrEqual(
          1,
        );
        expect(Math.abs(body.top + body.bottom - marker.top - marker.bottom)).toBeLessThanOrEqual(
          1,
        );
      }
      // Only the caption is readable; the step labels are clipped to a pixel.
      for (const label of geometry.labels) expect(label.width).toBeLessThanOrEqual(1);
      expect(geometry.caption).not.toBeNull();
      expect(geometry.captionOverflow).toBeLessThanOrEqual(0);
      expect(geometry.caption!.left).toBeGreaterThanOrEqual(-TOLERANCE);
      expect(geometry.caption!.right).toBeLessThanOrEqual(geometry.nav.width + TOLERANCE);
      expect(geometry.caption!.bottom).toBeLessThanOrEqual(geometry.nav.height + TOLERANCE);
    }

    // A long current label wraps instead of being cut short.
    const setup = await measure(page, 'Compact setup');
    const release = await measure(page, 'Compact release');
    expect(setup.caption!.height).toBeGreaterThan(release.caption!.height * 1.5);
    // Far shorter than the stacked layout it replaces.
    const stacked = await measure(page, 'Stacked setup');
    expect(setup.nav.height).toBeLessThan(stacked.nav.height / 2);
  });
}

test.describe('on a coarse pointer', () => {
  // Chromium resolves the pointer media queries from these, not from `page.emulateMedia`.
  test.use({ hasTouch: true, isMobile: true });

  test('the hit area grows within its column and nothing is drawn or laid out larger', async ({
    page,
  }) => {
    await open(page, 320);
    expect(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(true);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(0);

    for (const name of ['Compact setup', 'Compact release']) {
      const geometry = await measure(page, name);
      expect(geometry.overflow).toBeLessThanOrEqual(0);
      for (const [index, body] of geometry.bodies.entries()) {
        expect(geometry.items[index]!.height).toBeCloseTo(geometry.markers[index]!.height, 0);
        expect(Math.abs(body.width - body.height)).toBeLessThanOrEqual(1);
        expect(body.height).toBeLessThanOrEqual(32 + TOLERANCE);
      }

      // A tap anywhere in a step's own 44px, capped at its column, reaches that step and no other.
      const missed = await stepper(page, name).evaluate((nav) => {
        nav.scrollIntoView({ block: 'center' });
        return [...nav.querySelectorAll('.cinder-steps__item')].flatMap((item, index) => {
          const column = item.getBoundingClientRect();
          const middle = { x: column.left + column.width / 2, y: column.top + column.height / 2 };
          const reachX = Math.min(44, column.width) / 2 - 1;
          const points = [
            [-reachX, 0],
            [reachX, 0],
            [0, -21],
            [0, 21],
          ] as const;
          const link = item.querySelector('a');
          return points
            .filter(([x, y]) => document.elementFromPoint(middle.x + x, middle.y + y) !== link)
            .map(([x, y]) => `${index}: ${x},${y}`);
        });
      });
      expect(missed).toEqual([]);
    }
  });
});

test('a tap on a marker and a keyboard Tab both reach the step’s link', async ({ page }) => {
  await open(page, 320);
  const nav = stepper(page, 'Compact release');
  const marker = await nav.locator('.cinder-steps__marker').nth(5).boundingBox();
  await page.mouse.click(marker!.x + marker!.width / 2, marker!.y + marker!.height / 2);
  await expect(page).toHaveURL(/#release-5$/);

  const first = nav.getByRole('link', { name: /Summary/ });
  await nav.getByRole('link', { name: /Changed files/ }).focus();
  await page.keyboard.press('Shift+Tab');
  await expect(first).toBeFocused();
  // The painted ring stays inside the component on every side, at the row's start.
  const ring = await first.evaluate((anchor) => {
    const style = getComputedStyle(anchor);
    const spread = Math.max(
      0,
      ...style.boxShadow.split(/,(?![^(]*\))/).map((layer) => {
        const lengths = [...layer.matchAll(/(-?\d+(?:\.\d+)?)px/g)].map((match) =>
          Number(match[1]),
        );
        return lengths[3] ?? 0;
      }),
    );
    const box = anchor.getBoundingClientRect();
    const outer = anchor.closest('nav')!.getBoundingClientRect();
    return {
      visible: anchor.matches(':focus-visible'),
      spread,
      room: Math.min(
        box.left - outer.left,
        outer.right - box.right,
        box.top - outer.top,
        outer.bottom - box.bottom,
      ),
    };
  });
  expect(ring.visible).toBe(true);
  expect(ring.spread).toBeGreaterThan(0);
  expect(ring.room).toBeGreaterThanOrEqual(ring.spread - TOLERANCE);
});

test('wider than 32rem it lays out exactly as the default stepper does', async ({ page }) => {
  await open(page, 1280);
  const compact = await measure(page, 'Compact setup');
  const stacked = await measure(page, 'Stacked setup');
  expect(compact.nav.width).toBeGreaterThan(512);
  expect(compact.caption).toBeNull();
  expect(compact.markers).toEqual(stacked.markers);
  expect(compact.bodies).toEqual(stacked.bodies);
  expect(compact.labels).toEqual(stacked.labels);
});
