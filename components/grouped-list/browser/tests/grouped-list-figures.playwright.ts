import { expect, test, type Page } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

// COR-3647: a page whose face widens the colon in its tabular figures can choose proportional
// ones for a list's lead and caption. The fixture's face has a 0.25em colon and a 0.6em tabular one.

/** The colon's advance in ems, in each part of a list that draws one. */
function colons(page: Page, list: string) {
  return page.getByTestId(list).evaluate(async (container) => {
    await document.fonts.ready;
    const colon = (row: string, part: string) => {
      const element = container.querySelector(
        `[data-testid="${row}"] .cinder-grouped-list-item__${part}`,
      )!;
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const at = walker.currentNode.textContent!.indexOf(':');
        if (at === -1) continue;
        const range = document.createRange();
        range.setStart(walker.currentNode, at);
        range.setEnd(walker.currentNode, at + 1);
        const size = Number.parseFloat(getComputedStyle(element).fontSize);
        return Math.round((range.getBoundingClientRect().width / size) * 100) / 100;
      }
      throw new Error(`${row} ${part} draws no colon`);
    };
    return {
      window: colon('timed', 'lead-window'),
      caption: colon('timed', 'lead-caption'),
      lead: colon('plain', 'lead'),
      trailing: colon('timed', 'trailing'),
    };
  });
}

test('unset, the lead, window and caption keep tabular figures', async ({ page }) => {
  await page.goto(fixtureRoute('grouped-list-figures'), { waitUntil: 'load' });
  expect(await colons(page, 'unset')).toEqual({
    window: 0.6,
    caption: 0.6,
    lead: 0.6,
    trailing: 0.6,
  });
});

test('set to proportional, the lead, window and caption draw a narrow colon', async ({ page }) => {
  await page.goto(fixtureRoute('grouped-list-figures'), { waitUntil: 'load' });
  expect(await colons(page, 'proportional')).toEqual({
    window: 0.25,
    caption: 0.25,
    lead: 0.25,
    trailing: 0.6,
  });
});
