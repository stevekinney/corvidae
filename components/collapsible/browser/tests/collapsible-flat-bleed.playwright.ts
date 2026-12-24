/// <reference lib="dom" />
/**
 * Below 640px a flat Collapsible draws its focus ring a step outside the trigger, so the label has
 * room inside it. The trigger itself stays inside the Collapsible: it was padded in and pulled out
 * by negative margins, and so reached past every narrow column it sat in. The ring is an outline
 * drawn only while focused: it still reaches past the label, and focused or not, nothing around
 * the trigger reads as wider than its box.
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
    .locator('summary')
    .filter({ hasText: /^\s*Tracking events\s*$/ });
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
    const reach = Number.parseFloat(ring.outlineOffset) + Number.parseFloat(ring.outlineWidth);
    const ringLeft = box.left + Number.parseFloat(ring.left) - reach;
    const host = button.parentElement!;
    return {
      matches: button.matches(':focus-visible'),
      drawn: ring.content !== 'none' && ring.outlineStyle !== 'none',
      room: words.left - ringLeft,
      // While focused, nothing around the trigger reads as wider than its box either.
      overflow: host.scrollWidth - host.clientWidth,
    };
  });
  expect(focused.matches).toBe(true);
  expect(focused.overflow).toBeLessThanOrEqual(1);
  expect(focused.drawn).toBe(true);
  expect(focused.room).toBeGreaterThanOrEqual(6);
});

/**
 * The end chevron turns about a box that touches the flat trigger's end edge, so mid-turn its
 * corners used to reach about 4px past it (COR-3337). Each way, the chevron's own transition is
 * paused at 45 degrees, where the reach is greatest, and measured. The test never turns anything
 * itself: it takes whichever element the component animates, and fails when nothing turns.
 */
for (const width of [320, 375, 1280]) {
  test(`at ${width}px a flat trigger's turning chevron never widens the trigger or the page`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await resizeAndSettle(page, { width, height: 900 });
    // Snapshot mode, the route's default, zeroes every transition; this test needs the real one.
    await page.goto(fixtureRoute('collapsible', { snapshot: false }), { waitUntil: 'load' });
    const collapsible = page.getByTestId('collapsible-reference-flat-closed');
    const trigger = collapsible.locator('summary').filter({ hasText: /^\s*Returns\s*$/ });
    // Stretched to the viewport's edges, as the issue's page of one Collapsible was: inside the
    // fixture's padding the reach never becomes page overflow.
    await collapsible.evaluate((element: HTMLElement) => {
      Object.assign(element.style, {
        position: 'absolute',
        insetInline: '0',
        insetBlockStart: '0',
        margin: '0',
      });
    });
    await trigger.scrollIntoViewIfNeeded();

    for (const direction of ['opening', 'closing']) {
      // Clicked and paused in one task, so the transition cannot finish in between.
      const held = await trigger.evaluate(async (button: HTMLElement) => {
        button.click();
        await Promise.resolve();
        const turning = button
          .querySelector('.cinder-collapsible__chevron')!
          .getAnimations({ subtree: true })
          .find(
            (animation): animation is CSSTransition =>
              animation instanceof CSSTransition && animation.transitionProperty === 'transform',
          );
        if (turning === undefined) return null;
        turning.pause();
        const target = (turning.effect as KeyframeEffect).target!;
        const angle = () => {
          const matrix = new DOMMatrix(getComputedStyle(target).transform);
          return Math.abs((Math.atan2(matrix.b, matrix.a) * 180) / Math.PI);
        };
        // The easing is not linear: bisect the timeline for the frame that reads 45 degrees.
        // Opening turns away from 0 degrees and closing turns back toward it.
        const duration = Number(turning.effect!.getComputedTiming().duration);
        // The component's state: a lazy panel's `<details>` stays open until its closing slide ends.
        const rising = button.parentElement!.hasAttribute('data-cinder-expanded');
        let low = 0;
        let high = duration;
        for (let step = 0; step < 30; step += 1) {
          const middle = (low + high) / 2;
          turning.currentTime = middle;
          if (angle() < 45 === rising) low = middle;
          else high = middle;
        }
        const icon = button.querySelector('.cinder-collapsible__chevron')!.getBoundingClientRect();
        const measured = {
          angle: Math.round(angle()),
          // How far the icon's painted box reaches past the trigger's end edge, in whole pixels.
          reach: Math.max(0, Math.round(icon.right - button.getBoundingClientRect().right)),
          trigger: button.scrollWidth - button.clientWidth,
          document: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
        turning.finish();
        return measured;
      });
      await expect(trigger.locator('..')).toHaveJSProperty('open', direction === 'opening');
      expect(held, `${direction}: the chevron turns through a transition`).not.toBeNull();
      expect(held, direction).toEqual({ angle: 45, reach: 0, trigger: 0, document: 0 });
    }
  });
}
