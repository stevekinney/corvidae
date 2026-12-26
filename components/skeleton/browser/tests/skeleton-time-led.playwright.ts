import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Locator } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

// COR-3558 AC3: a time-led placeholder's bars stand where the loaded row's text stands.

type Part = 'window' | 'name' | 'trailing' | 'subtitle';
type Row = { height: number } & Record<Part, { left: number; right: number }>;

/** Where a row's parts start and end, from the row's own corner. */
async function measure(rows: Locator, parts: Record<Part, string>): Promise<Row[]> {
  // `evaluateAll` does not wait, and the fixture mounts after window load.
  await rows.first().waitFor({ state: 'attached' });
  return rows.evaluateAll((elements, selectors: Record<string, string>) => {
    return elements.map((row) => {
      const origin = row.getBoundingClientRect();
      const boxes = Object.fromEntries(
        Object.entries(selectors).map(([name, selector]) => {
          const element = row.querySelector(selector);
          if (element === null) throw new Error(`The row drew no ${name}`);
          const box = element.getBoundingClientRect();
          return [name, { left: box.left - origin.left, right: box.right - origin.left }];
        }),
      );
      return { height: origin.height, ...boxes } as Row;
    });
  }, parts);
}

for (const host_ of ['width-350', 'width-720', 'undivided-350', 'open-358'] as const) {
  test(`in ${host_} the placeholder lines up with the loaded row`, async ({ page }) => {
    await resizeAndSettle(page, { width: 900, height: 900 });
    await page.goto(fixtureRoute('skeleton-time-led'), { waitUntil: 'load' });
    const host = page.getByTestId(host_);
    const placeholder = await measure(
      host.getByTestId('placeholder').locator('.cinder-grouped-list-item'),
      {
        window: '.cinder-skeleton-window-bar',
        name: '.cinder-skeleton-title-bar',
        trailing: '.cinder-skeleton-trailing-bar',
        subtitle: '.cinder-skeleton-meta-bar',
      },
    );
    const loaded = await measure(host.getByTestId('loaded').locator('.cinder-grouped-list-item'), {
      window: '.cinder-grouped-list-item__lead-window',
      name: '.cinder-grouped-list-item__title',
      trailing: '.cinder-grouped-list-item__trailing',
      subtitle: '.cinder-grouped-list-item__subtitle',
    });
    expect(placeholder).toHaveLength(2);
    for (const [index, row] of placeholder.entries()) {
      const real = loaded[index]!;
      expect(row.name.left).toBeCloseTo(real.name.left, 0);
      expect(row.subtitle.left).toBeCloseTo(real.subtitle.left, 0);
      expect(row.window.right).toBeCloseTo(real.window.right, 0);
      expect(row.trailing.right).toBeCloseTo(real.trailing.right, 0);
      expect(Math.abs(row.height - real.height)).toBeLessThanOrEqual(1);
    }
  });
}

// COR-3637: a placeholder with `leading` draws the slot, so its bars start where the text does.
for (const kind of ['icon', 'media'] as const) {
  for (const layout of ['fixed-350', 'fixed-720', 'widest-300', 'widest-720', 'untimed']) {
    test(`with a leading ${kind}, ${layout} bars start where the loaded text does`, async ({
      page,
    }) => {
      await resizeAndSettle(page, { width: 900, height: 900 });
      await page.goto(fixtureRoute('skeleton-time-led'), { waitUntil: 'load' });
      const host = page.getByTestId(`${kind}-${layout}`);
      const starts = (rows: Locator, name: string, subtitle: string) =>
        rows.evaluateAll(
          (elements, selectors) =>
            elements.map((row) => {
              const from = row.getBoundingClientRect().left;
              const left = (selector: string) =>
                row.querySelector(selector)!.getBoundingClientRect().left - from;
              const line = row.querySelector(selectors.name)!.getBoundingClientRect();
              return {
                nameMiddle: line.top + line.height / 2 - row.getBoundingClientRect().top,
                name: left(selectors.name),
                subtitle: left(selectors.subtitle),
                height: row.getBoundingClientRect().height,
              };
            }),
          { name, subtitle },
        );
      const placeholder = await starts(
        host
          .getByTestId('placeholder')
          .locator('.cinder-grouped-list-item, .cinder-skeleton-grouped-row'),
        '.cinder-skeleton-title-bar',
        '.cinder-skeleton-meta-bar',
      );
      const loaded = await starts(
        host.getByTestId('loaded').locator('.cinder-grouped-list-item'),
        '.cinder-grouped-list-item__title',
        '.cinder-grouped-list-item__subtitle',
      );
      expect(placeholder).toHaveLength(2);
      for (const [index, row] of placeholder.entries()) {
        const real = loaded[index]!;
        expect(Math.abs(row.name - real.name), 'name').toBeLessThanOrEqual(1);
        expect(Math.abs(row.subtitle - real.subtitle), 'subtitle').toBeLessThanOrEqual(1);
        expect(Math.abs(row.height - real.height), 'row height').toBeLessThanOrEqual(1);
        expect(Math.abs(row.nameMiddle - real.nameMiddle), 'name’s line').toBeLessThanOrEqual(1);
      }
    });
  }
}

// COR-3595: with no chevron column, the bar and the value both stop 16px short of the edge.
test('a placeholder for rows that open nowhere ends 16px from the group’s edge', async ({
  page,
}) => {
  await resizeAndSettle(page, { width: 900, height: 900 });
  await page.goto(fixtureRoute('skeleton-time-led'), { waitUntil: 'load' });
  const insets = await page.getByTestId('open-358').evaluate((host) =>
    ['.cinder-skeleton-trailing-bar', '.cinder-grouped-list-item__trailing:not(:has(*))'].map(
      (selector) => {
        const part = host.querySelector(selector);
        const group = part?.closest('.cinder-skeleton-grouped, .cinder-grouped-list__group');
        if (!part || !group) throw new Error(`Nothing to measure at ${selector}`);
        return Math.round(group.getBoundingClientRect().right - part.getBoundingClientRect().right);
      },
    ),
  );
  expect(insets).toEqual([16, 16]);
});

test('the still-loading line replaces the first time-led row’s bars', async ({ page }) => {
  await page.goto(fixtureRoute('skeleton-time-led'), { waitUntil: 'load' });
  const host = page.getByTestId('still-loading');
  await expect(host.getByText('Still loading places.')).toBeVisible();
  const rows = host.locator('.cinder-grouped-list-item');
  for (const bar of await rows.first().locator('.cinder-skeleton').all()) {
    await expect(bar).toBeHidden();
  }
  await expect(rows.nth(1).locator('.cinder-skeleton-title-bar')).toBeVisible();
});
