/// <reference lib="dom" />
import { GEOMETRY_THRESHOLDS } from '@lostgradient/testing/design-review-geometry';
import { measureGeometry } from '@lostgradient/testing/design-review-geometry-probe';
import { expect, test } from '@playwright/test';
import { fixtureRoute } from './layout-fixture.ts';

/**
 * COR-2985: the default Modal panel's edge is a structural hairline, measured by the
 * design-review probe: one pixel, no more than 1.5:1 against the surface outside it, and still
 * visible against it.
 */
for (const { width, hasTouch } of [
  { width: 375, hasTouch: true },
  { width: 1280, hasTouch: false },
]) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test.describe(`Modal edge at ${width}px in ${colorScheme}`, () => {
      test.use({
        viewport: { width, height: 812 },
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

        const { borders } = await measureGeometry(page);
        const edges = borders.filter((border) => border.name.startsWith('div.cinder-modal__panel'));
        expect(edges, 'the probe sees the panel edge').toHaveLength(1);
        const [edge] = edges;
        expect(edge!.interactive).toBe(false);
        expect(edge!.contrast).toBeLessThanOrEqual(
          GEOMETRY_THRESHOLDS.structuralBorderContrastMaximum,
        );
        expect(edge!.contrast, 'the edge still reads against the page').toBeGreaterThan(1.1);

        await testInfo.attach(`modal-edge-${width}-${colorScheme}`, {
          body: await page.screenshot(),
          contentType: 'image/png',
        });
      });
    });
  }
}
