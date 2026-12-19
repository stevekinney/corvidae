/// <reference lib="dom" />
/**
 * COR-2759, owner 2026-12-14: content and whole-page EmptyStates both centre their message and
 * action group on the column, in wide and narrow columns.
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test } from '@playwright/test';

for (const { width, hasTouch } of [
  { width: 320, hasTouch: false },
  { width: 375, hasTouch: true },
  { width: 1280, hasTouch: false },
] as const) {
  test.describe(`at ${width}px${hasTouch ? ' with touch' : ''}`, () => {
    test.use({ hasTouch });

    test('content and page placements both centre on the column', async ({ page }) => {
      await resizeAndSettle(page, { width, height: 900 });
      await page.goto(fixtureRoute('empty-state', { fixtureName: 'row-action' }), {
        waitUntil: 'load',
      });
      for (const columnName of ['wide', 'narrow']) {
        for (const actionCount of ['one', 'two']) {
          const content = page.getByTestId(`column-content-${columnName}-${actionCount}`);
          const pagePlacement = page.getByTestId(`column-page-${columnName}-${actionCount}`);
          await expect(content.getByRole('link', { name: 'Open Health' })).toBeVisible();
          await expect(pagePlacement.getByRole('link', { name: 'Open Health' })).toBeVisible();

          const contentGeometry = await content.evaluate((element) => {
            const rect = (selector: string) =>
              element.querySelector(selector)!.getBoundingClientRect().toJSON() as DOMRect;
            return {
              column: element.getBoundingClientRect().toJSON() as DOMRect,
              icon: rect('.cinder-empty-state-icon'),
              title: rect('.cinder-empty-state-title'),
              description: rect('.cinder-empty-state-description'),
              firstAction: rect('.cinder-empty-state-action > *'),
            };
          });
          const centreOf = (box: DOMRect) => box.left + box.width / 2;
          for (const item of [
            contentGeometry.icon,
            contentGeometry.title,
            contentGeometry.description,
          ]) {
            expect(Math.abs(centreOf(item) - centreOf(contentGeometry.column))).toBeLessThanOrEqual(
              1,
            );
          }
          // One action sits on the centre line; a pair is centred as a group.
          if (actionCount === 'one') {
            expect(
              Math.abs(centreOf(contentGeometry.firstAction) - centreOf(contentGeometry.column)),
            ).toBeLessThanOrEqual(1);
          }

          const pageGeometry = await pagePlacement.evaluate((element) => {
            const buttons = [...element.querySelectorAll('.cinder-empty-state-action > *')];
            const first = buttons[0]!.getBoundingClientRect();
            const last = buttons.at(-1)!.getBoundingClientRect();
            const description = element
              .querySelector('.cinder-empty-state-description')!
              .getBoundingClientRect();
            return {
              actionCenter: (first.left + last.right) / 2,
              descriptionCenter: (description.left + description.right) / 2,
            };
          });
          expect(pageGeometry.actionCenter).toBeCloseTo(pageGeometry.descriptionCenter, 0);
        }
      }
    });
  });
}
