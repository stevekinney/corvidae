/// <reference lib="dom" />
import { GEOMETRY_THRESHOLDS } from '@lostgradient/testing/design-review-geometry';
import { measureGeometry } from '@lostgradient/testing/design-review-geometry-probe';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';
import {
  readPixelRegion,
  type Rgb,
} from '../../../../testing/testing/src/playwright/pixel-probe.ts';

/**
 * COR-2985: the default Modal panel's edge is a structural hairline: one pixel, no more than 1.5:1
 * against the surface drawn outside it, and still visible against it. In dark that surface is the
 * page under the dimmed backdrop, which the geometry probe cannot see (it walks ancestors, never
 * `::backdrop`), so both colours are read from painted pixels over every surface the panel can sit
 * on. In light the panel parts from the white page by the same thin border as before.
 */
const SURFACES = [
  '--cinder-surface-canvas',
  '--cinder-surface',
  '--cinder-surface-inset',
  '--cinder-surface-raised',
];

function luminance({ r, g, b }: Rgb): number {
  const linear = (channel: number): number => {
    const value = channel / 255;
    return value <= 0.040_45 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

const contrast = (first: number, second: number): number =>
  (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);

/** Fills the page behind the dialog with one surface, as if the panel stood over it. */
async function layGround(page: Page, surface: string): Promise<void> {
  await page.evaluate(async (token) => {
    const ground = document.getElementById('edge-ground') ?? document.createElement('div');
    ground.id = 'edge-ground';
    ground.style.cssText = `position: fixed; inset: 0; z-index: 2147483647; pointer-events: none; background: var(${token});`;
    document.body.append(ground);
    await Promise.all(document.getAnimations().map((animation) => animation.finished));
  }, surface);
}

/**
 * The painted edge and the surface outside it, read across one side of the panel: the top of a
 * bottom sheet, which meets the screen on its other sides, or the inline-start of a centred panel.
 * In dark the edge is the lightest pixel there, and the darkest one outside it is the hardest
 * ground to stay quiet against.
 */
async function paintedEdge(page: Page, panel: Locator, side: 'top' | 'left'): Promise<number> {
  const box = (await panel.boundingBox())!;
  const [axis, across] = side === 'top' ? (['y', 'x'] as const) : (['x', 'y'] as const);
  const start = box[axis];
  // A screenshot clip is cut at the viewport, which would shift every pixel read from it.
  expect(start, `room to sample outside the ${side} edge`).toBeGreaterThanOrEqual(4);
  const pixels = await readPixelRegion(
    page,
    side === 'top'
      ? // A quarter of the way along, clear of the rounded corner and the sheet's grabber.
        { x: box.x + box.width / 4, y: box.y - 4, width: 1, height: 7 }
      : { x: box.x - 4, y: box.y + box.height / 2, width: 7, height: 1 },
    0,
  );
  const line = pixels.filter((pixel) => pixel[across] === pixels[0]![across]);
  const edge = line.reduce((best, pixel) => (luminance(pixel) > luminance(best) ? pixel : best));
  expect(Math.abs(edge[axis] - start), 'the lightest pixel is the border').toBeLessThanOrEqual(1);
  const outside = line.filter((pixel) => pixel[axis] < edge[axis]).map(luminance);
  expect(outside.length, 'pixels outside the edge').toBeGreaterThan(0);
  return contrast(luminance(edge), Math.min(...outside));
}

for (const { width, hasTouch, side } of [
  // Below 760px a confirmation is a bottom sheet as wide as the screen, with a top border only.
  { width: 375, hasTouch: true, side: 'top' },
  { width: 1280, hasTouch: false, side: 'left' },
] as const) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test.describe(`Modal edge at ${width}px in ${colorScheme}`, () => {
      test.use({
        viewport: { width, height: 812 },
        // The pixel probe reads at two device pixels to a CSS pixel.
        deviceScaleFactor: 2,
        hasTouch,
        isMobile: hasTouch,
        colorScheme,
        reducedMotion: 'reduce',
      });

      test('draws a quiet one-pixel structural edge', async ({ page }, testInfo) => {
        await page.addInitScript(
          (theme) => localStorage.setItem('browser-fixture-theme', theme),
          colorScheme,
        );
        await page.goto(fixtureRoute('modal-region'), { waitUntil: 'load' });
        await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
        await page.getByRole('button', { name: 'Open confirmation' }).click();
        const panel = page.locator('dialog[open] .cinder-modal__panel');
        await expect(panel).toBeVisible();
        await expect(panel).toHaveCSS('opacity', '1');
        await expect(panel).toHaveCSS('border-top-width', '1px');
        await expect(panel).toHaveCSS('border-left-width', side === 'top' ? '0px' : '1px');
        const maximum = GEOMETRY_THRESHOLDS.structuralBorderContrastMaximum;

        await testInfo.attach(`modal-edge-${width}-${colorScheme}`, {
          body: await page.screenshot(),
          contentType: 'image/png',
        });

        if (colorScheme === 'light') {
          const { borders } = await measureGeometry(page);
          const edges = borders.filter((border) =>
            border.name.startsWith('div.cinder-modal__panel'),
          );
          expect(edges, 'the probe sees the panel edge').toHaveLength(1);
          expect(edges[0]!.interactive).toBe(false);
          expect(edges[0]!.contrast).toBeLessThanOrEqual(maximum);
          expect(edges[0]!.contrast, 'the edge still reads against the page').toBeGreaterThan(1.1);
          return;
        }

        for (const surface of SURFACES) {
          await layGround(page, surface);
          const ratio = await paintedEdge(page, panel, side);
          expect(ratio, `the edge over ${surface} under the backdrop`).toBeLessThanOrEqual(maximum);
          expect(ratio, `the edge still reads over ${surface}`).toBeGreaterThan(1.1);
        }
      });
    });
  }
}
