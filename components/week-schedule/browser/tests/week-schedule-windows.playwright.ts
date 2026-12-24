import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

// COR-3558 AC1: a day's windows stack under one day label and one today fill, each with its own
// description beside or under its range.

for (const testId of ['narrow', 'wide'] as const) {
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
      if (testId === 'narrow') {
        expect(description.left).toBeCloseTo(range.left, 0);
        expect(description.top).toBeGreaterThanOrEqual(range.bottom - 1);
      } else {
        expect(description.left).toBeGreaterThanOrEqual(range.right);
        expect(Math.abs(description.top - range.top)).toBeLessThanOrEqual(4);
      }
    }
  });
}
