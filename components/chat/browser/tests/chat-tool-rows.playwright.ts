/// <reference lib="dom" />
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

/**
 * COR-2978: in a restrained timeline a step's answer stands inline after the row's words where it
 * can show a useful length there, and on its own line under them where it cannot. It never squeezes
 * the words onto more lines, and the step's time stays beside the row's text.
 */

/** The least room an answer is worth drawing in beside the words: 8rem. */
const USEFUL_ANSWER_WIDTH = 128;

async function openRows(page: Page, width: number): Promise<Locator> {
  await resizeAndSettle(page, { width, height: 812 });
  await page.goto(fixtureRoute('chat-tool-rows'), { waitUntil: 'load' });
  const row = page.locator('.chat-tool-call-row').filter({ hasText: 'Lookup order' });
  await expect(row.locator('.chat-tool-call-duration')).toBeVisible();
  return row;
}

function readRow(row: Locator) {
  return row.evaluate((element) => {
    const part = (selector: string) => element.querySelector(selector)!;
    const box = (selector: string) => part(selector).getBoundingClientRect();
    const label = part('.chat-tool-call-label');
    return {
      lineHeight: Number.parseFloat(getComputedStyle(label).lineHeight),
      label: box('.chat-tool-call-label'),
      result: box('.chat-tool-call-result'),
      duration: box('.chat-tool-call-duration'),
      rowGap: Number.parseFloat(getComputedStyle(element).columnGap),
      resultColor: getComputedStyle(part('.chat-tool-call-result')).color,
      durationColor: getComputedStyle(part('.chat-tool-call-duration')).color,
    };
  });
}

test("a step's words, answer and time stand together at 1280px", async ({ page }, testInfo) => {
  const read = await readRow(await openRows(page, 1280));

  expect(read.label.height, 'the words keep one line').toBeLessThan(read.lineHeight * 1.5);
  expect(Math.abs(read.result.top - read.label.top), 'the answer shares it').toBeLessThanOrEqual(2);
  expect(read.result.left - read.label.right, 'the answer follows').toBeLessThanOrEqual(12);
  // The time stays beside the answer, set clearly apart from it and in a quieter colour, so an
  // answer that ends in a number never reads as one run with the time.
  const timeGap = read.duration.left - read.result.right;
  expect(timeGap, 'the time is set apart').toBeGreaterThanOrEqual(read.rowGap * 2);
  expect(timeGap, 'the time follows').toBeLessThanOrEqual(24);
  expect(read.durationColor, 'the time is quieter than the answer').not.toBe(read.resultColor);

  await testInfo.attach('chat-tool-rows-1280', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
});

test('an answer with no room beside the words takes the line under them at 375px', async ({
  page,
}, testInfo) => {
  const read = await readRow(await openRows(page, 375));

  expect(read.label.height, 'the words keep one line').toBeLessThan(read.lineHeight * 1.5);
  expect(read.result.top, 'the answer is under the words').toBeGreaterThanOrEqual(
    read.label.bottom - 1,
  );
  expect(Math.abs(read.result.left - read.label.left), 'on their edge').toBeLessThanOrEqual(1);
  expect(read.result.width, 'long enough to say something').toBeGreaterThanOrEqual(
    USEFUL_ANSWER_WIDTH,
  );
  // The time stays on the words' line.
  expect(Math.abs(read.duration.top - read.label.top)).toBeLessThanOrEqual(2);

  await testInfo.attach('chat-tool-rows-375', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
});

for (const width of [375, 1280]) {
  test(`short tool words and their waiting badge stay together at ${width}px`, async ({ page }) => {
    await openRows(page, width);
    const note = page.locator('[data-cinder-tool-call-id="note"] .chat-tool-call-label');
    const title = await note.evaluate((label) => ({
      height: label.getBoundingClientRect().height,
      line: Number.parseFloat(getComputedStyle(label).lineHeight),
    }));
    expect(title.height).toBeLessThan(title.line * 1.5);

    const refund = page.locator('[data-cinder-tool-call-id="refund"] .chat-tool-call-row');
    const alignment = await refund.evaluate((row) => {
      const label = row.querySelector('.chat-tool-call-label')!.getBoundingClientRect();
      const badge = row.querySelector('.chat-tool-call-status')!.getBoundingClientRect();
      return { gap: badge.left - label.right, overlap: badge.top < label.bottom };
    });
    expect(alignment.gap).toBeGreaterThanOrEqual(0);
    expect(alignment.gap).toBeLessThanOrEqual(12);
    expect(alignment.overlap).toBe(true);
  });
}
