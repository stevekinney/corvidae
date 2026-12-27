/// <reference lib="dom" />
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

// An anchored panel's width depends on where it is put and its position on its width, so a panel
// placed by a width it will not have is painted in one place and then another.

/** Frames painted with the popover visible that are enough to call it settled. */
const FRAMES = 20;

type Box = [x: number, y: number, width: number, height: number];

/** Records the popover's box after every frame that painted it. */
const record = (page: Page) =>
  page.evaluate(() => {
    const painted: Box[] = [];
    Object.assign(window, { painted });
    const sample = new MessageChannel();
    const onSample = () => {
      const popover = document.querySelector<HTMLElement>('.cinder-popover');
      if (popover && getComputedStyle(popover).visibility === 'visible') {
        const box = popover.getBoundingClientRect();
        painted.push([
          Math.round(box.x),
          Math.round(box.y),
          Math.round(box.width),
          Math.round(box.height),
        ]);
      }
      requestAnimationFrame(tick);
    };
    sample.port1.addEventListener('message', onSample);
    sample.port1.start();
    // A task posted from a frame's callback runs after that frame is painted.
    const tick = () => sample.port2.postMessage(null);
    requestAnimationFrame(tick);
  });

for (const align of ['center', 'end'] as const) {
  for (const placement of ['bottom', 'top'] as const) {
    test(`a popover ${placement} of a ${align} trigger in a Modal is painted only where it settles`, async ({
      page,
    }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await resizeAndSettle(page, { width: 1280, height: 720 });
      await page.goto(fixtureRoute('popover-in-modal'), { waitUntil: 'load' });
      await page.getByRole('button', { name: `Open ${align} ${placement}`, exact: true }).click();
      const trigger = page.getByRole('button', { name: 'Show hours', exact: true });
      await expect(trigger).toBeVisible();
      await record(page);
      await trigger.click();
      await page.waitForFunction(
        (frames) => (window as unknown as { painted: Box[] }).painted.length >= frames,
        FRAMES,
      );
      const painted = await page.evaluate(() => (window as unknown as { painted: Box[] }).painted);
      const distinct = [...new Set(painted.map((box) => box.join(' ')))];
      expect(distinct, 'every painted box, in order').toEqual([painted.at(-1)!.join(' ')]);
    });
  }
}
