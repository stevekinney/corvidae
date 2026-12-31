/// <reference lib="dom" />
/**
 * COR-3744: `--cinder-markdown-editor-link-panel-title-font-weight` sets the weight of the link
 * panel's heading, from the field or an ancestor of it, also where the field is in a `Modal`.
 */
import { fixtureEntry } from '@lostgradient/testing/playwright/editor-fixture';
import { expect, test, type Page } from '@playwright/test';

const entry = fixtureEntry('markdown-field-caret');

/** Sets the property on the nearest `ancestor` of the panel, and reads the heading. */
const weightFrom = (page: Page, ancestor: string) =>
  page.getByRole('heading', { name: 'Insert Link' }).evaluate((heading, selector) => {
    const holder = heading.closest<HTMLElement>(selector)!;
    const property = '--cinder-markdown-editor-link-panel-title-font-weight';
    holder.style.setProperty(property, '500');
    const { fontWeight } = getComputedStyle(heading);
    holder.style.removeProperty(property);
    return fontWeight;
  }, ancestor);

for (const [name, ancestors] of [
  ['paragraph', ['.cinder-markdown-field', 'body', 'html']],
  // The dialog stays where the page renders it, so what surrounds it reaches the panel too.
  ['sheet', ['.cinder-markdown-field', 'dialog', 'body', 'html']],
] as const) {
  test(`the link panel's heading takes the weight set around the field: ${name}`, async ({
    page,
  }) => {
    await page.goto(entry.route, { waitUntil: 'load' });
    await page.getByRole('button', { name: `Open ${name}`, exact: true }).click();
    await expect(page.locator('.ProseMirror')).toBeFocused();
    await page.getByRole('button', { name: 'Insert Link' }).click();
    const heading = page.getByRole('heading', { name: 'Insert Link' });
    await expect(heading).toBeVisible();
    await expect(heading).toHaveCSS('font-weight', '600');
    for (const ancestor of ancestors) {
      expect(await weightFrom(page, ancestor), ancestor).toBe('500');
    }
    await expect(heading).toHaveCSS('font-weight', '600');
  });
}
