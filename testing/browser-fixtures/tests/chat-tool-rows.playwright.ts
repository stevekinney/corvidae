/// <reference lib="dom" />
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test } from '@playwright/test';
import { fixtureRoute } from './layout-fixture.ts';

/**
 * COR-2978: in a restrained timeline a step's answer stands inline after the row's words and gives
 * way first, so it never squeezes them onto more lines, and the step's time stays beside the row's
 * text instead of at the far end of a wide column.
 */
for (const width of [390, 1280]) {
  test(`a step's words, answer and time stand together at ${width}px`, async ({
    page,
  }, testInfo) => {
    await resizeAndSettle(page, { width, height: 812 });
    await page.goto(fixtureRoute('chat-tool-rows'), { waitUntil: 'load' });
    const row = page.locator('.chat-tool-call-row').filter({ hasText: 'Lookup order' });
    await expect(row.locator('.chat-tool-call-duration')).toBeVisible();

    const read = await row.evaluate((element) => {
      const box = (selector: string) => element.querySelector(selector)!.getBoundingClientRect();
      const label = element.querySelector('.chat-tool-call-label')!;
      const lineHeight = Number.parseFloat(getComputedStyle(label).lineHeight);
      return {
        lineHeight,
        label: box('.chat-tool-call-label'),
        result: box('.chat-tool-call-result'),
        duration: box('.chat-tool-call-duration'),
      };
    });

    expect(read.label.height, 'the words keep one line').toBeLessThan(read.lineHeight * 1.5);
    expect(Math.abs(read.result.top - read.label.top), 'the answer shares it').toBeLessThanOrEqual(
      2,
    );
    expect(read.result.left - read.label.right, 'the answer follows').toBeLessThanOrEqual(12);
    expect(read.duration.left - read.result.right, 'the time follows').toBeLessThanOrEqual(12);

    await testInfo.attach(`chat-tool-rows-${width}`, {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
  });
}
