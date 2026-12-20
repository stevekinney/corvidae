import { expect, test } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';
const SORTABLE_ROUTE = fixtureRoute('sortable-list');
test.describe('SortableList resting layout', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(SORTABLE_ROUTE, { waitUntil: 'load' });
  });
  test('keeps each item label and trailing drag handle in one centered row', async ({ page }) => {
    const row = page.locator('[data-sortable-row]').filter({ hasText: 'Write release notes' });
    const label = row.getByText('Write release notes', { exact: true });
    const handle = row.getByRole('button', { name: 'Reorder Write release notes' });
    const [labelBox, handleBox] = await Promise.all([label.boundingBox(), handle.boundingBox()]);
    expect(labelBox).not.toBeNull();
    expect(handleBox).not.toBeNull();
    expect(
      Math.abs(labelBox!.y + labelBox!.height / 2 - (handleBox!.y + handleBox!.height / 2)),
    ).toBeLessThanOrEqual(0.5);
    expect(handleBox!.x).toBeGreaterThanOrEqual(labelBox!.x + labelBox!.width);
  });
  test('does not override Kanban card alignment through the shared sortable item', async ({
    page,
  }) => {
    const card = page.locator('.cinder-kanban-board__card').first();
    await expect(card).toHaveCSS('align-items', 'start');
    await expect(card.locator('.cinder-sortable-list__item-content')).toHaveCount(0);
  });
});

const taskLabels = ['Write release notes', 'Review pull requests', 'Update dependencies'];

for (const direction of ['down', 'up'] as const) {
  test(`pointer drag crosses two neighbors ${direction} after keyed reorders`, async ({ page }) => {
    await page.goto(SORTABLE_ROUTE, { waitUntil: 'load' });
    const rows = page.locator('[data-cinder-sortable-list] > [data-sortable-row]');
    const source = direction === 'down' ? 0 : 2;
    const target = direction === 'down' ? 2 : 0;
    const handle = rows.nth(source).getByRole('button');
    const start = await handle.boundingBox();
    const destination = await rows.nth(target).boundingBox();
    expect(start).not.toBeNull();
    expect(destination).not.toBeNull();
    const x = start!.x + start!.width / 2;
    const y = destination!.y + destination!.height / 2 + (direction === 'down' ? 4 : -4);
    await page.mouse.move(x, start!.y + start!.height / 2);
    await page.mouse.down();
    await page.mouse.move(x, y, { steps: 12 });
    const expected =
      direction === 'down'
        ? [taskLabels[1]!, taskLabels[2]!, taskLabels[0]!]
        : [taskLabels[2]!, taskLabels[0]!, taskLabels[1]!];
    await expect(rows).toHaveText(expected);
    await expect(page.locator('[data-cinder-drag-preview]')).toHaveCount(1);
    await page.mouse.up();
    await expect(rows).toHaveText(expected);
    await expect(page.locator('[data-cinder-drag-preview]')).toHaveCount(0);
    // A subsequent cancelled drag must return to the committed order.
    await rows.nth(0).getByRole('button').press('Space');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Escape');
    await expect(rows).toHaveText(expected);
  });
}

test('pointer sessions ignore unrelated pointers and cancel without committing', async ({
  page,
}) => {
  await page.goto(SORTABLE_ROUTE, { waitUntil: 'load' });
  const rows = page.locator('[data-cinder-sortable-list] > [data-sortable-row]');
  // Lifting hides the original handle behind the inert preview until drop.
  const handle = rows.first().getByRole('button', { includeHidden: true });
  const start = await handle.boundingBox();
  const destination = await rows.last().boundingBox();
  expect(start).not.toBeNull();
  expect(destination).not.toBeNull();
  const x = start!.x + start!.width / 2;
  await page.mouse.move(x, start!.y + start!.height / 2);
  await page.mouse.down();
  for (const type of ['pointermove', 'pointerup', 'pointercancel']) {
    await handle.dispatchEvent(type, {
      pointerId: 999,
      pointerType: 'touch',
      clientX: x,
      clientY: destination!.y + destination!.height,
      bubbles: true,
    });
  }
  await expect(handle).toHaveAttribute('aria-pressed', 'true');
  await expect(rows).toHaveText(taskLabels);
  await page.mouse.move(x, destination!.y + destination!.height / 2 + 4, { steps: 12 });
  await expect(rows).toHaveText([taskLabels[1]!, taskLabels[2]!, taskLabels[0]!]);
  await page.evaluate(() => {
    window.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1, bubbles: true }));
  });
  await page.mouse.up();
  await expect(rows).toHaveText(taskLabels);
  await expect(page.locator('[data-cinder-drag-preview]')).toHaveCount(0);
});
