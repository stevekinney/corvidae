import { expect, test } from '@playwright/test';
import type {
  ComponentEntry,
  FixtureCategory,
  ManifestFixtureEntry,
  Theme,
  Viewport,
  ViewportName,
} from '../index.ts';
import {
  applyInteractions,
  captureScreenshot,
  evaluateAxeGate,
  fixtureSweepCapturePlan,
  runAxe,
  writeScreenshotMetadata,
} from '../index.ts';

type ComponentPage = {
  open(args: {
    entry: ComponentEntry;
    theme: Theme;
    viewport: Viewport;
    fixtureName?: string;
    fixtureContentHash?: string;
    hasTouch?: boolean;
  }): Promise<import('@playwright/test').Page>;
};

/** Pending syntax highlighters report this state while their render is unresolved. */
export const PENDING_HIGHLIGHT_SELECTOR = '[data-cinder-highlight-state="pending"]';
/** A fixture-local region that intentionally holds its highlighter for a dedicated interaction test. */
export const FIXTURE_PENDING_HIGHLIGHT_REGION_SELECTOR = '[data-cinder-fixture-highlight-pending]';

/** Mobile fixture captures exercise the same coarse-pointer rules that a phone uses. */
export function hasTouchForViewport(viewport: Viewport): boolean {
  return viewport.name === 'mobile';
}

/** Leave the PolicyLock pointer target and observe its tooltip finish closing before capture. */
export async function settlePolicyLockResting(
  page: import('@playwright/test').Page,
): Promise<void> {
  const lock = page.locator('.cinder-policy-lock');
  await expect(lock).toBeVisible();
  const bounds = await lock.boundingBox();
  const viewport = page.viewportSize();
  if (bounds === null || viewport === null) throw new Error('PolicyLock capture needs a viewport');
  const x = bounds.x + bounds.width / 2 < viewport.width / 2 ? viewport.width - 1 : 0;
  const y = bounds.y + bounds.height / 2 < viewport.height / 2 ? viewport.height - 1 : 0;
  await page.mouse.move(x, y);
  const tooltip = page.locator('.cinder-tooltip');
  await expect(tooltip).toHaveCount(1);
  await expect(tooltip).toHaveAttribute('aria-hidden', 'true');
  await expect(tooltip).not.toHaveAttribute('data-cinder-visible', '');
}

async function uncontrolledPendingHighlightCount(
  page: import('@playwright/test').Page,
): Promise<number> {
  return await page
    .locator(PENDING_HIGHLIGHT_SELECTOR)
    .evaluateAll((elements, pendingRegionSelector) => {
      return elements.filter((element) => element.closest(pendingRegionSelector) === null).length;
    }, FIXTURE_PENDING_HIGHLIGHT_REGION_SELECTOR);
}

function fixtureCategory(fixture: ManifestFixtureEntry): FixtureCategory {
  return fixture.category;
}

function fixtureMasks(fixture: ManifestFixtureEntry) {
  return fixture.mask;
}

async function captureState(
  page: import('@playwright/test').Page,
  key: { slug: string; theme: Theme; viewport: ViewportName; fixture: string },
  entry: ComponentEntry,
  category: FixtureCategory,
  route: string,
  fixtureContentHash: string,
  masks: ManifestFixtureEntry['mask'],
): Promise<void> {
  await captureScreenshot(page, key, masks === undefined ? undefined : { masks });
  await writeScreenshotMetadata({
    key,
    component: entry.name,
    category,
    route,
    fixtureContentHash,
    mask: masks,
  });
}

async function assertAxe(
  page: import('@playwright/test').Page,
  key: { slug: string; theme: Theme; viewport: ViewportName; fixture: string },
  category: FixtureCategory,
): Promise<void> {
  const buckets = await runAxe(page, key);
  test.info().annotations.push({
    type: 'axe',
    description: `C/S/M/m: ${buckets.critical.length}/${buckets.serious.length}/${buckets.moderate.length}/${buckets.minor.length}`,
  });
  test.info().annotations.push({ type: 'category', description: category });
  const decision = evaluateAxeGate(key, buckets);
  if (decision.status === 'allowed') {
    test.info().annotations.push({
      type: 'axe-allowed',
      description: `Allow-listed blocking violation(s): ${decision.reason}`,
    });
    return;
  }
  if (decision.status === 'fail') expect(decision.violations, decision.message).toHaveLength(0);
}

export async function runFixtureSweep(
  componentPage: ComponentPage,
  entry: ComponentEntry,
  theme: Theme,
  viewport: Viewport,
  fixture: ManifestFixtureEntry,
): Promise<void> {
  const page = await componentPage.open({
    entry,
    theme,
    viewport,
    fixtureName: fixture.name,
    fixtureContentHash: fixture.fixtureContentHash,
    hasTouch: hasTouchForViewport(viewport),
  });

  const key = {
    slug: entry.slug,
    theme,
    viewport: viewport.name,
    fixture: fixture.name,
  };
  const fixtureContentHash = fixture.fixtureContentHash;
  const currentUrl = new URL(page.url());
  const route = `${currentUrl.pathname}${currentUrl.search}`;

  const category = fixtureCategory(fixture);
  const masks = fixtureMasks(fixture);
  const { restingKey, interactionSteps, isMobileTabsKeyboardFixture } = fixtureSweepCapturePlan(
    key,
    fixture,
  );
  const hasInteractions = interactionSteps.length > 0;

  // Every fixture has a resting-state capture. Interaction fixtures
  // use a second key so their resulting state remains pixel-checked.
  // A fixture can leave a deliberately unresolved highlighter inside its own marked region.
  await expect.poll(() => uncontrolledPendingHighlightCount(page)).toBe(0);
  if (entry.slug === 'policy-lock' && fixture.name === 'assertion') {
    await settlePolicyLockResting(page);
  }
  await captureState(
    page,
    restingKey,
    entry,
    hasInteractions ? 'visual-contract' : category,
    route,
    fixtureContentHash,
    masks,
  );

  // Apply interaction steps (e.g. click trigger, focus input) before
  // accessibility assertions. Resting-state capture above remains
  // independent of the transition's resulting state.
  if (interactionSteps.length > 0) {
    await applyInteractions(page, interactionSteps, {
      component: entry.slug,
      fixture: fixture.name,
    });
    if (isMobileTabsKeyboardFixture) {
      await expect(page.locator('.cinder-tab-panel[data-cinder-value="activity"]')).toBeVisible();
    }
    await expect(page.locator('[data-cinder-position-ready="false"]')).toHaveCount(0);
    await captureScreenshot(page, key, masks === undefined ? undefined : { masks });
    await writeScreenshotMetadata({
      key,
      component: entry.name,
      category,
      route,
      fixtureContentHash,
      interact: interactionSteps,
      mask: masks,
    });
  }

  await assertAxe(page, key, category);
}
