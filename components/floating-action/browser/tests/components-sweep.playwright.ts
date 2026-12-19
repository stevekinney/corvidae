import { THEMES, VIEWPORTS } from '@lostgradient/testing';
import { test } from '@lostgradient/testing/playwright/capture-font-test';
import { runFixtureSweep } from '@lostgradient/testing/playwright/component-sweep';
import {
  capturePageFor,
  componentSweepEntries,
} from '@lostgradient/testing/playwright/component-sweep-suite';

test.describe.configure({ mode: 'parallel' });
for (const entry of componentSweepEntries(import.meta.dirname)) {
  test.describe(entry.name, () => {
    if (!entry.fixtures?.length)
      throw new Error(`Fixture manifest entry '${entry.slug}' has no extracted fixtures.`);
    for (const theme of THEMES) {
      for (const viewport of VIEWPORTS) {
        for (const fixture of entry.fixtures) {
          test(`${theme}-${viewport.name}-${fixture.name}`, async ({ componentPage }) => {
            await runFixtureSweep(
              capturePageFor(componentPage, entry.slug),
              entry,
              theme,
              viewport,
              fixture,
            );
          });
        }
      }
    }
  });
}
