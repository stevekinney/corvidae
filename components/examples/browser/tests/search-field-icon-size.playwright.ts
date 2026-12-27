/// <reference lib="dom" />
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

const fields = ['search-small', 'search', 'search-large'];

async function open(page: Page, direction: 'ltr' | 'rtl', width: number) {
  await page.goto(`${fixtureRoute('drawer')}&small-fixes=1&dir=${direction}`);
  await resizeAndSettle(page, { width, height: 900 });
  await expect(page.getByTestId('search')).toBeVisible();
}

/** The icons, the clear button, the field, and how far the button's 44px target covers the text. */
const read = (page: Page, testId: string) =>
  page.getByTestId(testId).evaluate((host) => {
    const icons = [...host.querySelectorAll('.cinder-search-field__icon')].map((icon) => {
      const box = icon.getBoundingClientRect();
      return `${box.width}x${box.height}`;
    });
    const button = host.querySelector<HTMLElement>('.cinder-search-field__clear')!;
    const target = getComputedStyle(button, '::after');
    const box = button.getBoundingClientRect();
    const input = host.querySelector('input')!;
    const inputBox = input.getBoundingClientRect();
    const inputStyle = getComputedStyle(input);
    const group = host.querySelector('.cinder-input-group')!.getBoundingClientRect();
    const width = Number.parseFloat(target.width);
    // The target ends at the button's end edge and reaches back over the field.
    const hit =
      getComputedStyle(button).direction === 'rtl'
        ? { left: box.left, right: box.left + width }
        : { left: box.right - width, right: box.right };
    const text = {
      left: inputBox.left + Number.parseFloat(inputStyle.paddingLeft),
      right: inputBox.right - Number.parseFloat(inputStyle.paddingRight),
    };
    return {
      icons,
      button: `${box.width}x${box.height}`,
      fieldHeight: group.height,
      target: { width, height: Number.parseFloat(target.height) },
      insideField: hit.left >= group.left && hit.right <= group.right,
      textCovered: Math.max(0, Math.min(hit.right, text.right) - Math.max(hit.left, text.left)),
    };
  });

test('unset, both icons are 16px and the field is as it was at every size', async ({ page }) => {
  await open(page, 'ltr', 1280);
  const heights: number[] = [];
  for (const id of fields) {
    const field = await read(page, id);
    expect(field.icons, id).toEqual(['16x16', '16x16']);
    expect(field.button, id).toBe('24x24');
    expect(field.target, id).toEqual({ width: 48, height: 44 });
    heights.push(field.fieldHeight);
  }
  // The heights on main.
  expect(heights).toEqual([28, 32, 40]);
});

for (const direction of ['ltr', 'rtl'] as const) {
  for (const size of ['1.25rem', '1.5rem']) {
    test(`--cinder-search-field-icon-size ${size} sizes both icons (${direction})`, async ({
      page,
    }) => {
      await open(page, direction, 390);
      // Set on the field's ancestor for two, and on the field itself for the third.
      for (const id of fields) {
        await page.getByTestId(id).evaluate(
          (host, [value, onField]) => {
            const element = onField ? (host.firstElementChild as HTMLElement) : host;
            element.style.setProperty('--cinder-search-field-icon-size', value);
          },
          [size, id === 'search-large'] as const,
        );
      }
      const pixels = size === '1.25rem' ? 20 : 24;
      for (const id of fields) {
        const field = await read(page, id);
        expect(field.icons, id).toEqual([`${pixels}x${pixels}`, `${pixels}x${pixels}`]);
        expect(field.target.width, id).toBeGreaterThanOrEqual(44);
        expect(field.target.height, id).toBeGreaterThanOrEqual(44);
        expect(field.insideField, id).toBe(true);
        expect(field.textCovered, id).toBe(0);
      }
    });
  }
}
