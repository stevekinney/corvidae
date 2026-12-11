import type { ComponentEntry, Theme, Viewport } from '@lostgradient/testing';
import { loadManifest, VIEWPORTS } from '@lostgradient/testing';
import type { Page } from '@playwright/test';

import { expect, test } from '@lostgradient/testing/playwright/component-page-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';

/**
 * COR-2992: the DropZone overlay while a file is dragged over the window. The fixture starts a
 * real drag (a `dragenter` carrying a `File`), so the overlay is open when the page settles. Its
 * label wears the drag-active face of FileUpload's dropzone: a solid accent edge of the same
 * weight, on a tint of the accent over an opaque surface.
 */
const allEntries = loadManifest();

type ComponentPage = {
  open(args: {
    entry: ComponentEntry;
    theme: Theme;
    viewport: Viewport;
    fixtureName?: string;
    fixtureContentHash?: string;
  }): Promise<Page>;
};

async function openFixture(componentPage: ComponentPage, theme: Theme = 'light'): Promise<Page> {
  const entry = allEntries.find((candidate) => candidate.slug === 'drop-zone');
  expect(entry, 'drop-zone must be present in the fixture manifest').toBeDefined();
  const fixture = entry?.fixtures?.find((candidate) => candidate.name === 'assertion');
  expect(fixture, 'drop-zone must expose its assertion fixture').toBeDefined();
  const page = await componentPage.open({
    entry: entry!,
    theme,
    viewport: VIEWPORTS.find((viewport) => viewport.name === 'desktop')!,
    fixtureName: fixture!.name,
    fixtureContentHash: fixture!.fixtureContentHash,
  });
  await resizeAndSettle(page, { width: 1200, height: 900 });
  return page;
}

test.describe('DropZone overlay (computed style)', () => {
  test('a file drag over the window shows the overlay and its label', async ({ componentPage }) => {
    const page = await openFixture(componentPage);
    const overlay = page.locator('#drop-zone-overlay');

    await expect(overlay).toHaveAttribute('data-cinder-active', '');
    await expect(overlay.locator('.cinder-drop-zone__label')).toBeVisible();
    await expect(overlay.locator('.cinder-drop-zone__label')).toHaveText('Drop files to add them');
    // It covers the window and never takes the pointer.
    expect(
      await overlay.evaluate((element) => {
        const style = getComputedStyle(element);
        const box = element.getBoundingClientRect();
        return {
          position: style.position,
          pointerEvents: style.pointerEvents,
          covers: box.width === innerWidth && box.height === innerHeight,
        };
      }),
    ).toEqual({ position: 'fixed', pointerEvents: 'none', covers: true });
  });

  test('the label wears the drag-active face of a FileUpload dropzone', async ({
    componentPage,
  }) => {
    const page = await openFixture(componentPage);
    const face = (selector: string) =>
      page.locator(selector).evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          style: style.borderTopStyle,
          width: style.borderTopWidth,
          color: style.borderTopColor,
          background: style.backgroundColor,
        };
      });
    const label = await face('#drop-zone-overlay .cinder-drop-zone__label');
    const reference = await face('[data-testid="file-upload-reference"]');

    expect(label.style).toBe('solid');
    expect(label.style).toBe(reference.style);
    expect(label.width).toBe('2px');
    expect(label.width).toBe(reference.width);
    expect(label.color).toBe(reference.color);

    // The tint mixes into an opaque surface, so the scrim does not show through the label, and it
    // is not the plain raised surface.
    const raised = await page.evaluate(() => {
      const probe = document.createElement('div');
      probe.style.backgroundColor = 'var(--cinder-surface-raised)';
      document.body.append(probe);
      const color = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return color;
    });
    // An opaque colour serializes with no alpha (`rgb(...)`, or `color(srgb ...)` for a mix).
    expect(label.background).not.toContain('rgba(');
    expect(label.background).not.toContain('/');
    expect(label.background).not.toBe(raised);
  });

  for (const theme of ['light', 'dark'] as const) {
    test(`the label background equals the drag-active FileUpload background in ${theme}`, async ({
      componentPage,
    }) => {
      const page = await openFixture(componentPage, theme);
      const background = (selector: string) =>
        page.locator(selector).evaluate((element) => getComputedStyle(element).backgroundColor);
      const label = await background('#drop-zone-overlay .cinder-drop-zone__label');
      const reference = await background('[data-testid="file-upload-reference"]');

      expect(label).toBe(reference);
    });
  }
});
