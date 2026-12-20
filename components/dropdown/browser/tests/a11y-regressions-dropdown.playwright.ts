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
  test('dropdown grouped example exposes labelled groups', async ({ componentPage }) => {
    const page = await componentPage.open({
      entry: getEntry('dropdown'),
      theme: lightTheme,
      viewport: desktopViewport,
      fixtureName: 'assertion',
    });

    const mountSelector = '#example-mount-with-label';
    await page.getByRole('button', { name: 'Grouped menu' }).click();
    await expect(page.locator('#dropdown-with-label-menu')).toBeVisible();
    await expect(
      page.locator('#dropdown-with-label-menu [role="group"][aria-labelledby]'),
    ).toHaveCount(2);
    await expect(page.locator('#dropdown-with-label-document')).toContainText('Document');

    const buckets = await runAxe(
      page,
      {
        slug: 'dropdown',
        theme: lightTheme,
        viewport: desktopViewport.name,
        fixture: 'assertion',
      },
      { include: [mountSelector, '#dropdown-with-label-menu'] },
    );
    expectNoViolations('dropdown', 'with-label', buckets);
  });
});
