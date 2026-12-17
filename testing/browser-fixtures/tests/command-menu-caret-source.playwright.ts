import type { Page } from '@playwright/test';

import { loadManifest, VIEWPORTS } from '@lostgradient/testing';
import { expect, test } from '@lostgradient/testing/playwright/component-page-fixture';
import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';

type Point = { left: number; bottom: number };

/** The caret's rectangle, read the way a host reads it: from the collapsed selection range. */
async function readCaretPoint(page: Page): Promise<Point> {
  return page.evaluate(() => {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) throw new Error('No selection.');
    const range = selection.getRangeAt(0);
    const direct = range.getClientRects()[0] ?? range.getBoundingClientRect();
    if (direct.width > 0 || direct.height > 0) return { left: direct.left, bottom: direct.bottom };
    // A collapsed range has no box in some browsers; the character before it does.
    const previous = document.createRange();
    previous.setStart(range.startContainer, range.startOffset - 1);
    previous.setEnd(range.startContainer, range.startOffset);
    const rect = previous.getBoundingClientRect();
    return { left: rect.right, bottom: rect.bottom };
  });
}

// CommandMenu anchored to a contenteditable host through a caret source: the menu positions from
// the rectangle the host supplies, not from a text-field mirror. The menu sits `offset` (6px)
// below the caret and starts at its left edge, so its top-left corner is near the caret's
// bottom-left corner; 12px leaves room for subpixel and rounding differences.
test.describe('command menu caret source', () => {
  test('opens at the caret of a contenteditable host and follows it as the caret moves', async ({
    page,
  }) => {
    await page.goto(fixtureRoute('command-menu-caret-source'));

    const host = page.locator('#example-mount-slash-in-contenteditable [contenteditable="true"]');
    await expect(host).toBeVisible();
    await host.click();
    await page.keyboard.type('/');

    // CommandMenu portals its panel to `document.body`, so it is not inside the mount.
    const menu = page.locator('.cinder-command-menu');
    await expect(menu).toBeVisible();
    await expect(menu).toHaveAttribute('data-cinder-position-ready', 'true');
    await expect(host).toBeFocused();
    await expect(host).toHaveAttribute('role', 'combobox');

    for (const typed of ['', 'su']) {
      if (typed) await page.keyboard.type(typed);
      await expect(menu).toHaveAttribute('data-cinder-position-ready', 'true');
      // The panel resolves its position asynchronously after each change; poll until it settles
      // on the caret instead of reading it once.
      await expect(async () => {
        const caret = await readCaretPoint(page);
        const box = await menu.boundingBox();
        expect(box).not.toBeNull();
        expect(Math.abs(box!.x - caret.left)).toBeLessThanOrEqual(12);
        expect(Math.abs(box!.y - caret.bottom)).toBeLessThanOrEqual(12);
      }).toPass();
    }

    await expect(menu.getByRole('option', { name: /Summary/ })).toBeVisible();
  });

  // The two `menu-open` states the visual sweep captures. The fixture puts each in place on load
  // (the host's text, a DOM `Range` for the caret, the menu's own `open`), so nothing is typed;
  // `componentPage.open` is what the sweep opens them with, and it blurs the focused element, which
  // must leave the menu open. At 375 pixels the caret of the second state is at the inline end of
  // the line, so the menu has to stay inside the viewport.
  for (const name of ['menu-open', 'menu-open-inline-end']) {
    test(`the ${name} state is open at the caret when the sweep opens it`, async ({
      componentPage,
    }) => {
      const entry = loadManifest().find(
        (candidate) => candidate.slug === 'command-menu-caret-source',
      );
      const mobile = VIEWPORTS.find((viewport) => viewport.name === 'mobile');
      if (!entry || !mobile)
        throw new Error('The caret source fixture or the mobile viewport is missing.');
      const page = await componentPage.open({
        entry,
        theme: 'light',
        viewport: mobile,
        fixtureName: name,
      });

      const menu = page.locator('.cinder-command-menu');
      await expect(menu).toBeVisible();
      await expect(menu).toHaveAttribute('data-cinder-position-ready', 'true');
      await expect(menu.getByRole('option', { name: /Summary/ })).toBeVisible();
      const box = await menu.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(mobile.width);
    });
  }
});
