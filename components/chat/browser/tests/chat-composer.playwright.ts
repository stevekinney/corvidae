/**
 * The chat composer as a rich text Markdown editor in a real browser (COR-3205): typing Markdown
 * formats it, a shortcut formats the words typed next, Enter sends the Markdown, and a draft the
 * host kept comes back formatted after a reload.
 */
import { fixtureRoute } from '@lostgradient/testing/playwright/editor-fixture';
import { expect, test, type Page } from '@playwright/test';

/** The fixture as a host that stores each edit and puts the stored draft back on load. */
const DRAFT_HOST = `${fixtureRoute('chat-composer')}&drafts=1`;

function composerOf(page: Page) {
  return page.locator('.chat-input-editor[data-ready] .ProseMirror');
}

test.describe('the rich text composer', () => {
  test('types and formats Markdown, sends it, and restores a kept draft', async ({ page }) => {
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text());
    });

    await page.goto(DRAFT_HOST, { waitUntil: 'load' });
    const composer = composerOf(page);
    await expect(composer).toBeVisible();
    await expect(composer).toHaveRole('textbox');
    await expect(composer).toHaveAttribute('aria-multiline', 'true');

    // Typed Markdown is drawn formatted, and a shortcut formats what is typed after it.
    await composer.click();
    await page.keyboard.type('Refund *order* ');
    await expect(composer.locator('em')).toHaveText('order');
    await page.keyboard.press('ControlOrMeta+b');
    await page.keyboard.type('today');
    await page.keyboard.press('ControlOrMeta+b');
    await page.keyboard.type(' at snake_case_name');
    await expect(composer.locator('strong')).toHaveText('today');

    // Enter sends the Markdown exactly, with no stray escape, and clears the box.
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('chat-composer-submitted')).toHaveText(
      'Refund *order* **today** at snake_case_name',
    );
    await expect(composer).toHaveText('');

    // A draft the host kept comes back, formatted, after a reload.
    await composer.click();
    await page.keyboard.type('Keep **this** for later');
    await expect(composer.locator('strong')).toHaveText('this');
    await page.reload({ waitUntil: 'load' });
    const restored = composerOf(page);
    await expect(restored).toHaveText('Keep this for later');
    await expect(restored.locator('strong')).toHaveText('this');
    await restored.click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('chat-composer-submitted')).toHaveText('Keep **this** for later');

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });
});
