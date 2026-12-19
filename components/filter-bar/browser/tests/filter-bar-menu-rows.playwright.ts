import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test } from '@playwright/test';
import {
  fixtureRoute,
  setFixtureWidth,
} from '../../../../testing/testing/src/playwright/layout-fixture.ts';

const route = () => `${fixtureRoute('filter-bar')}&menuRows=1`;
const menuSelector = '.cinder-filter-bar__menu';
const sectionSelector = '.cinder-filter-bar__menu-section';
const narrowName = 'Narrow menu rows';
const leadingOrder = [
  'Workflow ID',
  'Status',
  'Updated',
  'Region',
  'Missed runs',
  'Type',
  'Search',
];
const removeNames = [
  'Remove filter: Status: Failed',
  'Remove filter: Region: West',
  'Remove filter: Workflow ID: daily-report',
  'Remove filter: Updated: Last 24 hours',
] as const;

test.describe('FilterBar menu rows on a phone', () => {
  test.use({ hasTouch: true, isMobile: true });

  test('removes a facet in one tap and leaves focus in the filter controls', async ({ page }) => {
    await resizeAndSettle(page, { width: 375, height: 812 });
    await page.goto(route());
    const bar = page.getByRole('search', { name: narrowName });
    await bar.getByRole('button', { name: 'Filter, 5 applied' }).click();
    const menu = page.locator(menuSelector);
    await expect(menu).toBeVisible();
    for (const name of removeNames) {
      const remove = menu.getByRole('button', { name, exact: true });
      await expect(remove).toBeVisible();
      await expect
        .poll(() =>
          remove.evaluate((button) => {
            const { x, y, width, height } = button.getBoundingClientRect();
            return [-20, 20].every(
              (offset) =>
                document.elementFromPoint(x + width / 2, y + height / 2 + offset) === button,
            );
          }),
        )
        .toBe(true);
    }

    const status = menu
      .locator(sectionSelector)
      .filter({ has: page.getByRole('button', { name: /^Status/ }) });
    await expect(status.getByRole('button', { name: 'Status Failed' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    await status.getByRole('button', { name: removeNames[0] }).tap();
    await expect(status.getByRole('button', { name: /Remove filter/ })).toHaveCount(0);
    // A cleared facet's row reads "Any" (COR-2023).
    await expect(menu.getByRole('button', { name: 'Status Any', exact: true })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    await expect(menu.getByRole('button', { name: 'Status Failed' })).toHaveCount(0);
    const focused = page.locator(':focus');
    await expect(focused).toHaveCount(1);
    expect(
      await focused.evaluate(
        (element, label) =>
          element.closest('.cinder-filter-bar__menu') !== null ||
          element.closest('[role="search"]')?.getAttribute('aria-label') === label,
        narrowName,
      ),
    ).toBe(true);
  });

  test('every remove button fits within the menu at 320px', async ({ page }) => {
    await resizeAndSettle(page, { width: 320, height: 640 });
    await page.goto(route());
    await page
      .getByRole('search', { name: narrowName })
      .getByRole('button', { name: 'Filter, 5 applied' })
      .click();
    const menu = page.locator(menuSelector);
    await expect(menu).toBeVisible();
    await expect(menu.getByRole('button', { name: /^Remove filter:/ })).toHaveCount(
      removeNames.length,
    );
    await expect
      .poll(() =>
        menu.evaluate((element) => {
          const rect = element.getBoundingClientRect();
          const removes = [...element.querySelectorAll('.cinder-filter-bar__chip-remove')];
          const fits =
            element.scrollWidth <= element.clientWidth &&
            document.documentElement.scrollWidth <= document.documentElement.clientWidth &&
            removes.every((button) => {
              const target = button.getBoundingClientRect();
              return (
                target.left >= rect.left &&
                target.right <= rect.right &&
                target.top >= rect.top &&
                target.bottom <= rect.bottom
              );
            });
          if (fits) return 'fits';
          return JSON.stringify({
            menu: [rect.left, rect.right, rect.top, rect.bottom],
            menuScroll: [element.scrollWidth, element.clientWidth],
            page: [document.documentElement.scrollWidth, document.documentElement.clientWidth],
            // Hiding each element in turn names the ones whose box (pseudo-elements and transforms
            // included) is what makes the page wider than the viewport.
            culprits: [...document.querySelectorAll('body *')]
              .filter((candidate) => {
                const target = candidate as HTMLElement;
                const before = target.style.display;
                target.style.display = 'none';
                const narrower =
                  document.documentElement.scrollWidth <= document.documentElement.clientWidth;
                target.style.display = before;
                return narrower;
              })
              // The innermost ones: an ancestor of a culprit is only on the way to it.
              .filter((candidate, _index, all) =>
                all.every((other) => other === candidate || !candidate.contains(other)),
              )
              .slice(0, 6)
              .map((candidate) => {
                const before = getComputedStyle(candidate, '::before');
                const after = getComputedStyle(candidate, '::after');
                return `${candidate.tagName.toLowerCase()}.${String(candidate.getAttribute('class')).slice(0, 60)} ${JSON.stringify(candidate.getBoundingClientRect())} before ${before.content} ${before.position} ${before.left} ${before.width} ${before.transform} after ${after.content} ${after.position} ${after.left} ${after.width} ${after.transform}`;
              }),
            scrollers: [...document.querySelectorAll('body, body *')]
              .filter((candidate) => candidate.scrollWidth > candidate.clientWidth + 0.5)
              .slice(0, 6)
              .map(
                (candidate) =>
                  `${candidate.tagName.toLowerCase()}.${String(candidate.getAttribute('class')).slice(0, 50)} ${candidate.scrollWidth}/${candidate.clientWidth}`,
              ),
            removes: removes.map((button) => {
              const target = button.getBoundingClientRect();
              return [target.left, target.right, target.top, target.bottom];
            }),
          });
        }),
      )
      .toBe('fits');
  });
});

test('a toggle folded into the medium menu applies in one click', async ({ page }) => {
  await resizeAndSettle(page, { width: 768, height: 900 });
  await page.goto(route());
  const bar = page.getByRole('search', { name: 'Medium menu rows' });
  await expect(bar).toHaveAttribute('data-cinder-layout', 'medium');
  await bar.getByRole('button', { name: 'Filter', exact: true }).click();
  const menu = page.locator(menuSelector);
  const toggle = menu.getByRole('checkbox', { name: 'Missed runs' });
  const row = menu
    .locator(sectionSelector)
    .filter({ has: page.getByRole('checkbox', { name: 'Missed runs' }) });
  await expect(toggle).not.toBeChecked();
  await expect(
    row.locator('[aria-expanded], [aria-controls], .cinder-filter-bar__chip-remove'),
  ).toHaveCount(0);
  await toggle.click();
  await expect(bar.getByRole('status')).toContainText('Missed runs: On');
});

test('clearing a retained toggle leaves one control after the medium column widens', async ({
  page,
}) => {
  await resizeAndSettle(page, { width: 1000, height: 900 });
  await page.goto(route());
  const column = page.locator('.filter-bar-menu-rows-column');
  const bar = column.getByRole('search', { name: 'Medium menu rows' });
  const filter = bar.getByRole('button', { name: 'Filter', exact: true });
  const chip = bar.getByRole('button', { name: 'Missed runs', exact: true });
  const toggle = page.locator(menuSelector).getByRole('checkbox', { name: 'Missed runs' });
  await expect(bar).toHaveAttribute('data-cinder-layout', 'medium');
  await expect(bar).toHaveAttribute('data-cinder-folded', '1');
  await filter.click();
  await expect(toggle).not.toBeChecked();
  await expect(chip).toHaveCount(0);

  // Give the applied chip room in the same update as the click so the bar stays in medium.
  await toggle.evaluate((checkbox) => {
    const wrapper = document.querySelector<HTMLElement>('.filter-bar-menu-rows-column');
    if (wrapper === null) throw new Error('Expected the medium fixture column');
    checkbox.addEventListener('change', () => (wrapper.style.inlineSize = '850px'), {
      once: true,
    });
  });
  await toggle.click();
  await expect(chip).toHaveAttribute('aria-pressed', 'true');
  await expect(bar).not.toHaveAttribute('data-cinder-folded');
  await expect(toggle).toBeChecked();

  await setFixtureWidth(column, '100%');
  await expect(bar).toHaveAttribute('data-cinder-layout', 'medium');
  await toggle.click();
  await expect(bar.getByRole('status')).not.toContainText('Missed runs: On');
  await expect(bar).toHaveAttribute('data-cinder-layout', 'medium');
  await expect(bar).not.toHaveAttribute('data-cinder-folded');
  await expect(chip).toHaveAttribute('aria-pressed', 'false');
  await expect(toggle).toHaveCount(0);

  await setFixtureWidth(column, '600px');
  await expect(filter).toHaveAttribute('aria-expanded', 'false');
  await filter.click();
  await expect(toggle).not.toBeChecked();
  await expect(chip).toHaveCount(0);
});

test('the narrow menu follows applied order only when requested', async ({ page }) => {
  await resizeAndSettle(page, { width: 1280, height: 900 });
  const orders = [
    { query: '', expected: leadingOrder },
    {
      query: '&menuRowsDefaultOrder=1',
      expected: ['Status', 'Type', 'Region', 'Missed runs', 'Workflow ID', 'Updated', 'Search'],
    },
  ];
  for (const { query, expected } of orders) {
    await page.goto(`${route()}${query}`);
    await page
      .getByRole('search', { name: narrowName })
      .getByRole('button', { name: 'Filter, 5 applied' })
      .click();
    const rows = page.locator(menuSelector).locator(sectionSelector);
    await expect(rows).toHaveCount(expected.length);
    const names = rows.locator('.cinder-filter-bar__menu-label, .cinder-form-field__label');
    await expect(names).toHaveText(expected);
    await expect(rows.filter({ hasText: 'Workflow ID' })).toHaveCount(1);
    await expect(rows.filter({ hasText: 'Updated' })).toHaveCount(1);

    // efa40afc17 uses the 2rem medium control height at the fixture's default density (32px).
    const pinnedAppliedRowHeight = 32;
    const status = rows.getByRole('button', { name: 'Status Failed', exact: true });
    const heading = status.locator('..');
    const height = await heading.evaluate((element) => element.getBoundingClientRect().height);
    expect(Math.abs(height - pinnedAppliedRowHeight)).toBeLessThanOrEqual(0.5);
  }
});
