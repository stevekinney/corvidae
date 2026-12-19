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
  test('section-heading uses div roots without header landmarks', async ({ componentPage }) => {
    const page = await componentPage.open({
      entry: getEntry('section-heading'),
      theme: lightTheme,
      viewport: desktopViewport,
      fixtureName: 'assertion',
    });

    const rootSelector = '#example-mount-basic';
    await expect(page.locator('.cinder-section-heading')).toHaveCount(1);
    await expect(page.locator('.cinder-section-heading')).toHaveJSProperty('tagName', 'DIV');
    expect(await page.locator(`${rootSelector} header`).count()).toBe(0);

    const buckets = await runAxe(
      page,
      {
        slug: 'section-heading',
        theme: lightTheme,
        viewport: desktopViewport.name,
        fixture: 'assertion',
      },
      { include: rootSelector },
    );
    expectNoViolations('section-heading', 'basic', buckets);
  });
});
