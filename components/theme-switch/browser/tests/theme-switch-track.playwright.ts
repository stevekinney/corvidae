/// <reference lib="dom" />

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test, type Page } from '@playwright/test';

/** The contrast of the track's edge on what is behind it, and of the selected thumb's edge on the track. */
async function contrasts(page: Page, value: string): Promise<{ edge: number; thumb: number }> {
  return page.locator(`[data-cinder-value="${value}"]`).evaluate((root) => {
    const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    if (context === null) throw new Error('No canvas context.');
    const luminance = (layers: readonly string[]) => {
      context.clearRect(0, 0, 1, 1);
      for (const layer of layers) {
        context.fillStyle = layer;
        context.fillRect(0, 0, 1, 1);
      }
      const [red = 0, green = 0, blue = 0] = [...context.getImageData(0, 0, 1, 1).data].map(
        (channel) => {
          const unit = channel / 255;
          return unit <= 0.04045 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
        },
      );
      return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    };
    const ratio = (first: number, second: number) =>
      (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
    // A coarse pointer paints the track on a pseudo-element.
    const track = getComputedStyle(
      root,
      matchMedia('(any-pointer: coarse)').matches ? '::before' : null,
    );
    const thumb = root.querySelector('.cinder-theme-switch__thumb');
    if (thumb === null) throw new Error('No thumb.');
    const thumbStyle = getComputedStyle(thumb);
    const shadowColors = thumbStyle.boxShadow.match(/(?:oklch|oklab|rgba?|color)\([^)]*\)/g);
    const ring = shadowColors?.at(-1);
    if (ring === undefined) throw new Error(`No thumb edge in ${thumbStyle.boxShadow}.`);
    const canvas = ['white', getComputedStyle(document.body).backgroundColor];
    const fill = [...canvas, track.backgroundColor];
    return {
      edge: ratio(luminance([...fill, track.borderTopColor]), luminance(canvas)),
      thumb: ratio(luminance([...fill, thumbStyle.backgroundColor, ring]), luminance(fill)),
    };
  });
}

for (const hasTouch of [false, true])
  test.describe(`in a stretching column, ${hasTouch ? 'touch' : 'mouse'}`, () => {
    test.use({ hasTouch, isMobile: hasTouch });

    test('the track keeps its own width and starts on the column edge', async ({ page }) => {
      await page.goto(fixtureRoute('theme-switch', { fixtureName: 'stretched' }), {
        waitUntil: 'load',
      });
      const { start, width } = await page.getByRole('radiogroup').evaluate((root) => {
        const column = root.parentElement;
        if (column === null) throw new Error('No column.');
        const box = root.getBoundingClientRect();
        // A coarse pointer paints the track on a pseudo-element, inside the touch room.
        const room = matchMedia('(any-pointer: coarse)').matches
          ? Number.parseFloat(getComputedStyle(root, '::before').left) + root.clientLeft
          : 0;
        return {
          start: box.left + room - column.getBoundingClientRect().left,
          width: box.width - 2 * room,
        };
      });
      expect(start).toBeCloseTo(0, 1);
      expect(width).toBeCloseTo(108, 1);
    });
  });

for (const hasTouch of [false, true])
  for (const scheme of ['light', 'dark'] as const)
    for (const fixtureName of ['every-value', 'invalid'])
      test.describe(`${fixtureName}, ${scheme}, ${hasTouch ? 'touch' : 'mouse'}`, () => {
        test.use({ hasTouch, isMobile: hasTouch });

        test('the track and the selected thumb each have an edge of 3:1 or more', async ({
          page,
        }) => {
          await page.addInitScript(
            (theme) => localStorage.setItem('browser-fixture-theme', theme),
            scheme,
          );
          await page.goto(fixtureRoute('theme-switch', { fixtureName }), { waitUntil: 'load' });
          // The page's own canvas, then the raised panel a settings menu puts the switch on.
          for (const surface of ['--cinder-surface-canvas', '--cinder-surface-raised']) {
            await page.evaluate((token) => {
              document.body.style.background = `var(${token})`;
            }, surface);
            for (const value of ['light', 'system', 'dark']) {
              const { edge, thumb } = await contrasts(page, value);
              expect.soft(edge, `${value} track edge on ${surface}`).toBeGreaterThanOrEqual(3);
              expect.soft(thumb, `${value} thumb edge on ${surface}`).toBeGreaterThanOrEqual(3);
            }
          }
        });
      });
