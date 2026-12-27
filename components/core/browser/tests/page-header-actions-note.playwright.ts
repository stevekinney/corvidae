/// <reference lib="dom" />
/**
 * A PageHeader's caption under its actions (`actionsNote`): in a wide header it sits under the
 * actions at the inline end and never narrows the title; below 640px of header width it starts the
 * line under the actions. Measured on the `page-header` assertion fixture with `?actions-note=1`,
 * which adds the two headers without touching the default fixture's baselines.
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page } from '@playwright/test';

/** One header of the width-and-shape matrix: its boxes, and the words its note broke inside. */
function readNoteCase(page: Page, id: string) {
  return page.getByTestId(id).evaluate((root) => {
    const box = (element: Element) => {
      const { left, right, top, width } = element.getBoundingClientRect();
      return { left, right, top, width };
    };
    const note = root.querySelector('.cinder-page-header__actions-note');
    const broken: string[] = [];
    const text = note?.firstChild;
    if (text?.textContent) {
      for (const match of text.textContent.matchAll(/\S+/gu)) {
        const range = document.createRange();
        range.setStart(text, match.index);
        range.setEnd(text, match.index + match[0].length);
        // A word broken across lines has a rectangle on each.
        const lines = new Set([...range.getClientRects()].map((rect) => Math.round(rect.top)));
        // A hyphen is an ordinary break opportunity, not a break inside a word.
        if (lines.size > 1 && !match[0].includes('-')) broken.push(match[0]);
      }
    }
    return {
      header: box(root.querySelector('.cinder-page-header')!),
      title: box(root.querySelector('.cinder-page-header__heading-group')!),
      note: note === null ? null : box(note),
      noteOverflow: note === null ? 0 : note.scrollWidth - note.clientWidth,
      create: [...root.querySelectorAll('.cinder-page-header__create-slot button')].map(box),
      actions: [
        ...root.querySelectorAll(
          '.cinder-page-header__actions:not(.cinder-page-header__create-slot) button',
        ),
      ].map(box),
      broken,
    };
  });
}

const SHAPES = ['icon', 'create', 'icon-create', 'labeled-create', 'labeled', 'long-word'] as const;

for (const theme of ['light', 'dark'] as const) {
  test(`a note reads as a sentence under any action and moves none, ${theme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    await resizeAndSettle(page, { width: 1280, height: 900 });
    await page.goto(`${fixtureRoute('page-header')}&actions-note=1`, { waitUntil: 'load' });
    await page.getByTestId('note-760-icon-with').waitFor({ state: 'visible' });
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await page.locator('[data-inline-size]').evaluateAll((hosts) => {
      for (const host of hosts as HTMLElement[]) {
        host.style.inlineSize = `${host.dataset['inlineSize']}px`;
      }
    });
    const near = (first: number, second: number, label: string) =>
      expect(Math.abs(first - second), label).toBeLessThanOrEqual(0.5);

    for (const shape of SHAPES) {
      for (const width of [760, 513]) {
        const label = `${shape} at ${width}px`;
        const noted = await readNoteCase(page, `note-${width}-${shape}-with`);
        const plain = await readNoteCase(page, `note-${width}-${shape}-without`);
        expect(noted.broken, label).toStrictEqual([]);
        expect(noted.note!.width, label).toBeGreaterThanOrEqual(96);
        expect(noted.note!.right, label).toBeLessThanOrEqual(noted.header.right + 0.5);
        expect(noted.note!.left, label).toBeGreaterThanOrEqual(noted.header.left - 0.5);
        // The create "+" keeps its edge at both widths, and every action at the wide one.
        noted.create.forEach((create, index) =>
          near(create.right, plain.create[index]!.right, `${label}: create`),
        );
        if (width === 760) {
          noted.actions.forEach((action, index) =>
            near(action.right, plain.actions[index]!.right, `${label}: action ${index}`),
          );
          // The title gives way only to the column of actions and note, and one gap.
          const column = noted.header.right - noted.title.right;
          near(column, noted.header.right - noted.note!.left + 12, `${label}: title`);
        } else {
          // Under the title, the actions start at the header's start as before.
          noted.actions.forEach((action) => near(action.left, noted.header.left, label));
        }
      }
    }
    // Under an action at least as wide as the floor, the column is the action's own width.
    const labeled = await readNoteCase(page, 'note-760-labeled-with');
    expect(labeled.actions[0]!.width).toBeGreaterThanOrEqual(96);
    near(labeled.note!.width, labeled.actions[0]!.width, 'labeled: note as wide as its action');
  });
}

test('the caption sits under the actions, at the inline end when wide and at the start when narrow', async ({
  page,
}) => {
  await page.goto(`${fixtureRoute('page-header')}&actions-note=1`, { waitUntil: 'load' });
  await page.locator('[data-testid="actions-note-narrow"]').waitFor({ state: 'visible' });
  const read = await page.evaluate(() => {
    const measure = (width: string) => {
      const root = document.querySelector(`[data-testid="actions-note-${width}"]`);
      const box = (selector: string) => {
        const element = root?.querySelector(selector);
        if (!element) return null;
        const { top, bottom, left, right } = element.getBoundingClientRect();
        return { top, bottom, left, right };
      };
      const note = root?.querySelector('.cinder-page-header__actions-note');
      return {
        header: box('.cinder-page-header'),
        title: box('.cinder-page-header__title'),
        actions: box('.cinder-page-header__actions'),
        note: box('.cinder-page-header__actions-note'),
        describedBy: root
          ?.querySelector('.cinder-page-header__actions')
          ?.getAttribute('aria-describedby'),
        noteId: note?.id,
      };
    };
    return { wide: measure('wide'), narrow: measure('narrow') };
  });
  const { wide, narrow } = read;
  for (const header of [wide, narrow]) {
    // Under the actions, and the actions' group is described by it.
    expect(header.note!.top).toBeGreaterThanOrEqual(header.actions!.bottom - 1);
    expect(header.describedBy).toBe(header.noteId);
  }
  // Wide: at the inline end, no wider than the actions, and the title keeps its line.
  expect(Math.abs(wide.note!.right - wide.header!.right)).toBeLessThanOrEqual(1);
  expect(wide.note!.left).toBeGreaterThanOrEqual(wide.actions!.left - 1);
  expect(wide.title!.right).toBeLessThanOrEqual(wide.actions!.left);
  // Narrow: the title takes the row, and the caption starts the line under the actions.
  expect(narrow.actions!.top).toBeGreaterThanOrEqual(narrow.title!.bottom - 1);
  expect(Math.abs(narrow.note!.left - narrow.header!.left)).toBeLessThanOrEqual(1);
});
