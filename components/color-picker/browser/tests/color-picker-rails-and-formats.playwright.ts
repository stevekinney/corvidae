/// <reference lib="dom" />
/**
 * ColorPicker's hue and alpha rails are dragged and clicked, so they show a pointer and an edge
 * on hover (a disabled picker shows neither); and its copyable formats are the values they copy,
 * so with enlarged text they wrap rather than being cut short, and no descender is clipped.
 */

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test } from '@playwright/test';

import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

test('the hue and alpha rails show a pointer and a hover edge, and not when disabled', async ({
  page,
}) => {
  await resizeAndSettle(page, { width: 1280, height: 900 });
  await page.goto(fixtureRoute('color-picker'), { waitUntil: 'load' });
  const hue = page.getByRole('slider', { name: 'Hue' }).first();
  await expect(hue).toHaveCSS('cursor', 'pointer');
  await expect(hue).toHaveCSS('box-shadow', 'none');
  await hue.hover();
  await expect(hue).not.toHaveCSS('box-shadow', 'none');

  // The picker's own disabled state: the rail says it can't be used and gains no edge.
  await hue.evaluate((rail) =>
    rail.closest('.cinder-color-picker')!.setAttribute('data-cinder-disabled', ''),
  );
  await expect(hue).toHaveCSS('cursor', 'not-allowed');
  await expect(hue).toHaveCSS('box-shadow', 'none');
});

// A handle hung over the end of its track, where it sat on the border of whatever held the picker
// and only the half inside the track could be dragged.
test('a handle stays inside its track at both ends, and the color under it is the color it picks', async ({
  page,
}) => {
  await resizeAndSettle(page, { width: 1280, height: 900 });
  await page.goto(fixtureRoute('color-picker'), { waitUntil: 'load' });
  const hue = page.getByRole('slider', { name: 'Hue' }).first();
  const thumb = hue.locator('.cinder-color-picker__hue-thumb');
  for (const [key, value] of [
    ['Home', '0'],
    ['End', '359'],
  ] as const) {
    await hue.press(key);
    await expect(hue).toHaveAttribute('aria-valuenow', value);
    const [track, handle] = [(await hue.boundingBox())!, (await thumb.boundingBox())!];
    expect(handle.x).toBeGreaterThanOrEqual(track.x - 0.5);
    expect(handle.x + handle.width).toBeLessThanOrEqual(track.x + track.width + 0.5);
    await page.mouse.click(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await expect(hue).toHaveAttribute('aria-valuenow', value);
  }
  // The corners of the square: black at the bottom left, the pure hue at the top right.
  const square = hue.locator('xpath=..').locator('.cinder-color-picker__gradient').first();
  const knob = square.locator('.cinder-color-picker__gradient-handle');
  const area = (await square.boundingBox())!;
  for (const [x, y] of [
    [area.x + 4, area.y + area.height - 4],
    [area.x + area.width - 4, area.y + 4],
  ] as const) {
    await page.mouse.click(x, y);
    const handle = (await knob.boundingBox())!;
    expect(handle.x).toBeGreaterThanOrEqual(area.x - 0.5);
    expect(handle.y).toBeGreaterThanOrEqual(area.y - 0.5);
    expect(handle.x + handle.width).toBeLessThanOrEqual(area.x + area.width + 0.5);
    expect(handle.y + handle.height).toBeLessThanOrEqual(area.y + area.height + 0.5);
    // On the corner itself, not merely near it.
    expect(
      Math.min(
        Math.abs(handle.x - area.x),
        Math.abs(area.x + area.width - handle.x - handle.width),
      ),
    ).toBeLessThan(1);
  }
});

for (const size of ['100%', '200%']) {
  test(`at ${size} text every copyable format shows its whole value`, async ({ page }) => {
    await resizeAndSettle(page, { width: 1280, height: 900 });
    await page.goto(fixtureRoute('color-picker'), { waitUntil: 'load' });
    await page.addStyleTag({ content: `html { font-size: ${size} !important; }` });
    const formats = page.getByRole('group', { name: 'Copy color formats' }).first();
    await expect(formats.getByRole('button')).toHaveCount(3);
    const clipped = await formats.evaluate((group) =>
      [...group.querySelectorAll<HTMLElement>('button span')]
        .filter(
          (span) => span.scrollWidth > span.clientWidth || span.scrollHeight > span.clientHeight,
        )
        .map(
          (span) =>
            `${span.className || 'span'} "${span.textContent?.trim()}" ${span.scrollWidth}x${span.scrollHeight} in ${span.clientWidth}x${span.clientHeight}`,
        ),
    );
    expect(clipped).toEqual([]);
  });
}

test.describe('with a finger', () => {
  test.use({ hasTouch: true });

  test('a swipe up from the hue rail scrolls the page and keeps the color', async ({ page }) => {
    await resizeAndSettle(page, { width: 390, height: 844 });
    await page.goto(fixtureRoute('color-picker'), { waitUntil: 'load' });
    await page.addStyleTag({ content: 'body { min-block-size: 3000px; }' });
    const hue = page.getByRole('slider', { name: 'Hue' }).first();
    const before = await hue.getAttribute('aria-valuenow');
    const box = (await hue.boundingBox())!;
    const touch = await page.context().newCDPSession(page);
    // Touch by touch: `Input.synthesizeScrollGesture` moves the finger but scrolls nothing on Linux.
    const swipe = async (xDistance: number, yDistance: number) => {
      const start = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] });
      for (let step = 1; step <= 8; step += 1) {
        const point = {
          x: start.x + (xDistance * step) / 8,
          y: start.y + (yDistance * step) / 8,
        };
        await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point] });
      }
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };

    // Sideways is a drag: the color changes and the page stays where it is.
    await swipe(60, 0);
    await expect(hue).not.toHaveAttribute('aria-valuenow', before!);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);

    const dragged = await hue.getAttribute('aria-valuenow');
    await swipe(0, -120);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(50);
    await expect(hue).toHaveAttribute('aria-valuenow', dragged!);
  });
});
