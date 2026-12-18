/// <reference lib="dom" />

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test, type Locator, type Page } from '@playwright/test';

// At 608c7bc0d6, the portal copies the 21px body line height and each row adds 12px padding.
const FINE_POINTER_ROW_HEIGHT = 33;
const fields = ['touch-plain', 'touch-mono', 'touch-picker'];

async function openList(page: Page, id: string): Promise<Locator> {
  await page.locator(`#${id}`).click();
  const listbox = page.locator(`#${id}-listbox`);
  await expect(listbox.getByRole('option')).toHaveCount(6);
  return listbox;
}

function usesMono(locator: Locator, pseudoElement?: string): Promise<boolean> {
  return locator.evaluate((element, pseudo) => {
    const probe = document.createElement('span');
    probe.style.fontFamily = 'var(--cinder-font-mono)';
    element.parentElement!.append(probe);
    const mono = getComputedStyle(probe).fontFamily;
    probe.remove();
    return getComputedStyle(element, pseudo).fontFamily === mono;
  }, pseudoElement);
}

async function expectPickerPlaceholderCentred(page: Page): Promise<void> {
  const trigger = page.locator('#touch-picker');
  const value = trigger.locator(':scope > [data-cinder-placeholder]');
  await expect(value).toHaveText('Choose an attribute');
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const offset = await value.evaluate((element) => {
    const chevron = element
      .closest('.cinder-combobox__control')
      ?.querySelector('.cinder-combobox__chevron');
    if (!chevron) throw new Error('Picker chevron is absent');
    const text = document.createRange();
    text.selectNodeContents(element);
    const labelBox = text.getBoundingClientRect();
    const iconBox = chevron.getBoundingClientRect();
    return Math.abs(labelBox.top + labelBox.height / 2 - (iconBox.top + iconBox.height / 2));
  });
  expect(offset).toBeLessThanOrEqual(1);
}

test.describe('Combobox rows under a fine pointer', () => {
  test.use({ viewport: { width: 1280, height: 900 }, hasTouch: false, isMobile: false });

  test('plain options keep their pinned height', async ({ page }) => {
    await page.goto(`${fixtureRoute('combobox')}&touchRows=1`);
    expect(await page.evaluate(() => matchMedia('(any-pointer: fine)').matches)).toBe(true);
    const listbox = await openList(page, 'touch-plain');
    const heights = await listbox
      .getByRole('option')
      .evaluateAll((options) => options.map((option) => option.getBoundingClientRect().height));
    for (const height of heights) {
      expect(Math.abs(height - FINE_POINTER_ROW_HEIGHT)).toBeLessThanOrEqual(1);
    }
  });

  test('monospace applies to labels, field values and placeholders', async ({ page }) => {
    const route = `${fixtureRoute('combobox')}&touchRows=1&description=1`;
    await page.goto(route);
    const plainInput = page.locator('#touch-plain');
    expect(await usesMono(plainInput)).toBe(false);
    expect(await usesMono(plainInput, '::placeholder')).toBe(false);
    const plainList = await openList(page, 'touch-plain');
    expect(await usesMono(plainList.locator('.cinder-combobox__option-label').first())).toBe(false);
    await plainInput.press('Escape');
    await expect(plainList).toBeHidden();

    const monoInput = page.locator('#touch-mono');
    expect(await usesMono(monoInput, '::placeholder')).toBe(true);
    const monoList = await openList(page, 'touch-mono');
    await monoInput.fill('WorkflowType');
    await expect(monoInput).toHaveValue('WorkflowType');
    await expect(monoList.getByRole('option')).toHaveCount(1);
    expect(await usesMono(monoInput)).toBe(true);
    expect(await usesMono(monoList.locator('.cinder-combobox__option-label'))).toBe(true);
    expect(await usesMono(monoList.locator('.cinder-combobox__option-description'))).toBe(false);
    await monoInput.press('Escape');
    await expect(monoList).toBeHidden();

    const triggerValue = page.locator('#touch-picker .cinder-combobox__trigger-value');
    await expect(triggerValue).toHaveAttribute('data-cinder-placeholder', '');
    await expectPickerPlaceholderCentred(page);
    expect(await usesMono(triggerValue)).toBe(true);
    const pickerList = await openList(page, 'touch-picker');
    await pickerList.getByRole('option', { name: 'WorkflowType' }).click();
    await expect(triggerValue).toHaveText('WorkflowType');
    await expect(triggerValue).not.toHaveAttribute('data-cinder-placeholder');
    expect(await usesMono(triggerValue)).toBe(true);
  });
});

for (const width of [320, 375]) {
  test.describe(`Combobox rows at ${width}px with touch`, () => {
    test.use({ viewport: { width, height: 844 }, hasTouch: true, isMobile: true });

    test('keeps the picker placeholder centred at the touch height', async ({ page }) => {
      await page.goto(`${fixtureRoute('combobox')}&touchRows=1`);
      await expectPickerPlaceholderCentred(page);
    });

    for (const id of fields) {
      test(`${id} has a usable touch list`, async ({ page }) => {
        await page.goto(`${fixtureRoute('combobox')}&touchRows=1`);
        expect(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(true);
        const listbox = await openList(page, id);
        const panel = page.locator(`#${id}-panel`);
        if (id === 'touch-picker') {
          // Only a picker docks to the bottom edge on a phone; a typed field keeps its list
          // anchored under the input at every width.
          await expect(panel).toHaveAttribute('data-cinder-sheet', 'docked');
          const { left, right } = await panel.evaluate((element) => {
            const { left, right } = element.getBoundingClientRect();
            return { left, right };
          });
          expect(Math.abs(left)).toBeLessThanOrEqual(0.5);
          // The docked sheet spans the viewport (COR-2922).
          expect(Math.abs(width - right)).toBeLessThanOrEqual(0.5);
        } else {
          await expect(panel).not.toHaveAttribute('data-cinder-sheet', /.*/u);
          const { left, right } = await panel.evaluate((element) => {
            const { left, right } = element.getBoundingClientRect();
            return { left, right };
          });
          expect(left).toBeGreaterThanOrEqual(-0.5);
          expect(right).toBeLessThanOrEqual(width + 0.5);
        }
        expect(await listbox.evaluate((list) => list.scrollWidth <= list.clientWidth)).toBe(true);

        for (const option of await listbox.getByRole('option').all()) {
          await option.scrollIntoViewIfNeeded();
          const row = await option.evaluate((element) => {
            const { x, width, top, bottom, height } = element.getBoundingClientRect();
            const centre = x + width / 2;
            return {
              height,
              hitsTop: element.contains(document.elementFromPoint(centre, top + 2)),
              hitsBottom: element.contains(document.elementFromPoint(centre, bottom - 2)),
            };
          });
          expect(row.height).toBeGreaterThanOrEqual(44);
          expect(row.hitsTop).toBe(true);
          expect(row.hitsBottom).toBe(true);
        }
      });
    }
  });
}
