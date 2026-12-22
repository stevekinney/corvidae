/// <reference lib="dom" />
/**
 * A Button label too long for its room wraps between its words and the button grows taller, so
 * every word stays inside the button at 200% text; a label that fits keeps one line and the
 * button its usual height.
 */

import { expect, test } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

test('a long label wraps inside its button at 200% text and a short one keeps its height', async ({
  page,
}) => {
  await page.goto(fixtureRoute('button'), { waitUntil: 'load' });
  const measured = await page.evaluate(() => {
    const make = (words: string) => {
      const room = document.createElement('div');
      room.style.inlineSize = '200px';
      const button = document.createElement('button');
      button.className = 'cinder-button button-variant-secondary button-size-small';
      const label = document.createElement('span');
      label.className = 'cinder-button__label';
      label.textContent = words;
      button.append(label);
      room.append(button);
      document.body.append(room);
      return button;
    };
    const short = make('Save');
    const restingHeight = short.getBoundingClientRect().height;
    const long = make('Create a palette from this color');
    document.documentElement.style.fontSize = '200%';
    const box = long.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(long);
    const words = range.getBoundingClientRect();
    const shortAtLargeText = short.getBoundingClientRect().height;
    document.documentElement.style.fontSize = '';
    return {
      restingHeight,
      shortHeight: short.getBoundingClientRect().height,
      shortAtLargeText,
      overflow: long.scrollWidth - long.clientWidth,
      outside: Math.max(
        box.left - words.left,
        words.right - box.right,
        box.top - words.top,
        words.bottom - box.bottom,
      ),
    };
  });
  // Every word is inside the button: nothing runs past an edge or hides behind an ellipsis.
  expect(measured.overflow).toBeLessThanOrEqual(1);
  expect(measured.outside).toBeLessThanOrEqual(1);
  // A label that fits keeps one line, so the button keeps its height.
  expect(measured.shortHeight).toBeCloseTo(measured.restingHeight, 0);
  expect(measured.shortAtLargeText).toBeGreaterThanOrEqual(measured.restingHeight);
});

test('a compact action keeps its label on one line beside flexible content', async ({ page }) => {
  await page.goto(fixtureRoute('button'));
  const dimensions = await page.evaluate(() => {
    const row = document.createElement('div');
    row.style.cssText = 'display: flex; inline-size: 18rem; gap: 8px';
    const field = document.createElement('input');
    field.style.minInlineSize = '0';
    const button = document.createElement('button');
    button.className = 'cinder-button button-variant-secondary button-size-small';
    const label = document.createElement('span');
    label.className = 'cinder-button__label';
    label.textContent = 'Search components';
    button.append(label);
    row.append(field, button);
    document.body.append(row);
    const words = document.createRange();
    words.selectNodeContents(label);
    return { lines: words.getClientRects().length, overflow: row.scrollWidth - row.clientWidth };
  });
  expect(dimensions).toEqual({ lines: 1, overflow: 0 });
});
