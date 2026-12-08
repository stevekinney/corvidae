import { expect, test } from '@playwright/test';

for (const path of ['/', '/page/button']) {
  test(`${path} hydrates once from the Velveteen registry`, async ({ page }) => {
    const scripts: string[] = [];
    const diagnostics: string[] = [];
    page.on('request', (request) => {
      if (request.resourceType() === 'script') scripts.push(new URL(request.url()).pathname);
    });
    page.on('pageerror', (error) => diagnostics.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error' || message.type() === 'warning') {
        diagnostics.push(message.text());
      }
    });

    await page.goto(path);
    await expect(page.locator('#svelte-announcer')).toHaveCount(1);
    await expect(page.locator('#app h1')).toHaveCount(1);
    expect(
      scripts.filter((url) => /\/entries\/browser-registry-[a-z0-9]+\.js$/.test(url)),
    ).toHaveLength(1);
    expect(diagnostics).toEqual([]);
  });
}
