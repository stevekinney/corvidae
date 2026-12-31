/// <reference lib="dom" />
/**
 * COR-3692: `--cinder-form-field-label-font-weight` sets the weight of a MarkdownField's label and
 * of nothing a person writes in the field.
 */
import { expect, test } from '@lostgradient/testing/playwright/component-page-fixture';
import { fixtureEntry } from '@lostgradient/testing/playwright/editor-fixture';
import type { Page } from '@playwright/test';

const entry = fixtureEntry('markdown-field');

/** Size, weight and color of the first label, and the weight of a heading written in a field. */
const read = (page: Page) =>
  page.evaluate(() => {
    const label = document.querySelector('.cinder-markdown-field-label')!;
    const style = getComputedStyle(label);
    const written = document.querySelector('.markdown-editor h2')!;
    return {
      label: `${style.fontSize} | ${style.fontWeight} | ${style.color} | h ${label.getBoundingClientRect().height}`,
      written: getComputedStyle(written).fontWeight,
    };
  });

test('the label takes the set weight, and keeps its own when unset', async ({ componentPage }) => {
  const page = await componentPage.open({
    entry,
    theme: 'light',
    viewport: { name: 'desktop', width: 1280, height: 900 },
    fixtureName: 'assertion',
  });
  await expect(page.locator('.markdown-editor-wrapper[data-ready="true"]')).toHaveCount(9);

  const unset = await read(page);
  expect(unset).toEqual({
    label: '12px | 500 | oklch(0.17 0.018 245) | h 15.59375',
    written: '600',
  });

  await page.evaluate(() =>
    document.documentElement.style.setProperty('--cinder-form-field-label-font-weight', '800'),
  );
  const set = await read(page);
  expect(set.label).toBe(unset.label.replace(' | 500 | ', ' | 800 | '));
  expect(set.written).toBe('600');
});
