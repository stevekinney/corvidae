/// <reference lib="dom" />
/**
 * Below 640px a flat Collapsible draws its focus ring a step outside the trigger, so the label has
 * room inside it. The trigger itself stays inside the Collapsible: it was padded in and pulled out
 * by negative margins, and so reached past every narrow column it sat in. The ring is drawn only
 * while focused and still reaches past the label.
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test } from '@playwright/test';

test('at 320px a flat trigger stays inside its Collapsible, and its focus ring reaches past the label', async ({
  page,
}) => {
  await resizeAndSettle(page, { width: 320, height: 900 });
  await page.goto(fixtureRoute('collapsible'), { waitUntil: 'load' });
  const trigger = page
    .getByTestId('collapsible-nested-flat')
    .getByRole('button', { name: 'Tracking events', exact: true });
  await trigger.scrollIntoViewIfNeeded();
  const atRest = await trigger.evaluate((button) => {
    const host = button.parentElement!.getBoundingClientRect();
    const box = button.getBoundingClientRect();
    return { left: box.left - host.left, right: host.right - box.right };
  });
  expect(atRest.left).toBeGreaterThanOrEqual(-0.5);
  expect(atRest.right).toBeGreaterThanOrEqual(-0.5);

  await page.keyboard.press('Tab');
  await trigger.focus();
  const focused = await trigger.evaluate((button) => {
    const ring = getComputedStyle(button, '::after');
    const label = button.querySelector('.cinder-collapsible__label') ?? button;
    const range = document.createRange();
    range.selectNodeContents(label);
    const words = range.getBoundingClientRect();
    const box = button.getBoundingClientRect();
    const ringLeft = box.left + Number.parseFloat(ring.left);
    return {
      matches: button.matches(':focus-visible'),
      drawn: ring.content !== 'none' && ring.boxShadow !== 'none',
      room: words.left - ringLeft,
    };
  });
  expect(focused.matches).toBe(true);
  expect(focused.drawn).toBe(true);
  expect(focused.room).toBeGreaterThanOrEqual(6);
});
