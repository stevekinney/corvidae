/// <reference lib="dom" />
/**
 * Regression coverage for COR-291: Slider's endpoint thumbs used to
 * overhang past the root's inline layout bounds by half the thumb's
 * diameter at min/max, making the control visibly wider than an
 * equal-width sibling (reproduced with a full-width Select alongside a
 * Slider — see the fretboard/octave-range bug report).
 *
 * The fix insets the fill/tick/thumb travel interval by half the actual
 * rendered thumb size (rem-based, so it follows font scaling) rather than
 * a hardcoded pixel offset, and keeps pointer mapping in sync so clicks in
 * the reserved margin — including at the track's physical edges — still
 * resolve to min/max.
 */

import { expect, test, type Locator, type Page } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

const SLIDER_ROUTE = fixtureRoute('slider');

// Matches the 0.5 CSS pixel tolerance the issue's geometry test contract
// specifies for every fixture, including the 200%-font-size one.
const PIXEL_TOLERANCE = 0.5;

type Box = { x: number; y: number; width: number; height: number };

async function requiredBox(locator: Locator, name: string): Promise<Box> {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  expect(box, `${name} has a browser layout box`).not.toBeNull();
  if (box === null) throw new Error(`${name} has no layout box`);
  return box;
}

/**
 * The box of the painted thumb. The range input spans the whole track, and a browser places its
 * thumb, as tall as the input, over the travel between the two half-thumb margins.
 */
async function paintedThumbBox(thumb: Locator, name: string): Promise<Box> {
  const box = await requiredBox(thumb, name);
  const share = await thumb.evaluate((element) => {
    const input = element as HTMLInputElement;
    const { value, min, max } = input;
    const fraction = (Number(value) - Number(min)) / (Number(max) - Number(min));
    return getComputedStyle(input).direction === 'rtl' ? 1 - fraction : fraction;
  });
  return {
    x: box.x + share * (box.width - box.height),
    y: box.y,
    width: box.height,
    height: box.height,
  };
}

/** Puts the pointer on the painted thumb, the only part of its input that takes it. */
async function hoverThumb(page: Page, thumb: Locator): Promise<void> {
  const box = await paintedThumbBox(thumb, 'slider thumb');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
}

async function blurToBody(page: Page): Promise<void> {
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    document.body.focus();
  });
}

async function tabUntilFocused(page: Page, target: Locator, label: string, maxPresses = 100) {
  for (let attempt = 0; attempt < maxPresses; attempt += 1) {
    await page.keyboard.press('Tab');
    if (await target.evaluate((element) => element === document.activeElement)) return;
  }
  throw new Error(`Tab walk did not reach ${label}.`);
}

test.describe('Slider layout bounds', () => {
  test('endpoint thumbs stay inside root', async ({ page }) => {
    await page.goto(SLIDER_ROUTE, { waitUntil: 'load' });
    await page.waitForLoadState('networkidle');

    const cases: Array<{ section: string; thumbs: readonly string[] }> = [
      { section: '#example-mount-endpoint-min', thumbs: ['single'] },
      { section: '#example-mount-endpoint-max', thumbs: ['single'] },
      { section: '#example-mount-range-endpoints', thumbs: ['low', 'high'] },
    ];

    for (const { section, thumbs } of cases) {
      const root = page.locator(`${section} .cinder-slider`);
      const adjacent = page.locator(`${section} .cinder-select-field`);
      const header = page.locator(`${section} .cinder-slider__header`);

      const rootBox = await requiredBox(root, `${section} root`);
      const adjacentBox = await requiredBox(adjacent, `${section} adjacent control`);
      const headerBox = await requiredBox(header, `${section} header`);

      // The Slider root's outer edges line up with an equal-width sibling.
      expect(
        Math.abs(rootBox.x - adjacentBox.x),
        `${section}: root left edge matches adjacent control`,
      ).toBeLessThanOrEqual(PIXEL_TOLERANCE);
      expect(
        Math.abs(rootBox.x + rootBox.width - (adjacentBox.x + adjacentBox.width)),
        `${section}: root right edge matches adjacent control`,
      ).toBeLessThanOrEqual(PIXEL_TOLERANCE);

      // The header keeps the full root width — only the track/thumb travel
      // interval is inset, not the label/value row.
      expect(
        Math.abs(headerBox.width - rootBox.width),
        `${section}: header spans the full root width`,
      ).toBeLessThanOrEqual(PIXEL_TOLERANCE);

      for (const thumbName of thumbs) {
        const thumb = page.locator(`${section} [data-cinder-slider-thumb="${thumbName}"]`);
        const thumbBox = await paintedThumbBox(thumb, `${section} ${thumbName} thumb`);

        expect(
          thumbBox.x,
          `${section}: ${thumbName} thumb left edge stays inside root`,
        ).toBeGreaterThanOrEqual(rootBox.x - PIXEL_TOLERANCE);
        expect(
          thumbBox.x + thumbBox.width,
          `${section}: ${thumbName} thumb right edge stays inside root`,
        ).toBeLessThanOrEqual(rootBox.x + rootBox.width + PIXEL_TOLERANCE);
      }
    }
  });

  test('Shift release keeps previewing until the pointer commits or Escape cancels', async ({
    page,
  }) => {
    await page.goto(SLIDER_ROUTE);
    const basic = page.locator('#example-mount-basic');
    const thumb = basic.getByRole('slider', { name: 'Volume' });
    const saved = basic.getByText(/^Value:/);
    const track = await requiredBox(basic.locator('.cinder-slider__track'), 'volume track');
    const right = track.x + track.width - 1;
    const middle = track.y + track.height / 2;

    await hoverThumb(page, thumb);
    await page.mouse.down();
    await page.keyboard.down('Shift');
    await page.mouse.move(right, middle);
    await page.keyboard.up('Shift');
    await expect(thumb).toHaveValue('100');
    await expect(saved).toHaveText('Value: 40');
    await page.keyboard.press('Escape');
    await expect(thumb).toHaveValue('40');
    await page.mouse.move(track.x + 1, middle);
    await page.mouse.up();
    await expect(thumb).toHaveValue('40');
    await expect(saved).toHaveText('Value: 40');

    await hoverThumb(page, thumb);
    await page.mouse.down();
    await page.mouse.move(right, middle);
    await expect(saved).toHaveText('Value: 40');
    await page.mouse.up();
    await expect(saved).toHaveText('Value: 100');
  });

  test('pointer endpoints match min max in both directions', async ({ page }) => {
    await page.goto(SLIDER_ROUTE, { waitUntil: 'load' });
    await page.waitForLoadState('networkidle');

    const thumb = page.locator('#example-mount-basic input[type="range"]');
    const track = page.locator('#example-mount-basic .cinder-slider__track');

    async function clickPhysicalEdges(): Promise<void> {
      const trackBox = await requiredBox(track, 'basic track');
      const midY = trackBox.y + trackBox.height / 2;
      await page.mouse.click(trackBox.x + 1, midY);
      await expect(thumb, 'clicking the physical left edge').toHaveValue('0');
      await page.mouse.click(trackBox.x + trackBox.width - 1, midY);
      await expect(thumb, 'clicking the physical right edge').toHaveValue('100');
    }

    // LTR: left → min, right → max, even though both physical edges fall
    // inside the reserved half-thumb margin, not on the inset travel bound.
    await clickPhysicalEdges();

    // RTL: the mapping flips — left → max, right → min. Each direction gets
    // its own fresh navigation: the thumb that a "left → max" click leaves
    // behind renders flush with the *physical right* edge (the rendered
    // side of a thumb doesn't mirror with direction, only the pointer
    // mapping does — unrelated, pre-existing Slider behavior), which would
    // otherwise sit exactly where the very next "physical right edge" click
    // needs to land on the track, not on that thumb.
    async function assertRtlEdge(edge: 'left' | 'right', expected: string): Promise<void> {
      await page.goto(SLIDER_ROUTE, { waitUntil: 'load' });
      await page.waitForLoadState('networkidle');
      await page.evaluate(() => {
        document.documentElement.dir = 'rtl';
      });
      const trackBox = await requiredBox(track, `basic track (rtl, ${edge})`);
      const midY = trackBox.y + trackBox.height / 2;
      const x = edge === 'left' ? trackBox.x + 1 : trackBox.x + trackBox.width - 1;
      await page.mouse.click(x, midY);
      await expect(thumb, `rtl: clicking the physical ${edge} edge`).toHaveValue(expected);
    }

    await assertRtlEdge('left', '100');
    await assertRtlEdge('right', '0');
  });

  test('font scaling and focus rings remain usable', async ({ page }) => {
    await page.goto(SLIDER_ROUTE, { waitUntil: 'load' });
    await page.waitForLoadState('networkidle');

    // Rem-based thumb sizing must follow font-size scaling rather than a
    // fixed pixel inset — the geometry test contract's font fixture.
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%';
    });

    for (const section of ['#example-mount-endpoint-min', '#example-mount-endpoint-max']) {
      const root = page.locator(`${section} .cinder-slider`);
      const thumb = page.locator(`${section} input[type="range"]`);
      const rootBox = await requiredBox(root, `${section} root at 200% font`);
      const thumbBox = await paintedThumbBox(thumb, `${section} thumb at 200% font`);

      expect(
        thumbBox.x,
        `${section}: thumb left edge stays inside root at 200% font`,
      ).toBeGreaterThanOrEqual(rootBox.x - PIXEL_TOLERANCE);
      expect(
        thumbBox.x + thumbBox.width,
        `${section}: thumb right edge stays inside root at 200% font`,
      ).toBeLessThanOrEqual(rootBox.x + rootBox.width + PIXEL_TOLERANCE);
    }

    // The endpoint thumb's focus ring stays visible under font scaling.
    await blurToBody(page);
    const minThumb = page.locator('#example-mount-endpoint-min input[type="range"]');
    // The ring is painted on the range input's thumb pseudo-element, which computed style cannot
    // read, so it is observed in the pixels of the slider.
    const minSlider = page.locator('#example-mount-endpoint-min .cinder-slider');
    const resting = await minSlider.screenshot({ animations: 'disabled' });
    await tabUntilFocused(page, minThumb, 'minimum-endpoint thumb');
    await expect(minThumb).toBeFocused();
    expect(await minThumb.evaluate((element) => element.matches(':focus-visible'))).toBe(true);
    const focused = await minSlider.screenshot({ animations: 'disabled' });
    expect(focused.equals(resting), 'the focused thumb paints a ring').toBe(false);
  });
});
