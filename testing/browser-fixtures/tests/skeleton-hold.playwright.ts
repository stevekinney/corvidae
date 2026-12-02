/// <reference lib="dom" />
import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test } from '@playwright/test';

for (const { width, lines } of [
  { width: 320, lines: 2 },
  { width: 1280, lines: 1 },
]) {
  test(`a Skeleton holds a ${lines}-line caption and a labelled status at ${width}px`, async ({
    page,
  }) => {
    await resizeAndSettle(page, { width, height: 760 });
    await page.goto(`${fixtureRoute('skeleton')}&hold`);
    const heldCaption = page.getByTestId('held-caption').locator('.cinder-skeleton');
    const visibleCaption = page.getByTestId('visible-caption').locator('.cinder-text');
    const heldStatus = page.getByTestId('held-status').locator('.cinder-skeleton');
    const visibleStatus = page.getByTestId('visible-status');
    await expect(visibleCaption).toBeVisible();
    await page.evaluate(() => document.fonts.ready.then(() => undefined));

    const caption = await visibleCaption.evaluate((element) => ({
      height: element.getBoundingClientRect().height,
      lineHeight: Number.parseFloat(getComputedStyle(element).lineHeight),
    }));
    expect(Math.abs(caption.height - lines * caption.lineHeight)).toBeLessThanOrEqual(1);
    expect(
      Math.abs((await heldCaption.boundingBox())!.height - caption.height),
    ).toBeLessThanOrEqual(1);

    const indicator = heldStatus.locator('.cinder-status-dot__indicator');
    await expect(indicator).toHaveCSS('visibility', 'hidden');
    const held = (await heldStatus.boundingBox())!;
    const visible = (await visibleStatus.boundingBox())!;
    const visibleDot = (await visibleStatus.locator('.cinder-status-dot').boundingBox())!;
    expect(held.height).toBeCloseTo(visible.height, 1);
    expect(held.width).toBeCloseTo(visibleDot.width, 1);
  });
}

test('held content is skipped by focus and assistive technology', async ({ page }) => {
  await page.goto(`${fixtureRoute('skeleton')}&hold`);
  const fixture = page.getByTestId('skeleton-hold');
  const action = page.getByTestId('held-action');
  await action.evaluate((button) => button.focus());
  await expect(action).not.toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.locator('[data-cinder-holds] :focus')).toHaveCount(0);

  const snapshot = await fixture.ariaSnapshot();
  expect(snapshot).not.toContain('Inspect the pending activity');
  expect(
    snapshot.match(/The activity is waiting for its next scheduled delivery attempt\./g),
  ).toHaveLength(1);
  expect(await fixture.getByTestId('held-status').ariaSnapshot()).not.toContain('Active');
  await expect(fixture.getByRole('img', { name: 'Active' })).toHaveCount(1);
});
