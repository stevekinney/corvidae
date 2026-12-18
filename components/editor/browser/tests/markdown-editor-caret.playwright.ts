import type { ComponentEntry, Viewport } from '@lostgradient/testing';
import { expect, test } from '@lostgradient/testing/playwright/component-page-fixture';
import { fixtureEntry } from '@lostgradient/testing/playwright/editor-fixture';
import type { Page } from '@playwright/test';

// Real-browser authority for MarkdownEditor's caret surface: the rectangle `getCaretRect()` reports
// has to sit on the line the caret is on, and the reference-completion example has to open
// Cinder's CommandMenu at that caret with nothing between the editor and the menu. happy-dom has
// no layout, so the unit tests stub `coordsAtPos`; only a browser can show the real rectangle.

const entry = fixtureEntry('markdown-editor-caret');
const VIEWPORT: Viewport = { name: 'desktop', width: 1280, height: 800 };
const CARET_MOUNT = '#caret-editor-mount';
const EXAMPLE_MOUNT = '#example-mount-reference-completion';
/**
 * The tolerance the CommandMenu caret source contract allows between the caret and the menu's
 * top-left corner (COR-3204 AC8): 12 pixels horizontally, and 12 pixels plus the menu's offset
 * vertically, because the menu opens one offset below the caret rather than on it.
 */
const MENU_TOLERANCE = 12;
/**
 * The gap CommandMenu leaves between the caret's bottom edge and the menu's top edge: its default
 * `offset` prop (6). The menu opens below the caret, so the vertical bound is the tolerance plus
 * this gap; the horizontal bound is the tolerance alone, because the menu is start-aligned.
 */
const MENU_OFFSET = 6;

type ComponentPage = {
  open(args: {
    entry: ComponentEntry;
    theme: 'light';
    viewport: Viewport;
    fixtureName: string;
  }): Promise<Page>;
};

async function openFixture(
  componentPage: ComponentPage,
  fixtureName = 'assertion',
  viewport: Viewport = VIEWPORT,
): Promise<Page> {
  const page = await componentPage.open({
    entry,
    theme: 'light',
    viewport,
    fixtureName,
  });
  for (const mount of [CARET_MOUNT, EXAMPLE_MOUNT]) {
    await expect(page.locator(`${mount} .markdown-editor-wrapper`)).toHaveAttribute(
      'data-ready',
      'true',
    );
  }
  return page;
}

/** The caret as the browser draws it: left edge, top and bottom, in viewport coordinates. */
async function readCaret(page: Page): Promise<{ left: number; top: number; bottom: number }> {
  return page.evaluate(() => {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) throw new Error('No selection.');
    const range = selection.getRangeAt(0).cloneRange();
    range.collapse(true);
    const caret = range.getClientRects()[0] ?? range.getBoundingClientRect();
    return { left: caret.left, top: caret.top, bottom: caret.bottom };
  });
}

test.describe('MarkdownEditor caret surface', () => {
  test('the caret rectangle falls inside the line the caret is on', async ({ componentPage }) => {
    const page = await openFixture(componentPage);
    const editor = page.locator(`${CARET_MOUNT} .ProseMirror`);
    // The fixture holds a sentence with a chip at rest; the caret rectangle is measured on two
    // plain lines, so start from an empty document.
    await editor.click();
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.press('Backspace');
    await page.keyboard.type('First line of the message');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('Second line of the message');

    await page.locator('#read-caret-rectangle').click();
    const output = page.getByTestId('caret-rectangle');
    await expect(output).not.toHaveText('');
    const caret = JSON.parse((await output.textContent()) ?? 'null') as {
      top: number;
      bottom: number;
    };

    // The second line is the last line box of the paragraph: a range over its text gives its box.
    const secondLine = await editor.evaluate((element) => {
      const paragraph = element.querySelector('p');
      const text = paragraph?.lastChild;
      if (!text || text.nodeType !== Node.TEXT_NODE) throw new Error('No second line text');
      const range = document.createRange();
      range.selectNodeContents(text);
      const box = range.getBoundingClientRect();
      return { top: box.top, bottom: box.bottom };
    });
    const firstLine = await editor.evaluate((element) => {
      const text = element.querySelector('p')?.firstChild;
      if (!text || text.nodeType !== Node.TEXT_NODE) throw new Error('No first line text');
      const range = document.createRange();
      range.selectNodeContents(text);
      const box = range.getBoundingClientRect();
      return { top: box.top, bottom: box.bottom };
    });

    expect(secondLine.top).toBeGreaterThan(firstLine.top);
    // Sub-pixel rounding between the caret's coordinates and the range's box is not a defect.
    expect(caret.top).toBeGreaterThanOrEqual(secondLine.top - 1);
    expect(caret.bottom).toBeLessThanOrEqual(secondLine.bottom + 1);
    expect(caret.top).toBeGreaterThan(firstLine.bottom - 1);
  });

  test('the fixture shows a reference chip at rest, in the middle of its line', async ({
    componentPage,
  }) => {
    const page = await openFixture(componentPage);
    const editor = page.locator(`${CARET_MOUNT} .ProseMirror`);
    const chip = editor.getByRole('img', { name: 'Person Grace Hopper' });
    await expect(chip).toBeVisible();
    // The chip is Cinder's Chip, which never wraps its label, and text runs on both sides of it.
    await expect(chip).toHaveCSS('white-space', 'nowrap');
    const line = await editor.locator('p').evaluate((paragraph) => {
      const range = document.createRange();
      range.selectNodeContents(paragraph);
      const { left, right } = range.getBoundingClientRect();
      return { left, right };
    });
    const box = await chip.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThan(line.left);
    expect(box!.x + box!.width).toBeLessThan(line.right);
  });

  // The two open states the visual sweep captures. The fixture puts each in place on load (the
  // editor's Markdown ends in the trigger, its own view places the caret, the menu's `open` is
  // bound), so nothing is typed. At 375 pixels the caret of the second state is at the inline end
  // of the line, and the menu must still sit inside the viewport.
  for (const name of ['completion-open', 'completion-open-inline-end']) {
    test(`the ${name} state opens the menu at the caret`, async ({ componentPage }) => {
      const mobile: Viewport = { name: 'mobile', width: 375, height: 900 };
      const page = await openFixture(componentPage, name, mobile);
      const panel = page.locator('.cinder-command-menu');
      await expect(panel).toBeVisible();
      await expect(panel).toHaveAttribute('data-cinder-position-ready', 'true');
      const box = await panel.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(mobile.width);
    });
  }

  test('an @ completion opens the CommandMenu at the caret and inserts a chip', async ({
    componentPage,
  }) => {
    const page = await openFixture(componentPage);
    const editor = page.locator(`${EXAMPLE_MOUNT} .ProseMirror`);
    await editor.click();
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.press('Backspace');
    // The caret goes in the middle item of a list: a sibling above lets the editor's own Tab
    // binding indent it, and a longer line below lets an unclaimed Arrow Down move the caret. The
    // shorter line above puts the caret at the end of "two" when Arrow Up leaves the third item.
    await page.keyboard.type('- first');
    await page.keyboard.press('Enter');
    await page.keyboard.type('two');
    await page.keyboard.press('Enter');
    await page.keyboard.type('a longer third item');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.type(' @a');

    // The panel is the positioned element. The editor's placeholder popup is also a listbox, but
    // it is hidden, so find the menu by its panel class.
    const panel = page.locator('.cinder-command-menu');
    await expect(panel).toBeVisible();
    await expect(panel).toHaveAttribute('data-cinder-position-ready', 'true');
    const options = panel.getByRole('option');
    await expect(options).toHaveCount(3);

    // The panel resolves its position asynchronously after each change: poll until it settles.
    await expect(async () => {
      const caret = await readCaret(page);
      const box = await panel.boundingBox();
      expect(box).not.toBeNull();
      expect(Math.abs((box?.x ?? 0) - caret.left)).toBeLessThanOrEqual(MENU_TOLERANCE);
      expect(Math.abs((box?.y ?? 0) - caret.bottom)).toBeLessThanOrEqual(
        MENU_TOLERANCE + MENU_OFFSET,
      );
    }).toPass();

    // Arrow Down is the menu's: the active option moves and the caret stays on its line.
    const caretBefore = await readCaret(page);
    const active = panel.locator('[role="option"][aria-selected="true"]');
    await expect(active).toContainText('Ada Lovelace');
    await page.keyboard.press('ArrowDown');
    await expect(active).toContainText('Grace Hopper');
    expect(await readCaret(page)).toEqual(caretBefore);
    await expect(editor.locator('li')).toHaveCount(3);
    await expect(editor.locator('li').nth(1)).toContainText('two @a');

    // Tab is the menu's too: it selects the active option and inserts the chip, and the editor
    // neither indents the list item nor moves focus.
    await page.keyboard.press('Tab');

    await expect(panel).toBeHidden();
    await expect(editor.getByRole('img', { name: 'Person Grace Hopper' })).toBeVisible();
    await expect(editor).toBeFocused();
    await expect(editor.locator('li')).toHaveCount(3);
    await expect(editor.locator('ul ul')).toHaveCount(0);
    await expect(editor.locator('li').nth(1)).toContainText('two');

    // The editor yields Enter to the open menu as well: it selects, and no new item appears.
    await page.keyboard.type(' and @al');
    await expect(panel).toBeVisible();
    await page.keyboard.press('Enter');

    await expect(panel).toBeHidden();
    await expect(editor.getByRole('img', { name: 'Person Alan Turing' })).toBeVisible();
    await expect(editor.locator('li')).toHaveCount(3);
    await expect(page.locator(`${EXAMPLE_MOUNT} code`)).toHaveText(
      '* first * two [Grace Hopper](person:grace) and [Alan Turing](person:alan) * a longer third item',
    );
  });
});
