/// <reference lib="dom" />
/**
 * Under reduced motion nothing on a Cinder page is still animating for any length of time: every
 * transition and animation is 0s, not a very short one, on the element and on its `::before` and
 * `::after` (COR-3505). A transition of 0.01ms still runs, sends its events and shows up in
 * `getAnimations()`, and a checker that asks for no motion counts it.
 */

import { openFixture } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test } from '@playwright/test';

/** The components that move at rest, on hover or on focus, by fixture. */
const COMPONENTS = {
  button: '.cinder-button',
  link: '.cinder-link',
  'input-touch': '.cinder-input',
  'theme-switch': '.cinder-theme-switch',
} as const;

type Page = import('@playwright/test').Page;

/** Every element under `root` whose transition or animation lasts longer than 0s. */
async function moving(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const found: string[] = [];
    for (const element of document.querySelectorAll('html, body, body *')) {
      for (const pseudo of [undefined, '::before', '::after']) {
        const style = getComputedStyle(element, pseudo);
        for (const property of ['transitionDuration', 'animationDuration'] as const) {
          if (style[property].split(',').some((part) => part.trim() !== '0s'))
            found.push(
              `${element.tagName}.${element.className}${pseudo ?? ''} ${property} ${style[property]}`,
            );
        }
      }
    }
    return found;
  });
}

for (const [slug, selector] of Object.entries(COMPONENTS)) {
  test(`${slug} has no motion left under reduced motion, and keeps it otherwise`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await openFixture(page, slug, { snapshot: false });
    await expect(page.locator(selector).first()).toBeVisible();
    // The component moves when motion is allowed, so the assertions below are about something.
    const allowed = await moving(page);
    expect(allowed.some((line) => line.includes('cinder-'))).toBe(true);

    await page.emulateMedia({ reducedMotion: 'reduce' });
    expect(await moving(page)).toEqual([]);

    // The attribute asks for the same thing, whatever the system says.
    const force = (value: string) =>
      page.evaluate(
        (next) => document.documentElement.setAttribute('data-reduced-motion', next),
        value,
      );
    await force('on');
    expect(await moving(page)).toEqual([]);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    expect(await moving(page)).toEqual([]);

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await force('off');
    const allowedAgain = await moving(page);
    expect(allowedAgain.some((line) => line.includes('cinder-'))).toBe(true);
  });
}
