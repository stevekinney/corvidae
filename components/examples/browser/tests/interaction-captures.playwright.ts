import { captureScreenshot, loadManifest, VIEWPORTS } from '@lostgradient/testing';
import { expect, test } from '../../../../testing/testing/src/playwright/capture-font-test.ts';
import {
  expectVerticalPlacementGeometry,
  openOverlayFixture,
  scrollFixtureTo,
} from '../../../../testing/testing/src/playwright/overlay-fixture-helpers.ts';
import { interactionCaptures, stateCaptures } from '../fixture-support/src/capture-inventory.ts';

// The screenshots these tests record come from the visual renderer, which gives its screenshots a
// bold-capable font (COR-3172). A browser launch option applies to a whole file, so the tests that
// capture one live here, apart from the behavioral specs whose geometry is measured against the stock
// font (COR-3198).

const desktop = VIEWPORTS.find((viewport) => viewport.name === 'desktop');
const megaMenuEntry = loadManifest().find((entry) => entry.slug === 'mega-menu');

if (!megaMenuEntry) {
  throw new Error('Cached testing manifest does not include slug "mega-menu".');
}

if (!desktop) {
  throw new Error('Desktop viewport fixture is missing.');
}

test(interactionCaptures.nestedMegaMenu.title, async ({ componentPage }) => {
  const page = await componentPage.open({
    entry: megaMenuEntry,
    theme: 'light',
    viewport: desktop,
  });

  const products = page.locator('summary', { hasText: 'Products' });
  await products.focus();
  await products.press('ArrowDown');

  const components = page.locator('a[href="/components"]');
  await expect(components).toBeFocused();
  await components.press('Tab');

  const designTokens = page.locator('a[href="/tokens"]');
  await expect(designTokens).toBeFocused();
  await designTokens.press('Tab');

  const frontend = page.locator('summary', { hasText: 'Frontend' });
  await expect(frontend).toBeFocused();

  await frontend.press('ArrowDown');
  const backend = page.locator('summary', { hasText: 'Backend' });
  await expect(backend).toBeFocused();

  await backend.press('ArrowRight');
  const apis = page.getByRole('link', { name: 'APIs' });
  await expect(apis).toBeFocused();

  await captureScreenshot(page, interactionCaptures.nestedMegaMenu.key);

  await apis.press('ArrowLeft');
  await expect(backend).toBeFocused();

  await backend.press('Escape');
  await expect(products).toBeFocused();
  await expect(page.locator('details[open] .cinder-mega-menu__content')).toHaveCount(0);
});

test(interactionCaptures.megaMenuAccessibility.title, async ({ componentPage }) => {
  const page = await componentPage.open({
    entry: megaMenuEntry,
    theme: 'light',
    viewport: desktop,
  });
  // Snapshot mode intentionally renders only the component fixture, so switch to the
  // documentation route before checking the Accessibility section. captureScreenshot()
  // applies the repository's deterministic screenshot styling before it records the page.
  // The application fixture owns the accessibility shortcut content used by this assertion.

  const accessibility = page.locator('#accessibility');
  const keyList = accessibility.locator('.dx-keys__key-list');
  await expect(keyList.locator('.cinder-kbd')).toHaveCount(6);
  const shortcutLayout = await keyList.evaluate((list) => {
    const alternatives = Array.from(list.querySelectorAll('.dx-keys__alternative'));
    const ungroupedSeparators = alternatives.some((group) => {
      const separator = group.querySelector('.dx-keys__separator');
      const key = group.querySelector('.cinder-kbd');
      return !separator || !key || separator.parentElement !== group || key.parentElement !== group;
    });
    const keys = Array.from(list.querySelectorAll<HTMLElement>('.cinder-kbd'));
    const overflows = keys.some((key) => {
      return key.scrollHeight > key.clientHeight || key.scrollWidth > key.clientWidth;
    });
    list.closest('#accessibility')?.scrollIntoView({ block: 'start' });
    return {
      alternativeCount: alternatives.length,
      directSeparatorCount: list.querySelectorAll(':scope > .dx-keys__separator').length,
      ungroupedSeparators,
      overflows,
    };
  });
  expect(shortcutLayout).toEqual({
    alternativeCount: 5,
    directSeparatorCount: 0,
    ungroupedSeparators: false,
    overflows: false,
  });

  await captureScreenshot(page, interactionCaptures.megaMenuAccessibility.key);
});

test(interactionCaptures.popoverPosition.title, async ({ page }) => {
  await openOverlayFixture(page, 'popover');
  await scrollFixtureTo(page, { top: 120, left: 140 });
  const trigger = page.getByTestId('transformed-popover-trigger');
  await trigger.click();
  const panel = page.locator('.transformed-ancestor-popover-panel');
  await expect(panel).toHaveAttribute('data-cinder-position-ready', 'true');
  const triggerBox = await trigger.boundingBox();
  const overlayBox = await panel.boundingBox();
  expect(triggerBox).not.toBeNull();
  expect(overlayBox).not.toBeNull();
  expectVerticalPlacementGeometry(
    triggerBox!,
    overlayBox!,
    await panel.getAttribute('data-cinder-placement'),
  );
  await captureScreenshot(page, interactionCaptures.popoverPosition.key);
});

test(interactionCaptures.tooltipPosition.title, async ({ page }) => {
  await openOverlayFixture(page, 'tooltip');
  await scrollFixtureTo(page, { top: 120, left: 140 });
  const trigger = page.getByTestId('transformed-tooltip-trigger');
  await trigger.hover();
  const tooltip = page.getByRole('tooltip', { name: 'Transformed ancestor tooltip anchor' });
  await expect(tooltip).toHaveAttribute('data-cinder-position-ready', 'true');
  const triggerBox = await trigger.boundingBox();
  const overlayBox = await tooltip.boundingBox();
  expect(triggerBox).not.toBeNull();
  expect(overlayBox).not.toBeNull();
  expectVerticalPlacementGeometry(
    triggerBox!,
    overlayBox!,
    await tooltip.getAttribute('data-cinder-placement'),
  );
  await captureScreenshot(page, interactionCaptures.tooltipPosition.key);
});

for (const { title, width, focus, key } of stateCaptures) {
  test(title, async ({ componentPage }) => {
    const entry = loadManifest().find((candidate) => candidate.slug === key.slug);
    if (!entry) throw new Error(`Cached testing manifest does not include slug "${key.slug}".`);
    const page = await componentPage.open({
      entry,
      theme: key.theme,
      viewport: { name: key.viewport, width, height: 900 },
      fixtureName: 'assertion',
      hasTouch: width === 320,
    });
    // The pointer starts in the top left corner, where a touch-sized hit area would take its hover.
    await page.mouse.move(width - 1, 899);
    if (focus !== undefined) {
      await page.keyboard.press('Tab');
      await expect(page.getByRole('slider', { name: focus })).toBeFocused();
    }
    await captureScreenshot(page, key);
  });
}
