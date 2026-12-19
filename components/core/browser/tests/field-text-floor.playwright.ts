/// <reference lib="dom" />
/**
 * A field you type or choose in shows 16px text or larger on a touch screen, because iOS zooms the
 * page when a field under 16px takes focus. With a fine pointer the fields keep their own size, so
 * desktop density is unchanged; a field already larger than 16px keeps its size on both.
 */

import { expect, test, type Page } from '@playwright/test';
import { fixtureEntry } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

// The element that holds the field's text: a native input, select or textarea, or the trigger
// button a listbox Select and a Combobox draw in their place.
const FIELDS = [
  '.cinder-input',
  '.cinder-select',
  '.cinder-textarea',
  '.cinder-combobox__input',
  '.cinder-date-picker__input',
  '.cinder-tag-input__input',
].join(', ');

const SLUGS = [
  'input',
  'search-field',
  'select',
  'textarea',
  'combobox',
  'date-picker',
  'tag-input',
];

type Measured = {
  field: string;
  size: number;
  own: number;
  height: number;
  ownHeight: number;
  select: boolean;
};

/** Each visible field's computed size and height, and both as its own rules give them with no floor. */
async function measure(page: Page, slug: string): Promise<Measured[]> {
  // The component's own page: every example it ships, every field size among them.
  await page.goto(fixtureEntry(slug).route, { waitUntil: 'load' });
  await page.locator(FIELDS).first().waitFor();
  return page.evaluate((selector) => {
    const fields = [...document.querySelectorAll<HTMLElement>(selector)].filter(
      (field) => field.getClientRects().length > 0,
    );
    return fields.map((field) => {
      const size = Number.parseFloat(getComputedStyle(field).fontSize);
      const height = field.getBoundingClientRect().height;
      field.style.setProperty('--_cinder-field-text-floor', '0px');
      const own = Number.parseFloat(getComputedStyle(field).fontSize);
      const ownHeight = field.getBoundingClientRect().height;
      field.style.removeProperty('--_cinder-field-text-floor');
      return {
        field: `${field.tagName.toLowerCase()}.${field.className.split(' ')[0]}`,
        size,
        own,
        height,
        ownHeight,
        select: field.classList.contains('cinder-select'),
      };
    });
  }, FIELDS);
}

for (const slug of SLUGS) {
  test.describe(`${slug} fields`, () => {
    test.describe('on a touch screen', () => {
      test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });

      test('read at 16px or larger, and a larger field keeps its size', async ({ page }) => {
        const fields = await measure(page, slug);
        expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
        expect(fields.length).toBeGreaterThan(0);
        for (const { field, size, own } of fields) {
          expect(size, field).toBe(Math.max(16, own));
        }
        // The floor is what raised them: some field asks for less than 16px on its own.
        expect(fields.some(({ own }) => own < 16)).toBe(true);
        // A Select is drawn at the height Buttons of its size share; the larger text fits in it.
        for (const { field, height, ownHeight, select } of fields) {
          if (select) expect(height, field).toBeCloseTo(ownHeight, 1);
        }
      });
    });

    test.describe('with a fine pointer', () => {
      test.use({ viewport: { width: 1280, height: 900 } });

      test('keep their own size', async ({ page }) => {
        const fields = await measure(page, slug);
        expect(await page.evaluate(() => matchMedia('(pointer: fine)').matches)).toBe(true);
        expect(fields.length).toBeGreaterThan(0);
        for (const { field, size, own } of fields) {
          expect(size, field).toBe(own);
        }
        expect(fields.some(({ size }) => size < 16)).toBe(true);
      });
    });
  });
}
