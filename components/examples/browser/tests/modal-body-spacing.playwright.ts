/// <reference lib="dom" />
/**
 * Cinder's reset takes every margin off a paragraph, so the body of a Modal and of a Drawer has to
 * put the space back: a page that wrote a sentence and then a row of buttons got them touching.
 * Only a browser can measure it.
 */
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

async function show(page: Page, kind: string): Promise<Locator> {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(fixtureRoute('modal-body-spacing'), { waitUntil: 'load' });
  await page.getByRole('button', { name: `Open ${kind}`, exact: true }).click();
  const body = page.locator('.cinder-modal__body, .cinder-drawer__body');
  await expect(body).toBeVisible();
  return body;
}

/** The space from the bottom of one element to the top of another. */
function gap(body: Locator, above: string, below: string): Promise<number> {
  return body.evaluate(
    (element, selectors) =>
      element.querySelector(selectors.below)!.getBoundingClientRect().top -
      element.querySelector(selectors.above)!.getBoundingClientRect().bottom,
    { above, below },
  );
}

/** The space from the top of the body's padding box to its first visible child. */
function spaceAbove(body: Locator): Promise<number> {
  return body.evaluate(
    (element) =>
      element.querySelector('[data-first]')!.getBoundingClientRect().top -
      element.getBoundingClientRect().top -
      Number.parseFloat(getComputedStyle(element).paddingTop),
  );
}

for (const { name, viewport } of [
  { name: 'a centred Modal', viewport: { width: 1280, height: 900 } },
  { name: 'a docked Modal', viewport: { width: 390, height: 844 } },
]) {
  test(`${name} keeps a row of buttons 16px clear of the copy above it`, async ({ page }) => {
    await resizeAndSettle(page, viewport);
    const body = await show(page, 'copy');
    expect(await gap(body, '[data-first]', '[data-second]')).toBeCloseTo(16, 1);
  });
}

for (const { name, kind } of [
  { name: 'a side Drawer', kind: 'side' },
  { name: 'a bottom sheet', kind: 'sheet' },
  { name: 'a Drawer beside the page', kind: 'beside' },
]) {
  test(`${name} keeps a row of buttons 16px clear of the copy above it`, async ({ page }) => {
    const body = await show(page, kind);
    expect(await spaceAbove(body)).toBeCloseTo(0, 1);
    expect(await gap(body, '[data-first]', '[data-second]')).toBeCloseTo(16, 1);
  });
}

test('empty announcement regions and screen reader text add no space', async ({ page }) => {
  const body = await show(page, 'quiet');
  expect(await spaceAbove(body)).toBeCloseTo(0, 1);
  expect(await gap(body, '[data-first]', '[data-second]')).toBeCloseTo(16, 1);
});

test('loose text with inline elements stays one sentence', async ({ page }) => {
  await resizeAndSettle(page, { width: 1280, height: 900 });
  const body = await show(page, 'inline');
  const apart = await body.evaluate(
    (element) =>
      element.querySelector('[data-second]')!.getBoundingClientRect().top -
      element.querySelector('[data-first]')!.getBoundingClientRect().top,
  );
  expect(Math.abs(apart)).toBeLessThanOrEqual(1);
});

test('a scrolled body ends at its own padding, with no space left for the fade', async ({
  page,
}) => {
  const body = await show(page, 'long');
  const left = await body.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
    return (
      element.getBoundingClientRect().bottom -
      element.querySelector('p:last-of-type')!.getBoundingClientRect().bottom -
      Number.parseFloat(getComputedStyle(element).paddingBottom)
    );
  });
  expect(Math.abs(left)).toBeLessThanOrEqual(1);
});

for (const kind of ['actions', 'confirm', 'tools']) {
  test(`the last button is as far from the bottom edge as from the side (${kind})`, async ({
    page,
  }) => {
    await resizeAndSettle(page, { width: 1280, height: 900 });
    await show(page, kind);
    const inset = await page.locator('.cinder-modal__panel').evaluate((panel) => {
      const edge = panel.getBoundingClientRect();
      const button = [...panel.querySelectorAll('.cinder-modal__footer button')]
        .at(-1)!
        .getBoundingClientRect();
      return { below: edge.bottom - button.bottom, beside: edge.right - button.right };
    });
    expect(Math.abs(inset.below - inset.beside)).toBeLessThanOrEqual(1);
  });
}

test('a ConfirmDialog spaces its description and options once', async ({ page }) => {
  const body = await show(page, 'confirm');
  expect(
    await gap(body, '.cinder-confirm-dialog__description', '.cinder-confirm-dialog__options'),
  ).toBeCloseTo(16, 1);
});

test('a ToolPicker keeps its list against its search field', async ({ page }) => {
  const body = await show(page, 'tools');
  expect(await gap(body, '.cinder-tool-picker__search', '.cinder-tool-picker__list')).toBeCloseTo(
    0,
    1,
  );
});

test('a ToolPicker starts its title and its rows, and ends its search field, on the edges of its buttons', async ({
  page,
}) => {
  await resizeAndSettle(page, { width: 1280, height: 900 });
  await show(page, 'tools');
  const inset = await page.locator('.cinder-modal__panel').evaluate((panel) => {
    const edge = panel.getBoundingClientRect();
    const rectangle = (selector: string) => panel.querySelector(selector)!.getBoundingClientRect();
    const lastButton = [...panel.querySelectorAll('.cinder-modal__footer button')].at(-1)!;
    return {
      title: rectangle('.cinder-modal__title').left - edge.left,
      row: rectangle('.cinder-tool-picker__control input').left - edge.left,
      search: edge.right - rectangle('.cinder-tool-picker__search > *').right,
      button: edge.right - lastButton.getBoundingClientRect().right,
    };
  });
  for (const measured of [inset.title, inset.row, inset.search]) {
    expect(Math.abs(measured - inset.button)).toBeLessThanOrEqual(0.5);
  }
});
