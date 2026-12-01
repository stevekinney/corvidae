import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { captureForDesignReview } from './design-review-capture.ts';
import { E2E_SHOWCASE_URL } from './e2e-constants.ts';
import { expect, test } from './fixtures.ts';

const routePath = '/settings/plugins';
const file = 'plugins-restart-design-witness.spec.ts';

for (const width of [1280, 375]) {
  test(`pending plugin Restart now action at ${width}px`, async ({ page }) => {
    await page.route('**/host/plugins', async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      const snapshot: { plugins: { descriptor: { name: string }; restartRequired: boolean }[] } =
        await response.json();
      const plugin = snapshot.plugins.find((entry) => entry.descriptor.name === 'guardrails');
      if (!plugin) throw new Error('Guardrails is missing from the showcase fixture.');
      plugin.restartRequired = true;
      return route.fulfill({ response, json: snapshot });
    });
    await resizeAndSettle(page, { width, height: 900 });
    await page.goto(`${E2E_SHOWCASE_URL}${routePath}`);
    const notice = page.getByTestId('settings-restart-summary');
    await expect(notice).toContainText('Guardrails');
    const revert = notice.getByRole('button', { name: /^Revert/ });
    const restart = notice.getByRole('button', { name: 'Restart now' });
    await expect(revert).toBeVisible();
    await expect(restart).toBeVisible();
    await captureForDesignReview(page, { route: routePath, state: 'pending-plugin', source: file });
    await expect(revert).toContainClass('button-variant-secondary');
    await expect(restart).toContainClass('button-variant-primary');
  });
}
