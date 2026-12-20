import {
  loadManifest,
  runAxe,
  type ComponentEntry,
  type ManifestFixtureEntry,
} from '@lostgradient/testing';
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

function getFixture(entry: ComponentEntry, fixtureName: string): ManifestFixtureEntry {
  const fixture = entry.fixtures?.find((candidate) => candidate.name === 'assertion');
  if (!fixture) {
    throw new Error(`Component fixture is missing: ${entry.slug}/${fixtureName}`);
  }
  return fixture;
}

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
  test('access-gate denied states expose reasons and block inline activation', async ({
    componentPage,
  }) => {
    const entry = getEntry('access-gate');
    const inlineFixture = getFixture(entry, 'inline-denied');
    const sectionFixture = getFixture(entry, 'section-denied');

    const inlinePage = await componentPage.open({
      entry,
      theme: lightTheme,
      viewport: desktopViewport,
      fixtureName: 'assertion',
      fixtureContentHash: inlineFixture.fixtureContentHash,
    });
    const inlineRootSelector = '.cinder-access-gate';
    const inlineGate = inlinePage.locator('#example-mount-inline-denied .cinder-access-gate');
    const button = inlineGate.getByRole('button', { name: 'Cancel workflow' });
    await expect(button).toBeDisabled();
    await expect(inlineGate.locator('.cinder-access-gate__inline-reason')).toContainText(
      'Requires scope: workflows:cancel',
    );

    const reasonIsAssociated = await button.evaluate((element) => {
      const ids = element.getAttribute('aria-describedby')?.split(/\s+/).filter(Boolean) ?? [];
      return ids.some((id) =>
        document.getElementById(id)?.textContent?.includes('Requires scope: workflows:cancel'),
      );
    });
    expect(reasonIsAssociated).toBe(true);

    const focusSucceeded = await button.evaluate((element) => {
      if (!(element instanceof HTMLButtonElement)) throw new Error('Expected a button.');
      element.focus();
      return document.activeElement === element;
    });
    expect(focusSucceeded).toBe(false);

    const activated = await button.evaluate((element) => {
      let clicked = false;
      element.addEventListener('click', () => {
        clicked = true;
      });
      if (!(element instanceof HTMLButtonElement)) throw new Error('Expected a button.');
      element.click();
      return clicked;
    });
    expect(activated).toBe(false);

    const inlineBuckets = await runAxe(
      inlinePage,
      {
        slug: 'access-gate',
        theme: lightTheme,
        viewport: desktopViewport.name,
        fixture: inlineFixture.name,
      },
      { include: inlineRootSelector },
    );
    expectNoViolations('access-gate', inlineFixture.name, inlineBuckets);

    const sectionPage = await componentPage.open({
      entry,
      theme: lightTheme,
      viewport: desktopViewport,
      fixtureName: 'assertion',
      fixtureContentHash: sectionFixture.fixtureContentHash,
    });
    const sectionRootSelector = '.cinder-access-gate';
    const sectionGate = sectionPage.locator('#example-mount-section-denied .cinder-access-gate');
    await expect(sectionGate).toContainText('Requires scope: storage:admin');
    await expect(sectionGate).toContainText('storage:admin');
    await expect(
      sectionPage
        .locator('#example-mount-section-denied')
        .getByRole('button', { name: 'Cancel workflow' }),
    ).toHaveCount(0);

    const sectionBuckets = await runAxe(
      sectionPage,
      {
        slug: 'access-gate',
        theme: lightTheme,
        viewport: desktopViewport.name,
        fixture: sectionFixture.name,
      },
      { include: sectionRootSelector },
    );
    expectNoViolations('access-gate', sectionFixture.name, sectionBuckets);
  });

  test('access-gate denied and granted resting geometry remains aligned', async ({
    componentPage,
  }) => {
    const entry = getEntry('access-gate');
    const fixture = getFixture(entry, 'inline-toggle');
    const page = await componentPage.open({
      entry,
      theme: lightTheme,
      viewport: desktopViewport,
      fixtureName: 'assertion',
      fixtureContentHash: fixture.fixtureContentHash,
    });
    const gatedControl = page.locator(
      '#example-mount-inline-toggle [data-access-gate-toggle-anchor] button',
    );
    await expect(gatedControl).toBeDisabled();
    const deniedGeometry = await gatedControl.boundingBox();
    expect(deniedGeometry).not.toBeNull();

    await page.getByRole('button', { name: 'Toggle access' }).click();
    await expect(gatedControl).toBeEnabled();
    const grantedGeometry = await gatedControl.boundingBox();
    expect(grantedGeometry).not.toBeNull();
    expect(Math.abs(grantedGeometry!.y - deniedGeometry!.y)).toBeLessThan(1);
    expect(Math.abs(grantedGeometry!.width - deniedGeometry!.width)).toBeLessThan(1);
    expect(Math.abs(grantedGeometry!.height - deniedGeometry!.height)).toBeLessThan(1);
  });
});
