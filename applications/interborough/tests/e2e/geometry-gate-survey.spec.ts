import { auditCapture } from '@lostgradient/testing/design-review-geometry';
import { measureGeometry } from '@lostgradient/testing/design-review-geometry-probe';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { readSampleWorldRecords } from '~/fixtures/sample-world-records.ts';
import { E2E_PLUGIN_PAGES_URL, E2E_SHOWCASE_URL } from './e2e-constants.ts';
import { expect, test } from './fixtures.ts';
import { showcaseAddresses } from './showcase-routes.ts';

const gated = new Set([
  'identifier-proportional',
  'caption-gap',
  'glyph-off-centre',
  'primary-lighter',
  'edge-near-miss',
  'inset-uneven',
  'gap-off-scale',
  'detail-in-table',
  'selection-region',
  'control-height-mismatch',
  'off-axis-in-centred-stack',
  'row-text-off-line',
]);

for (const { width, touch } of [
  { width: 1280, touch: false },
  { width: 375, touch: false },
  { width: 375, touch: true },
]) {
  const profile = touch ? 'touch' : 'fine';
  test.describe(`ready geometry at ${width}px with ${profile} pointer`, () => {
    test.use({ hasTouch: touch, isMobile: touch, colorScheme: 'light' });
    for (const group of [0, 1, 2]) {
      test(`route slice ${group + 1}`, async ({ page }, testInfo) => {
        const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
        const routes = Object.entries(showcaseAddresses(world));
        const slice = routes.slice(
          Math.floor((group * routes.length) / 3),
          Math.floor(((group + 1) * routes.length) / 3),
        );
        await resizeAndSettle(page, { width, height: 900 });
        for (const [route, address] of slice) {
          const plugin = route === '/plugins/:plugin/*';
          const url = plugin
            ? E2E_PLUGIN_PAGES_URL + '/plugins/e2e-reports/overview'
            : E2E_SHOWCASE_URL + address;
          await page.goto(url);
          const main = page.locator('main.weft-shell-outlet');
          await expect(main.locator('[data-view]').first(), route).toHaveAttribute(
            'data-state',
            'ready',
          );
          if (plugin) {
            await expect(
              page
                .frameLocator('iframe[title="Fixture overview"]')
                .getByRole('heading', { name: 'Fixture page panel' }),
            ).toBeVisible();
          }
          await page.evaluate(() => document.fonts.ready.then(() => undefined));
          const facts = await measureGeometry(page);
          expect(facts.pointerCoarse, route).toBe(touch);
          const findings = auditCapture(facts, {
            route,
            state: 'ready',
            source: 'showcase',
            width,
            colorScheme: 'light',
            viewport: `${width}x900`,
          }).filter((finding) => gated.has(finding.rule));
          await testInfo.attach('geometry-route', {
            body: JSON.stringify({ route, width, profile, findings }),
            contentType: 'application/json',
          });
        }
      });
    }
  });
}
