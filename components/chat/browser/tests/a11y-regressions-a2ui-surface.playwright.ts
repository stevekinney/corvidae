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
  test('A2UI Modals open from their triggers, can be closed, and pass axe', async ({
    componentPage,
  }) => {
    const entry = getEntry('a2ui-surface');
    const fixture = getFixture(entry, 'assertion');
    const page = await componentPage.open({
      entry,
      theme: lightTheme,
      viewport: desktopViewport,
      fixtureName: 'assertion',
      fixtureContentHash: fixture.fixtureContentHash,
    });
    const surface = page.locator('#fixture-a2ui-surface');

    for (const [trigger, title, body] of [
      ['Show details', 'Show details', 'Ships in two business days.'],
      ['Read the terms', 'Read the terms', 'Returns are accepted within thirty days.'],
      ['Open', 'Dialog', 'We send at most one email a month.'],
    ] as const) {
      await surface.getByRole('button', { name: trigger }).click();
      const dialog = page.getByRole('dialog', { name: title });
      await expect(dialog).toBeVisible();
      await expect(dialog).toContainText(body);
      expectNoViolations(
        'a2ui-surface',
        `modal ${trigger}`,
        await runAxe(
          page,
          { slug: 'a2ui-surface', theme: lightTheme, viewport: 'desktop', fixture: 'assertion' },
          { include: ['#fixture-a2ui-surface', '[role="dialog"]'] },
        ),
      );
      await dialog.getByRole('button', { name: /close/i }).click();
      await expect(dialog).toBeHidden();
      await expect(surface.getByRole('button', { name: trigger })).toBeFocused();
    }
  });
});
