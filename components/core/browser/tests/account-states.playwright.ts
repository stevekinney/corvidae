/// <reference lib="dom" />
/**
 * COR-3536: every state of SignInForm, PasskeyList and SessionList at 320, 768 and 1280 pixels in
 * light and dark, and on a phone under a touch pointer. Each state is captured, nothing overflows
 * sideways or is clipped, and axe reports no violation for each component.
 */

import { runAxe } from '@lostgradient/testing';
import { FIXTURE_ORIGIN } from '@lostgradient/testing/browser/fixture-port';
import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { reviewPicturePath } from '@lostgradient/testing/playwright/review-picture';
import { expect, test, type Page } from '@playwright/test';

const WIDTHS = [320, 768, 1280] as const;
const VIEWPORTS = { 320: 'mobile', 768: 'tablet', 1280: 'desktop' } as const;
const THEMES = ['light', 'dark'] as const;
const COMPONENTS = ['sign-in-form', 'passkey-list', 'session-list'] as const;

/**
 * Presses a state's submit button and leaves its form being sent: the post is answered with no
 * content, so the browser stays on the page. Raw mouse input, which does not wait for a
 * navigation. The button is found by its form's address, since in a confirm step several button
 * names contain another.
 */
async function pressAndKeepPending(page: Page, state: string, path: string): Promise<void> {
  const button = page.locator(`[data-state="${state}"] form[action="${path}"] [type="submit"]`);
  await button.scrollIntoViewIfNeeded();
  const box = await button.boundingBox();
  if (box === null) throw new Error(`The submit button of ${path} is not drawn`);
  // The request, not its answer: Firefox reports no response for a form post answered with 204.
  await Promise.all([
    page.waitForRequest(new URL(path, FIXTURE_ORIGIN).href),
    page.mouse.click(box.x + box.width / 2, box.y + box.height / 2),
  ]);
  await expect(button).toHaveAttribute('aria-busy', 'true');
}

/** Puts a component's states into the condition each is named for. */
async function arrange(page: Page, component: (typeof COMPONENTS)[number]): Promise<void> {
  if (component === 'passkey-list') {
    await page.locator('[data-state="passkey-list-confirm-open"] summary').first().click();
  }
  if (component !== 'sign-in-form') return;
  for (const path of ['/auth/email', '/auth/email/verify']) {
    await page.route(new URL(path, FIXTURE_ORIGIN).href, (route) => route.fulfill({ status: 204 }));
  }
  await page
    .locator('[data-state="sign-in-form-busy"]')
    .getByRole('textbox', { name: /Email address/ })
    .fill('ada@example.com');
  await pressAndKeepPending(page, 'sign-in-form-busy', '/auth/email');
  await page.locator('[data-state="sign-in-form-busy-code"] input[name="code"]').fill('12345678');
  await pressAndKeepPending(page, 'sign-in-form-busy-code', '/auth/email/verify');
}

/**
 * The page's sideways overflow, and every visible block of text wider than its box. Text for
 * assistive technology only is clipped on purpose.
 */
function overflowing(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const found: string[] = [];
    const root = document.documentElement;
    if (root.scrollWidth > root.clientWidth) found.push('the page scrolls sideways');
    for (const element of document.querySelectorAll<HTMLElement>('[data-state] *')) {
      if (element.closest('.cinder-sr-only, svg') || !element.checkVisibility()) continue;
      const text = [...element.childNodes].some(
        (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim() !== '',
      );
      // An inline box has no width of its own to overflow.
      if (!text || element.clientWidth === 0) continue;
      const box = element.getBoundingClientRect();
      const state = element.closest('[data-state]')?.getAttribute('data-state');
      const name = `${state}: ${element.tagName}.${element.className}`;
      if (element.scrollWidth > element.clientWidth) found.push(`${name} overflows`);
      if (box.right > root.clientWidth + 0.5) found.push(`${name} leaves the viewport`);
    }
    return found;
  });
}

/** Checks and captures one component's states, naming each picture `<state>-<label>-<theme>`. */
async function checkStates(
  page: Page,
  component: (typeof COMPONENTS)[number],
  theme: (typeof THEMES)[number],
  width: (typeof WIDTHS)[number],
  label: string = String(width),
): Promise<void> {
  await page.goto(fixtureRoute('account-states'), { waitUntil: 'load' });
  // The fixture mounts after window load, and `evaluate` does not wait for an element.
  await page.locator('[data-state]').first().waitFor({ state: 'attached' });
  await page.evaluate(
    ({ name, prefix }) => {
      const root = document.documentElement;
      root.dataset['theme'] = name;
      root.dataset['cinderTheme'] = name;
      root.style.colorScheme = name;
      // Only this component's states, so each result below is its own.
      for (const region of document.querySelectorAll<HTMLElement>('[data-state]')) {
        if (!region.dataset['state']?.startsWith(prefix)) region.remove();
      }
    },
    { name: theme, prefix: component },
  );
  await resizeAndSettle(page, { width, height: 900 });
  await arrange(page, component);
  // A code step takes focus as it mounts; only the state named for it is captured focused.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

  expect(await overflowing(page)).toEqual([]);

  const states = await page
    .locator('[data-state]')
    .evaluateAll((regions) => regions.map((region) => region.getAttribute('data-state')));
  expect(states.length).toBeGreaterThan(0);
  for (const state of states) {
    const region = page.locator(`[data-state="${state}"]`);
    await expect(region).toBeVisible();
    const box = await region.boundingBox();
    await resizeAndSettle(page, {
      width,
      height: Math.max(900, Math.ceil(box?.height ?? 0) + 100),
    });
    // No button is captured in its hover colour.
    await page.mouse.move(0, 0);
    const focused = state === 'sign-in-form-focused-code';
    const code = region.locator('input[name="code"]');
    if (focused) await code.focus();
    await region.screenshot({
      path: reviewPicturePath('account-states', `${state}-${label}-${theme}`),
    });
    if (focused) await code.blur();
  }

  await resizeAndSettle(page, { width, height: 900 });
  const buckets = await runAxe(page, {
    slug: 'account-states',
    theme,
    viewport: VIEWPORTS[width],
    fixture: 'assertion',
  });
  expect(Object.values(buckets).flat()).toEqual([]);
}

for (const component of COMPONENTS) {
  for (const theme of THEMES) {
    for (const width of WIDTHS) {
      test(`${component} states at ${width} in ${theme} (AC15, AC16)`, async ({ page }) => {
        await checkStates(page, component, theme, width);
      });
    }
  }
}

test.describe('under a touch pointer', () => {
  test.use({ hasTouch: true, isMobile: true });

  for (const component of COMPONENTS) {
    for (const theme of THEMES) {
      test(`${component} states on a phone in ${theme} (AC16)`, async ({ page }) => {
        await checkStates(page, component, theme, 320, 'touch');
      });
    }
  }
});
