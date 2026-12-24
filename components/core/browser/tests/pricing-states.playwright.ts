/// <reference lib="dom" />
/**
 * COR-3566: every pricing state at 320, 768 and 1280 pixels in light and dark. Each state is
 * captured, nothing overflows sideways or is clipped, and axe reports no violation.
 */

import { runAxe } from '@lostgradient/testing';
import { FIXTURE_ORIGIN } from '@lostgradient/testing/browser/fixture-port';
import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page } from '@playwright/test';

const WIDTHS = [320, 768, 1280] as const;
const VIEWPORTS = { 320: 'mobile', 768: 'tablet', 1280: 'desktop' } as const;
const THEMES = ['light', 'dark'] as const;
const STATES = [
  'card-form',
  'comparison-form',
  'card-pending',
  'comparison-pending',
  'summary-active',
  'summary-ending',
  'summary-payment-problem',
  'summary-processing',
  'summary-ended',
  'summary-none',
  'summary-none-link',
  'summary-none-form',
  'summary-pending',
  'prompt-pending',
  'comparison-pending-long',
  'summary-pending-long',
  'prompt-pending-long',
  'card-grid',
  'comparison-uneven',
  'comparison-uneven-text',
  'long-names',
  'long-labels',
  'prompt-block-link',
  'prompt-block-form',
  'prompt-row-link',
  'prompt-row-form',
];

/**
 * Presses the named button of a state and leaves its form being sent: the post is answered with
 * no content, so the browser stays on the page and no `pageshow` follows. Raw mouse input, which
 * does not wait for a navigation as a locator's click does.
 */
async function pressAndKeepPending(
  page: Page,
  state: string,
  name: string,
  path = '/checkout',
): Promise<void> {
  const button = page.locator(`[data-state="${state}"]`).getByRole('button', { name });
  await button.scrollIntoViewIfNeeded();
  const box = await button.boundingBox();
  if (box === null) throw new Error(`${name} is not drawn`);
  await Promise.all([
    page.waitForResponse(new URL(path, FIXTURE_ORIGIN).href),
    page.mouse.click(box.x + box.width / 2, box.y + box.height / 2),
  ]);
  await expect(button).toHaveAttribute('aria-busy', 'true');
}

/** Where each visible element of a selector is drawn, in page order. */
async function boxes(page: Page, selector: string) {
  const found = await page.locator(selector).all();
  return Promise.all(
    found.map(async (element) => {
      const box = await element.boundingBox();
      if (box === null) throw new Error(`${selector} is not drawn`);
      return box;
    }),
  );
}

/** How far apart the values are, in pixels. */
const spread = (values: number[]) => Math.max(...values) - Math.min(...values);

/**
 * The geometry a stylesheet cannot be read for: a plan's link and its form button are one height,
 * the table's prices and actions share a row each, and a stacked action spans a narrow card only.
 */
async function expectAlignedPlans(page: Page, width: number): Promise<void> {
  const actions = await boxes(page, '[data-state="comparison-form"] .cinder-button:visible');
  expect(actions).toHaveLength(2);
  expect(spread(actions.map((box) => box.height))).toBeLessThanOrEqual(0.5);

  // A long label wraps inside its own column, never under the next one.
  const escaped = await page.evaluate(() =>
    [...document.querySelectorAll('[data-state="long-labels"] thead .cinder-button')]
      .filter((button) => {
        const box = button.getBoundingClientRect();
        const cell = button.closest('td')!.getBoundingClientRect();
        return box.width > 0 && (box.left < cell.left - 0.5 || box.right > cell.right + 0.5);
      })
      .map((button) => button.textContent?.trim()),
  );
  expect(escaped).toEqual([]);

  const uneven = '[data-state="comparison-uneven"]';
  if (width === 1280) {
    // A wrapped name, description or label in one plan moves no other plan off the shared rows.
    for (const [state, actionCount] of [
      [uneven, 2],
      ['[data-state="comparison-uneven-text"]', 3],
    ] as const) {
      const prices = await boxes(page, `${state} thead .cinder-pricing-comparison__price`);
      expect(prices).toHaveLength(3);
      expect(spread(prices.map((box) => box.y))).toBeLessThanOrEqual(0.5);
      const rows = await boxes(page, `${state} thead .cinder-button`);
      expect(rows).toHaveLength(actionCount);
      expect(spread(rows.map((box) => box.y))).toBeLessThanOrEqual(0.5);
    }
    // The header's own rules beat the base cell rule in the bundled stylesheet.
    await expect(page.locator(`${uneven} thead`)).toHaveCSS('position', 'sticky');
    await expect(
      page.locator(`${uneven} .cinder-pricing-comparison__group-row th`).first(),
    ).toHaveCSS('text-align', 'start');
    return;
  }

  const headers = await boxes(page, `${uneven} .cinder-pricing-comparison__tier-header:visible`);
  const stacked = await boxes(
    page,
    `${uneven} .cinder-pricing-comparison__tier .cinder-button:visible`,
  );
  expect(stacked).toHaveLength(2);
  for (const [index, box] of stacked.entries()) {
    const card = headers[index]!.width;
    if (width === 320) expect(Math.abs(box.width - card)).toBeLessThanOrEqual(0.5);
    else expect(box.width).toBeLessThan(card / 2);
  }
}

/** Elements that leave the viewport sideways or hide part of their own text. */
function clipped(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const found: string[] = [];
    const width = document.documentElement.clientWidth;
    if (document.documentElement.scrollWidth > width) found.push('the page scrolls sideways');
    for (const element of document.querySelectorAll<HTMLElement>('[data-state] *')) {
      // Text for assistive technology only is clipped on purpose.
      if (element.closest('.cinder-sr-only, .cinder-visually-hidden, caption, svg')) continue;
      const box = element.getBoundingClientRect();
      if (box.width <= 1 || box.height <= 1) continue;
      const style = getComputedStyle(element);
      const name = `${element.closest('[data-state]')?.getAttribute('data-state')}: ${element.tagName}.${element.className}`;
      if (box.right > width + 0.5 || box.left < -0.5) found.push(`${name} leaves the viewport`);
      const hides = style.overflowX !== 'visible' || style.overflowY !== 'visible';
      if (
        hides &&
        (element.scrollWidth > element.clientWidth + 1 ||
          element.scrollHeight > element.clientHeight + 1)
      ) {
        found.push(`${name} clips its content`);
      }
    }
    return found;
  });
}

for (const theme of THEMES) {
  for (const width of WIDTHS) {
    test(`pricing states at ${width} in ${theme}`, async ({ page }, testInfo) => {
      await page.goto(fixtureRoute('pricing-states'), { waitUntil: 'load' });
      await page.evaluate((name) => {
        const root = document.documentElement;
        root.dataset['theme'] = name;
        root.dataset['cinderTheme'] = name;
        root.style.colorScheme = name;
      }, theme);
      await resizeAndSettle(page, { width, height: 900 });

      await page.route(new URL('/checkout', FIXTURE_ORIGIN).href, (route) =>
        route.fulfill({ status: 204 }),
      );
      await pressAndKeepPending(page, 'card-pending', 'Choose Pro');
      await pressAndKeepPending(page, 'comparison-pending', 'Choose Team');
      await page.route(new URL('/billing', FIXTURE_ORIGIN).href, (route) =>
        route.fulfill({ status: 204 }),
      );
      await pressAndKeepPending(page, 'summary-pending', 'Manage plan', '/billing');
      await pressAndKeepPending(page, 'prompt-pending', 'Upgrade');
      const other = page
        .locator('[data-state="comparison-pending"]')
        .getByRole('button', { name: 'Choose Business' });
      await expect(other).toHaveAttribute('aria-disabled', 'true');
      await expect(other).not.toHaveAttribute('aria-busy', 'true');

      const long = 'Enterprise collaboration with unlimited everything, annually';
      for (const [state, name, path] of [
        ['comparison-pending-long', `Choose ${long}`, '/checkout'],
        ['summary-pending-long', `Manage ${long}`, '/billing'],
        ['prompt-pending-long', `Upgrade to ${long}`, '/checkout'],
      ] as const) {
        await pressAndKeepPending(page, state, name, path);
        // A wrapped label stays wrapped inside the button while the form is sent.
        const label = page
          .locator(`[data-state="${state}"]`)
          .getByRole('button', { name })
          .locator('.cinder-button__label');
        const overflow = await label.evaluate(
          (element) => element.scrollWidth - element.clientWidth,
        );
        expect(overflow).toBeLessThanOrEqual(0);
      }

      for (const state of STATES) {
        const region = page.locator(`[data-state="${state}"]`);
        await expect(region).toBeVisible();
        // A region taller than the window would be captured scrolled, with the table's sticky
        // header drawn over its rows.
        const box = await region.boundingBox();
        await resizeAndSettle(page, {
          width,
          height: Math.max(900, Math.ceil(box?.height ?? 0) + 100),
        });
        // No button is captured in its hover colour.
        await page.mouse.move(0, 0);
        await testInfo.attach(`${state}-${width}-${theme}`, {
          body: await region.screenshot(),
          contentType: 'image/png',
        });
      }

      await resizeAndSettle(page, { width, height: 900 });
      expect(await clipped(page)).toEqual([]);
      await expectAlignedPlans(page, width);

      const buckets = await runAxe(page, {
        slug: 'pricing-states',
        theme,
        viewport: VIEWPORTS[width],
        fixture: 'assertion',
      });
      expect(Object.values(buckets).flat()).toEqual([]);
    });
  }
}
