/**
 * Waits for the page's finite animations and transitions to finish, so geometry read after a style
 * change is the new geometry.
 *
 * Cinder's reduced-motion rule shortens every transition to 0.01ms rather than removing it, and
 * `transition-property` defaults to `all`. So a style change, such as a larger root font size,
 * starts a transition on every box it resizes, and a read before the next frame returns the old
 * size: the top bar still measured 52px at 200% text. Waiting a fixed number of frames is not
 * enough, since a finished transition can start another on what inherits from it.
 */
import type { Page } from '@playwright/test';

export async function settleTransitions(page: Page): Promise<void> {
  await page.evaluate(async () => {
    // Reading the animations applies pending style changes, which is what creates the transitions.
    // An infinite animation (a spinner) never finishes, so it is not waited for.
    const running = () =>
      document
        .getAnimations()
        .filter(
          (animation) =>
            animation.playState === 'running' &&
            animation.effect?.getTiming().iterations !== Infinity,
        );
    for (let pending = running(); pending.length > 0; pending = running()) {
      await Promise.allSettled(pending.map((animation) => animation.finished));
    }
  });
}
