import { loadManifest, runAxe } from '@lostgradient/testing';
import { expect, test } from '@lostgradient/testing/playwright/component-page-fixture';

const entriesBySlug = new Map(loadManifest().map((entry) => [entry.slug, entry] as const));

function getEntry(slug: string) {
  const entry = entriesBySlug.get(slug);
  if (!entry) {
    throw new Error(`Component manifest is missing slug: ${slug}`);
  }
  return entry;
}

const desktopViewport = { name: 'desktop', width: 1440, height: 1080 } as const;

const lightTheme = 'light' as const;

function expectNoViolations(
  component: string,
  fixture: string,
  buckets: Awaited<ReturnType<typeof runAxe>>,
) {
  const violations = Object.values(buckets).flat();
  expect(violations, `${component}/${fixture} should have no scoped axe violations`).toHaveLength(
    0,
  );
}

test.describe('a11y regressions', () => {
  test('color-picker selected swatch shows an indicator without forced focus', async ({
    componentPage,
  }) => {
    const page = await componentPage.open({
      entry: getEntry('color-picker'),
      theme: lightTheme,
      viewport: desktopViewport,
      fixtureName: 'assertion',
    });

    const rootSelector = '#example-mount-basic';
    // ColorPicker now composes ColorSwatchPicker for its preset swatches, so the
    // selected swatch renders ColorSwatchPicker's markup: a role="option" with
    // data-cinder-selected and a nested indicator <svg>. The a11y contract is
    // unchanged — the selected swatch shows a visible indicator without being focused.
    const selectedSwatch = page
      .locator('.cinder-color-swatch-picker__swatch[data-cinder-selected]')
      .first();
    await expect(selectedSwatch).toBeVisible();
    await expect(selectedSwatch.locator('svg')).toHaveCount(1);
    await expect(selectedSwatch).not.toBeFocused();

    const buckets = await runAxe(
      page,
      {
        slug: 'color-picker',
        theme: lightTheme,
        viewport: desktopViewport.name,
        fixture: 'assertion',
      },
      { include: rootSelector },
    );
    expectNoViolations('color-picker', 'basic', buckets);
  });
});
