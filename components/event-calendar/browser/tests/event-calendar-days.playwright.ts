/// <reference lib="dom" />

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test } from '@playwright/test';

// The reader's browser is a day ahead of the calendar's own zone, Los Angeles.
test.use({ timezoneId: 'Pacific/Auckland', viewport: { width: 1280, height: 900 } });

for (const { width, columns, days } of [
  { width: 1100, columns: 7, days: 7 },
  { width: 700, columns: 7, days: 7 },
  { width: 390, columns: 1, days: 5 },
]) {
  test(`shows ${days} days in ${columns} columns at a container width of ${width}`, async ({
    page,
  }) => {
    await page.goto(fixtureRoute('event-calendar'), { waitUntil: 'load' });
    const container = page.getByTestId('calendar-container');
    await container.evaluate((element, size) => {
      element.style.inlineSize = `${size}px`;
    }, width);

    const regions = container.getByRole('region');
    await expect(regions).toHaveCount(days);
    const lefts = await regions.evaluateAll((elements) => [
      ...new Set(elements.map((element) => Math.round(element.getBoundingClientRect().left))),
    ]);
    expect(lefts).toHaveLength(columns);
    expect(await container.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    );

    const today = container.getByRole('region', { name: 'Mon, Nov 9, today' });
    await expect(today.getByRole('button', { name: /^Appointment 2:00.*Dentist/ })).toBeVisible();
  });
}

test('a heading that wraps moves the entries of every day down together', async ({ page }) => {
  await page.goto(fixtureRoute('event-calendar'), { waitUntil: 'load' });
  const container = page.getByTestId('calendar-container');
  await container.evaluate((element) => {
    element.style.inlineSize = '700px';
  });
  const tops = await container
    .locator('.cinder-event-calendar__entries')
    .evaluateAll((lists) => lists.map((list) => Math.round(list.getBoundingClientRect().top)));
  expect(tops.length).toBeGreaterThan(1);
  expect(new Set(tops).size).toBe(1);
  const height = (await container.locator('[data-day-date]').first().boundingBox())!.height;
  expect(height).toBeGreaterThanOrEqual(360);
});

test('the three looks are filled, inset and dashed', async ({ page }) => {
  await page.goto(fixtureRoute('event-calendar'), { waitUntil: 'load' });
  const colors = await page.getByTestId('calendar-container').evaluate((element) => {
    const read = (token: string) => {
      const probe = document.createElement('i');
      probe.style.backgroundColor = `var(${token})`;
      element.append(probe);
      const color = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return color;
    };
    return { accent: read('--cinder-accent-solid'), inset: read('--cinder-surface-inset') };
  });
  const entry = (look: string) => page.locator(`[data-look="${look}"]`).first();
  await expect(entry('timed')).toHaveCSS('background-color', colors.accent);
  await expect(entry('all-day')).toHaveCSS('background-color', colors.inset);
  await expect(entry('marked')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(entry('marked')).toHaveCSS('border-top-style', 'dashed');
});

test('every entry is reached by Tab', async ({ page }) => {
  await page.goto(fixtureRoute('event-calendar'), { waitUntil: 'load' });
  await page.getByRole('button', { name: 'Today' }).focus();
  for (const name of [/Recycling pickup/, /Dentist/, /Submit the application/]) {
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name })).toBeFocused();
  }
});
