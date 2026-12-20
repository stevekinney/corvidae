import { loadManifest } from '@lostgradient/testing';
import { expect, test } from '@lostgradient/testing/playwright/component-page-fixture';
import type { Page } from '@playwright/test';

const entries = new Map(loadManifest().map((entry) => [entry.slug, entry] as const));
const viewport = { name: 'desktop', width: 1280, height: 800 } as const;

function entry(slug: 'meter' | 'sparkbar') {
  const value = entries.get(slug);
  if (value === undefined) throw new Error(`Fixture manifest is missing ${slug}.`);
  const fixture = value.fixtures?.find((candidate) => candidate.name === 'assertion');
  if (fixture === undefined) throw new Error(`${slug} has no assertion fixture.`);
  return { value, fixture };
}

/**
 * Resolves the indicator through the rendered theme, matching CSS's serialized color syntax. A
 * `share` resolves that percentage of it over transparent, as the Meter's zone tints are drawn.
 */
function renderedWarningIndicator(page: Page, share?: number): Promise<string> {
  return page.evaluate((percent) => {
    const probe = document.createElement('span');
    probe.style.backgroundColor =
      percent === undefined
        ? 'var(--cinder-status-warning-indicator)'
        : `color-mix(in oklch, var(--cinder-status-warning-indicator) ${percent}%, transparent)`;
    document.body.append(probe);
    const color = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return color;
  }, share);
}

for (const theme of ['light', 'dark'] as const) {
  test(`warning indicator paints Meter low fill and band (${theme})`, async ({
    componentPage,
  }, testInfo) => {
    const { value, fixture } = entry('meter');
    const page = await componentPage.open({
      entry: value,
      theme,
      viewport,
      fixtureName: fixture.name,
      fixtureContentHash: fixture.fixtureContentHash,
    });
    const route = new URL(page.url());
    route.searchParams.set('warning-indicator', '1');
    await page.goto(route.toString(), { waitUntil: 'load' });
    const meter = page.locator(".cinder-meter[data-cinder-state='low']").first();
    const fill = meter.locator('.cinder-meter__fill');
    const band = meter.locator('.cinder-meter__segment--state-low');
    await expect(meter).toBeVisible();
    // The zone is a tint of the indicator in its own background, a third of it in light and about
    // twice that in dark, rather than the indicator faded by opacity.
    await expect(band).toHaveCSS('opacity', '1');
    const indicator = await renderedWarningIndicator(page);
    await expect(fill).toHaveCSS('background-color', indicator);
    await expect(band).toHaveCSS(
      'background-color',
      await renderedWarningIndicator(page, theme === 'light' ? 32 : 60),
    );
    await testInfo.attach(`meter-warning-indicator-${theme}`, {
      body: await meter.screenshot(),
      contentType: 'image/png',
    });
  });

  test(`warning indicator paints Sparkbar warning fill (${theme})`, async ({
    componentPage,
  }, testInfo) => {
    const { value, fixture } = entry('sparkbar');
    const page = await componentPage.open({
      entry: value,
      theme,
      viewport,
      fixtureName: fixture.name,
      fixtureContentHash: fixture.fixtureContentHash,
    });
    const sparkbar = page.locator(".cinder-sparkbar[data-cinder-variant='warning']").first();
    const fill = sparkbar.locator('.cinder-sparkbar__fill');
    await expect(sparkbar).toBeVisible();
    const indicator = await renderedWarningIndicator(page);
    await expect(fill).toHaveCSS('background-color', indicator);
    await testInfo.attach(`sparkbar-warning-indicator-${theme}`, {
      body: await sparkbar.screenshot(),
      contentType: 'image/png',
    });
  });
}
