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

const mobileViewport = { name: 'mobile', width: 390, height: 844 } as const;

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
  test('navigation-bar toggle is named by aria-label and hides its glyph', async ({
    componentPage,
  }) => {
    const page = await componentPage.open({
      entry: getEntry('navigation-bar'),
      theme: lightTheme,
      viewport: mobileViewport,
      fixtureName: 'assertion',
    });

    const rootSelector = '#overview-mount-basic';
    const toggle = page.getByRole('button', { name: 'Open menu' });
    await expect(toggle).toBeVisible();
    await expect(toggle.locator('span[aria-hidden="true"]')).toContainText('☰');

    const buckets = await runAxe(
      page,
      {
        slug: 'navigation-bar',
        theme: lightTheme,
        viewport: mobileViewport.name,
        fixture: 'assertion',
      },
      { include: rootSelector },
    );
    expectNoViolations('navigation-bar', 'basic', buckets);
  });
});
