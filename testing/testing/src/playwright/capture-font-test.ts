import { withCaptureFont } from '@lostgradient/testing/playwright/capture-font';
import { test as base } from '@lostgradient/testing/playwright/component-page-fixture';

export { expect } from '@lostgradient/testing/playwright/component-page-fixture';

/**
 * The fixture `test` for a file whose tests record screenshots. In the visual renderer its browser
 * launches with the bold-capable font (COR-3172, COR-3198), keeping every configured launch option,
 * such as the rasterizer argument. A launch option applies to a whole file, so the behavioral specs
 * whose geometry is measured against the stock font import the plain `test`.
 */
export const test = base.extend({
  launchOptions: [
    async ({ launchOptions }, use) => {
      await use(withCaptureFont(launchOptions));
    },
    { scope: 'worker' },
  ],
});
