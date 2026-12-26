import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

// COR-3558 AC1: a day's windows stack under one day label and one today fill, each with its own
// description beside or under its range.

for (const testId of ['phone', 'narrow', 'wide'] as const) {
  test(`in the ${testId} schedule a day's windows share one label and one fill`, async ({
    page,
  }) => {
    await resizeAndSettle(page, { width: 900, height: 900 });
    await page.goto(fixtureRoute('week-schedule-windows'), { waitUntil: 'load' });
    const today = page.getByTestId(testId).locator('[data-today]');
    await expect(today).toHaveCount(1);
    await expect(page.getByTestId(testId).locator('[aria-current="date"]')).toHaveCount(1);
    const boxes = await today.evaluate((row) => {
      const all = (name: string) =>
        [...row.querySelectorAll(`.cinder-week-schedule__${name}`)].map((element) =>
          element.getBoundingClientRect(),
        );
      return {
        row: row.getBoundingClientRect(),
        day: all('day'),
        times: all('times'),
        description: all('description'),
        overflow: row.scrollWidth - row.clientWidth,
      };
    });
    const [first, second] = boxes.times;
    const [firstDescription, secondDescription] = boxes.description;
    expect(boxes.day).toHaveLength(1);
    expect(boxes.overflow).toBeLessThanOrEqual(0);
    expect(second!.left).toBeCloseTo(first!.left, 0);
    expect(second!.top).toBeGreaterThan(firstDescription!.bottom - 1);
    expect(secondDescription!.left).toBeCloseTo(firstDescription!.left, 0);
    for (const [range, description] of [
      [first!, firstDescription!],
      [second!, secondDescription!],
    ] as const) {
      if (testId !== 'wide') {
        expect(description.left).toBeCloseTo(range.left, 0);
        expect(description.top).toBeGreaterThanOrEqual(range.bottom - 1);
      } else {
        expect(description.left).toBeGreaterThanOrEqual(range.right);
        expect(Math.abs(description.top - range.top)).toBeLessThanOrEqual(4);
      }
    }
  });
}

test('in the wide schedule every day’s description starts at the same x', async ({ page }) => {
  await resizeAndSettle(page, { width: 900, height: 900 });
  await page.goto(fixtureRoute('week-schedule-windows'), { waitUntil: 'load' });
  const descriptions = page.getByTestId('wide').locator('.cinder-week-schedule__description');
  // `evaluateAll` does not wait, and the fixture mounts after window load.
  await descriptions.first().waitFor({ state: 'attached' });
  const lefts = await descriptions.evaluateAll((all) =>
    all.map((element) => element.getBoundingClientRect().left),
  );
  expect(lefts).toHaveLength(3);
  // The day's column still holds 56px inside the row's padding.
  const day = await page
    .getByTestId('wide')
    .locator('.cinder-week-schedule__day')
    .first()
    .boundingBox();
  expect(day!.width).toBeCloseTo(56, 0);
  for (const left of lefts) expect(left).toBeCloseTo(lefts[0]!, 0);
});

// COR-3623: each time keeps its own reading order in a right-to-left container.

/** How each time is drawn: its characters from left to right, and the box it takes. */
function drawn(page: Page, testId: string) {
  return page.getByTestId(testId).evaluate((host) =>
    [...host.querySelectorAll('time')].map((time) => {
      const text = [...time.childNodes].find((node) => node.textContent) as Text;
      const characters = Array.from({ length: text.length }, (_, index) => {
        const range = document.createRange();
        range.setStart(text, index);
        range.setEnd(text, index + 1);
        const box = range.getBoundingClientRect();
        return { character: text.data[index]!, x: box.x + box.width / 2 };
      });
      const box = time.getBoundingClientRect();
      return {
        order: characters
          .toSorted((a, b) => a.x - b.x)
          .map((entry) => entry.character)
          .join(''),
        left: box.left,
        right: box.right,
      };
    }),
  );
}

/** A right-to-left word as it is drawn, read from the left. */
const mirrored = (word: string) => Array.from(word).toReversed().join('');

for (const testId of ['scripts-dash', 'scripts-word'] as const) {
  test(`right to left, every time in ${testId} reads in its own order`, async ({ page }) => {
    await resizeAndSettle(page, { width: 900, height: 900 });
    await page.goto(fixtureRoute('week-schedule-windows'), { waitUntil: 'load' });
    const times = await drawn(page, testId);
    expect(times.map((time) => time.order)).toStrictEqual([
      // English: the digits, then "pm".
      '2:00 pm',
      '8:00 pm',
      // Hebrew and Arabic read from the right: the digits first, then the word to their left.
      `${mirrored('אחה״צ')} 2:00`,
      `${mirrored('בערב')} 8:00`,
      'م ٢:٠٠',
      'م ٨:٠٠',
      '14:00',
      '20:00',
      '10:00 pm',
      '1:00 am',
    ]);
    // The range follows the container: the start is on the right, where reading begins.
    for (let index = 0; index < times.length; index += 2) {
      expect(times[index]!.left).toBeGreaterThanOrEqual(times[index + 1]!.right);
    }
    // "next day" is read last, so it sits past the end, not between the two times.
    const nextDay = (await page
      .getByTestId(testId)
      .locator('.cinder-week-schedule__next-day')
      .boundingBox())!;
    expect(nextDay.x + nextDay.width).toBeLessThanOrEqual(times.at(-1)!.left + 0.5);
  });
}
