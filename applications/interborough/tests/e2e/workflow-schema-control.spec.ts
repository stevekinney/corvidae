import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { SAMPLE_NOW, SAMPLE_TIME_ZONE } from '../../fixtures/sample-now.ts';
import { readSampleWorldRecords } from '../../fixtures/sample-world-records.ts';
import { E2E_SHOWCASE_URL } from './e2e-constants.ts';
import { expect, test } from './fixtures.ts';

test.use({ baseURL: E2E_SHOWCASE_URL, timezoneId: SAMPLE_TIME_ZONE });

for (const width of [768, 1280]) {
  test(`COR-2890 Release notes schema field inset at ${width}px`, async ({ page }, testInfo) => {
    const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
    await page.clock.setFixedTime(SAMPLE_NOW);
    await resizeAndSettle(page, { width, height: 900 });
    await page.goto(`/workflows/${encodeURIComponent(world.workflows.releaseNotes)}`);
    const overview = page.getByTestId('workflow-overview');
    for (const selector of [
      '[data-testid="workflow-step-title"]',
      '[data-testid="workflow-input-schema"] .cinder-schema-view__label',
      '[data-testid="workflow-output-schema"] .cinder-schema-view__label',
    ]) {
      await expect(overview.locator(selector).first()).toBeVisible();
    }
    const measurements = await overview.evaluate(root => {
      const read = (selector: string) => {
        const label = root.querySelector(selector);
        const section = label?.closest('section');
        if (!label || !section) throw new Error(`Missing label or section for ${selector}`);
        return { name: label.textContent, inset: label.getBoundingClientRect().left - section.getBoundingClientRect().left };
      };
      return {
        steps: read('[data-testid="workflow-step-title"]'),
        input: read('[data-testid="workflow-input-schema"] .cinder-schema-view__label'),
        output: read('[data-testid="workflow-output-schema"] .cinder-schema-view__label'),
      };
    });
    console.log(JSON.stringify({ width, ...measurements }));
    await testInfo.attach('schema-insets', { body: JSON.stringify(measurements), contentType: 'application/json' });
    for (const side of ['input', 'output'] as const)
      expect.soft(Math.abs(measurements[side].inset - measurements.steps.inset), side).toBeLessThanOrEqual(0.5);
  });
}
