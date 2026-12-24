/**
 * The shell's chrome on the sample world (`fixtures/sample-world-seed.ts`, the showcase host), in
 * every form it takes and at every width the design draws (COR-2015, design rows 03a to 03m, 04a to
 * 04f, 05h, 05i, 05r, 07h, 07k): the 190px sidebar, the 56px folded column, the 280px drawer
 * on smaller windows, the phone tabs, the 320px floor and 200% text size. Each captioned state
 * is captured for design review.
 *
 * Reviews shows the two reviews waiting on the person, and Health an amber dot named "Health, 3
 * need attention", which the sample world's attention feed (`bureau.health.attention`) holds.
 *
 * The top bar's two popovers (design rows 03l, 02w, 02x, 02y) are read on the same sample world at
 * its "now": the notifications popover, and quick settings.
 */
import type { Locator, Page } from '@playwright/test';

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { settleTransitions } from '@lostgradient/testing/playwright/settle-transitions';
import { SAMPLE_NOW, SAMPLE_TIME_ZONE } from '~/fixtures/sample-now.ts';
import { designReviewColorScheme } from '~/scripts/environment-configuration.ts';
import { createAgentFile, removeAgent } from './agent-support.ts';
import { rewriteBureauAnswer } from './bureau-answer-support.ts';
import { captureForDesignReview } from './design-review-capture.ts';
import { E2E_BASE_URL, E2E_SHOWCASE_URL } from './e2e-constants.ts';
import { expect, test } from './fixtures.ts';
import { readBoxes } from './read-boxes.ts';

test.use({ baseURL: E2E_SHOWCASE_URL });

const SOURCE = 'shell-chrome.spec.ts';
const REVIEWS = 'Reviews, 2 need you';
const HEALTH = 'Health, 3 need attention';

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`touch quick settings in ${scheme}`, () => {
    test.use({ hasTouch: true, colorScheme: scheme });

    for (const width of [320, 375]) {
      test(`keeps the theme switch compact and usable at ${width}px`, async ({ page }) => {
        await open(page, '/reviews', width, width === 320 ? 640 : 812, false);
        expect(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(true);
        await page.getByRole('banner').getByRole('button', { name: 'Quick settings' }).click();
        const panel = page.getByRole('dialog', { name: 'Quick settings' });
        const group = panel.getByRole('radiogroup', { name: 'Color theme' });
        const names = ['Light', 'System', 'Dark'] as const;
        const options = names.map((name) => group.getByRole('radio', { name }));
        for (const option of options) await expect(option).toBeVisible();
        await expect(panel.getByRole('link', { name: 'All settings' })).toBeVisible();
        await expectNoSidewaysScroll(page, 'quick settings');
        const panelSize = await panel.evaluate((element) => [
          element.scrollWidth,
          element.clientWidth,
        ]);
        expect(panelSize[0]).toBeLessThanOrEqual(panelSize[1] ?? 0);
        const boxes = await readBoxes(page, {
          track: group,
          thumb: group.locator('.cinder-theme-switch__thumb'),
          lightTarget: options[0]!,
          systemTarget: options[1]!,
          darkTarget: options[2]!,
          light: group.getByRole('radio', { name: 'Light' }).locator('svg'),
          system: group.getByRole('radio', { name: 'System' }).locator('svg'),
          dark: group.getByRole('radio', { name: 'Dark' }).locator('svg'),
        });
        expect(boxes.track.height).toBeCloseTo(32, 0);
        expect(boxes.thumb.height).toBeCloseTo(26, 0);
        const paintInsets = await group.evaluate((element) => {
          const styles = getComputedStyle(element, '::before');
          return [styles.left, styles.right, styles.top, styles.bottom].map(Number.parseFloat);
        });
        expect(paintInsets).toEqual([14, 14, -1, -1]);
        expect(boxes.track.width - paintInsets[0]! - paintInsets[1]! - 2).toBeCloseTo(108, 0);
        expect(boxes.system.x - boxes.light.x).toBeLessThanOrEqual(2.5 * boxes.light.width);
        expect(boxes.dark.x - boxes.system.x).toBeLessThanOrEqual(2.5 * boxes.system.width);
        if (scheme === (designReviewColorScheme() ?? 'light')) {
          await captureForDesignReview(page, {
            route: '/reviews',
            state: 'quick settings touch open',
            source: SOURCE,
          });
        }
        const hits = [boxes.lightTarget, boxes.systemTarget, boxes.darkTarget];
        for (const [index, option] of options.entries()) {
          const hit = hits[index]!;
          expect(hit.width).toBeCloseTo(44, 0);
          for (const [x, y] of [
            [0, 0],
            [-21, -21],
            [-21, 21],
            [21, -21],
            [21, 21],
          ] as const) {
            await options[(index + 1) % options.length]!.click();
            await page.touchscreen.tap(hit.x + hit.width / 2 + x, hit.y + hit.height / 2 + y);
            await expect(option).toBeChecked();
            for (const other of options.filter((item) => item !== option))
              await expect(other).not.toBeChecked();
          }
        }
        const { left, right } = await readBoxes(page, {
          left: group.getByRole('radio', { name: 'Light' }),
          right: group.getByRole('radio', { name: 'System' }),
        });
        await page.touchscreen.tap(
          (left.x + left.width + right.x) / 2,
          left.y + left.height / 2 + 18,
        );
        await expect(group.getByRole('radio', { checked: true })).toHaveCount(1);
        await options[0]!.focus();
        await page.keyboard.press('ArrowRight');
        await expect(options[1]!).toBeChecked();
        await expect(options[1]!).toBeFocused();
        await expect(options[1]!).toHaveAttribute('tabindex', '0');
      });
    }
  });

  test.describe(`quick settings contextual tooltip in ${scheme}`, () => {
    test.use({ colorScheme: scheme, hasTouch: false });

    test(`keeps the inverse contextual tooltip distinct in ${scheme} while Quick settings stays usable at 1280px (07r)`, async ({
      page,
    }) => {
      await open(page, '/', 1280);
      expect(await page.evaluate(() => matchMedia('(any-pointer: fine)').matches)).toBe(true);

      const button = page.getByRole('banner').getByRole('button', { name: 'Quick settings' });
      await button.click();
      const panel = page.getByRole('dialog', { name: 'Quick settings' });
      await expect(panel).toBeVisible();

      const tooltip = page.getByRole('tooltip', { name: 'Theme and sidebar' });

      const proveTooltipFrame = async () => {
        await expect(panel).toBeVisible();
        await panel.getByRole('heading', { name: 'Quick settings' }).hover();
        await button.hover();
        await expect(tooltip).toBeVisible();

        const colorFromToken = async (element: Locator, token: string) =>
          element.evaluate((element, token) => {
            const probe = element.ownerDocument.createElement('span');
            probe.style.backgroundColor = `var(${token})`;
            probe.style.position = 'absolute';
            probe.style.visibility = 'hidden';
            element.append(probe);
            const color = getComputedStyle(probe).backgroundColor;
            probe.remove();
            return color;
          }, token);
        const tooltipSurface = await tooltip.evaluate(
          (element) => getComputedStyle(element).backgroundColor,
        );
        const panelSurface = await panel.evaluate(
          (element) => getComputedStyle(element).backgroundColor,
        );
        expect(tooltipSurface).toBe(await colorFromToken(tooltip, '--cinder-surface-inverse'));
        expect(panelSurface).toBe(await colorFromToken(panel, '--cinder-surface-raised'));
        expect(tooltipSurface).not.toBe(panelSurface);

        const panelElement = await panel.elementHandle();
        if (panelElement === null) throw new Error('Quick settings panel did not mount');
        const paint = await tooltip.evaluate((tooltip, panel) => {
          const tooltipBounds = tooltip.getBoundingClientRect();
          const panelBounds = panel.getBoundingClientRect();
          const left = Math.max(tooltipBounds.left, panelBounds.left);
          const right = Math.min(tooltipBounds.right, panelBounds.right);
          const top = Math.max(tooltipBounds.top, panelBounds.top);
          const bottom = Math.min(tooltipBounds.bottom, panelBounds.bottom);
          if (left >= right || top >= bottom) return { overlaps: false, tooltipOnTop: false };

          const previousPointerEvents = tooltip.style.pointerEvents;
          tooltip.style.pointerEvents = 'auto';
          try {
            const topmost = tooltip.ownerDocument.elementFromPoint(
              left + (right - left) / 2,
              top + (bottom - top) / 2,
            );
            return {
              overlaps: true,
              tooltipOnTop: topmost === tooltip || tooltip.contains(topmost),
            };
          } finally {
            tooltip.style.pointerEvents = previousPointerEvents;
          }
        }, panelElement);
        expect(paint.overlaps).toBe(true);
        expect(paint.tooltipOnTop).toBe(true);
      };

      await proveTooltipFrame();

      if (scheme === (designReviewColorScheme() ?? 'light')) {
        await captureForDesignReview(page, {
          route: '/',
          state: 'quick settings tooltip open',
          source: SOURCE,
          ready: proveTooltipFrame,
        });
      }

      await panel.getByRole('radio', { name: 'Dark' }).click();
      await expect(panel.getByRole('radio', { name: 'Dark' })).toBeChecked();
    });
  });
}

/** The inline column. As a drawer the same element is a popover, which `drawer` finds while open. */
const sidebar = (page: Page) =>
  page.locator('aside.weft-shell-sidebar:not(.cinder-sidebar--mobile)');
const drawer = (page: Page) => page.locator('aside.weft-shell-sidebar:popover-open');
const navigation = (page: Page) => page.getByRole('navigation', { name: 'Views' });

/**
 * Opens `path`, and waits until the sidebar has the counts the sample world gives it. Where the
 * navigation is a drawer there is no sidebar until the menu button opens one, so there are no counts
 * to wait for until the drawer is open.
 */
async function open(
  page: Page,
  path: string,
  width: number,
  height = 900,
  counts = width >= 1200,
): Promise<void> {
  await resizeAndSettle(page, { width, height });
  await page.goto(path);
  await expect(page.getByRole('banner')).toBeVisible();
  if (!counts) return;
  await expect(page.getByRole('link', { name: REVIEWS })).toBeAttached();
  await expect(page.getByRole('link', { name: HEALTH })).toBeAttached();
}

/** Waits for an element to be `width` pixels wide, which a state change reaches on the next frame. */
async function expectWidth(locator: Locator, width: number): Promise<void> {
  await expect.poll(() => widthOf(locator)).toBe(width);
}

/** The width, height and top of an element, which has to be on screen. */
async function widthOf(locator: Locator): Promise<number> {
  const box = await boxOf(locator);
  return box.width;
}

async function heightOf(locator: Locator): Promise<number> {
  const box = await boxOf(locator);
  return box.height;
}

async function yOf(locator: Locator): Promise<number> {
  const box = await boxOf(locator);
  return box.y;
}

/** The box of an element, which has to be on screen. */
async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (box === null) throw new Error('Expected the element to have a box.');
  return box;
}

/** Nothing in the page scrolls sideways, in the document or in the shell's outlet (design row 05h). */
async function expectNoSidewaysScroll(page: Page, label: string): Promise<void> {
  const widths = await page.evaluate(() => {
    const outlet = document.querySelector('main.weft-shell-outlet');
    const edge = outlet?.getBoundingClientRect().right ?? 0;
    // What reaches past the outlet's right edge, so a failure names the element and not just a number.
    const past = Array.from(outlet?.querySelectorAll('*') ?? [])
      .filter((element) => element.getBoundingClientRect().right > edge + 1)
      .slice(0, 5)
      .map(
        (element) => `${element.tagName.toLowerCase()}.${String(element.getAttribute('class'))}`,
      );
    return {
      document: document.documentElement.scrollWidth,
      view: window.innerWidth,
      outlet: outlet === null ? [0, 0] : [outlet.scrollWidth, outlet.clientWidth],
      past,
    };
  });
  expect(widths.document, `${label}: the document scrolls sideways`).toBeLessThanOrEqual(
    widths.view,
  );
  expect(
    widths.outlet[0],
    `${label}: the outlet scrolls sideways (reaching past it: ${widths.past.join(', ')})`,
  ).toBeLessThanOrEqual(widths.outlet[1] ?? 0);
}

test('the built-in agent’s Memory trail names its parent on desktop and phone', async ({
  page,
}) => {
  await open(page, '/agents/tool-runner/memory', 1280);
  const trail = page.getByRole('banner').getByRole('navigation', { name: 'Breadcrumb' });
  const parent = trail.getByRole('link', { name: 'Tool runner', exact: true });
  await expect(parent).toBeVisible();
  await expect(parent).toHaveAttribute('href', '/agents/tool-runner');

  await resizeAndSettle(page, { width: 375, height: 812 });
  const back = trail.getByRole('link', { name: 'Back to Tool runner', exact: true });
  await expect(back).toBeVisible();
  await expect(back).toHaveText('Tool runner');
  await expect(back).toHaveAttribute('href', '/agents/tool-runner');
});

test.describe('on a desktop', () => {
  test('the sidebar is 190px: the name as text, groups, 30px rows on a 32px pitch (03h, 03i)', async ({
    page,
    checkA11y,
  }) => {
    await open(page, '/health', 1280);
    await expectWidth(sidebar(page), 190);
    expect(await heightOf(page.getByRole('banner'))).toBe(52);

    const name = page.locator('.weft-shell-sidebar__name');
    await expect(name).toHaveText('Interborough');
    await expect(name.locator('svg, img')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();

    // The sections have names for a screen reader and no heading on the page.
    await expect(navigation(page).locator('.cinder-side-navigation-group__heading')).toHaveCount(0);
    for (const name of ['Work', 'Build', 'System']) {
      await expect(navigation(page).getByRole('list', { name, exact: true })).toBeVisible();
      await expect(navigation(page).getByText(name, { exact: true })).toHaveCount(0);
    }

    const rows = [
      navigation(page).getByRole('link', { name: 'Agents' }),
      navigation(page).getByRole('link', { name: 'Workflows' }),
      navigation(page).getByRole('link', { name: 'Schedules' }),
    ];
    const boxes = [];
    for (const row of rows) {
      boxes.push(await boxOf(row));
      // A unitless 1.5385 on 13px text, so the line grows with the text: 20px to a rounding.
      await expect(row).toHaveCSS('line-height', /^20(\.\d+)?px$/);
    }
    expect(boxes.map((box) => box.height)).toEqual([30, 30, 30]);
    expect((boxes[1]?.y ?? 0) - (boxes[0]?.y ?? 0)).toBe(32);
    expect((boxes[2]?.y ?? 0) - (boxes[1]?.y ?? 0)).toBe(32);

    // System sits at the bottom of the column, and Health is the current page with its dot.
    const health = navigation(page).getByRole('link', { name: HEALTH });
    await expect(health).toHaveAttribute('aria-current', 'page');
    await expect(health.locator('.cinder-side-navigation-item__dot')).toHaveAttribute(
      'aria-hidden',
      'true',
    );
    await expect(health.locator('.cinder-status-dot')).toHaveAttribute(
      'data-cinder-status',
      'warning',
    );
    await expect(navigation(page).getByRole('link', { name: REVIEWS })).toContainText('2');
    expect(await yOf(health)).toBeGreaterThan(boxes[2]!.y + 200);

    await captureForDesignReview(page, {
      route: '/health',
      state: 'shell sidebar',
      source: SOURCE,
    });
    await checkA11y('shell at 1280');
  });

  test('Home is active at the root alone, and its heading is visually hidden (03l)', async ({
    page,
  }) => {
    await open(page, '/', 1280);
    await expect(navigation(page).getByRole('link', { name: 'Home' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(navigation(page).locator('[aria-current="page"]')).toHaveCount(1);
    await expect(
      page.getByRole('banner').getByRole('navigation', { name: 'Breadcrumb' }),
    ).toHaveText('Home');
    await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toHaveClass(
      /cinder-sr-only/,
    );
    await expect(
      page.getByRole('banner').getByRole('button', { name: /^Search everything/ }),
    ).toContainText('⌘K');
    await captureForDesignReview(page, { route: '/', state: 'shell home', source: SOURCE });
  });

  test('the collapsed rail is 56px: hairlines, Reviews’ count and Health’s dot on the icons (03a)', async ({
    page,
  }) => {
    await open(page, '/', 1280);
    await page.getByRole('button', { name: 'Collapse sidebar' }).click();
    await expect(sidebar(page)).toHaveAttribute('data-cinder-collapsed', '');
    await expectWidth(sidebar(page), 56);
    await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeVisible();

    const reviews = navigation(page).getByRole('link', { name: REVIEWS });
    // On the rail Reviews' count is a small round warning dot on the icon's corner (COR-2315: a
    // count is plain text, never a badge, and the rail has no room for the figure); the figure
    // stays in the element, and the accessible name and tooltip say it.
    const count = reviews.locator('.cinder-side-navigation-item__count');
    const countBox = await boxOf(count);
    expect(countBox.width).toBeGreaterThan(4);
    expect(countBox.height).toBe(countBox.width);
    await expect(count).toHaveCSS('font-size', '0px');
    await expect(count).toHaveText('2');
    const health = navigation(page).getByRole('link', { name: HEALTH });
    expect(await widthOf(health.locator('.cinder-status-dot'))).toBeGreaterThan(4);
    const groups = navigation(page).locator('.cinder-side-navigation-group');
    // No heading and no hairline: one gap sets the sections apart, and Home above them has none.
    await expect(groups.first()).toHaveCSS('border-top-width', '0px');
    await expect(groups.first()).toHaveCSS('padding-top', '12px');

    // Hovering a row names it in a tooltip, with its count.
    await reviews.hover();
    await expect(page.getByRole('tooltip')).toContainText('Reviews, 2 need you');
    await captureForDesignReview(page, {
      route: '/',
      state: 'collapsed rail tooltip',
      source: SOURCE,
    });

    // The preference is the person's: it survives a reload.
    await page.reload();
    await expect(sidebar(page)).toHaveAttribute('data-cinder-collapsed', '');
  });
});

test.describe('on a tablet', () => {
  test.describe('the saved agent editor', () => {
    test.use({ baseURL: E2E_BASE_URL });

    test('tablet navigation opens from the top bar and closes on navigation (04a)', async ({
      page,
      request,
    }) => {
      const id = 'e2e-tablet-navigation';
      const path = `/agents/${id}/edit`;
      await createAgentFile(request, id, {
        name: 'Shared actions agent',
        instructions: 'Answer the question.',
      });
      try {
        await open(page, path, 768);
        await expect(page.locator('[data-view="agent-editor"]')).toHaveAttribute(
          'data-state',
          'ready',
        );
        await expect(
          page.getByRole('heading', { name: 'Edit Shared actions agent' }),
        ).toBeVisible();
        const menu = page.getByRole('button', { name: 'Open navigation' });
        await expect(menu).toBeVisible();
        await expect(menu).toHaveAttribute('aria-expanded', 'false');
        await expect(sidebar(page)).toHaveCount(0);
        await expect(page.getByRole('navigation', { name: 'Main tabs' })).toHaveCount(0);
        await expect(
          page.getByRole('banner').getByRole('button', { name: /^Search everything/ }),
        ).toContainText('⌘K');
        const outlet = page.locator('main.weft-shell-outlet');
        const outletBefore = await boxOf(outlet);
        expect(outletBefore.x).toBe(0);
        await captureForDesignReview(page, {
          route: '/agents/:agent/edit',
          state: 'tablet navigation closed',
          source: SOURCE,
        });

        await menu.click();
        await expect(drawer(page)).toBeVisible();
        await expectWidth(drawer(page).locator('.cinder-sidebar__panel'), 280);
        expect(await boxOf(outlet)).toEqual(outletBefore);
        const views = drawer(page).getByRole('navigation', { name: 'Views' });
        await expect(views.getByRole('link', { name: 'Agents' })).toHaveAttribute(
          'aria-current',
          'page',
        );
        await captureForDesignReview(page, {
          route: '/agents/:agent/edit',
          state: 'tablet navigation open',
          source: SOURCE,
        });

        await views.getByRole('link', { name: 'Runs' }).click();
        await expect(page).toHaveURL(/\/runs$/);
        await expect(drawer(page)).toHaveCount(0);
      } finally {
        await removeAgent(request, id);
      }
    });
  });

  test('Escape closes the tablet drawer without changing the desktop preference (04b)', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem('interborough-sidebar-collapsed', 'false');
    });
    await open(page, '/', 1199);
    await expect(sidebar(page)).toHaveCount(0);
    const menu = page.getByRole('button', { name: 'Open navigation' });
    await menu.click();
    await expect(drawer(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(drawer(page)).toHaveCount(0);
    await expect(menu).toBeFocused();
    await expect(menu).toHaveAttribute('aria-expanded', 'false');
    await menu.click();
    await expect(drawer(page)).toBeVisible();
    await resizeAndSettle(page, { width: 1200, height: 900 });
    await expectWidth(sidebar(page), 190);
    await resizeAndSettle(page, { width: 1199, height: 900 });
    await expect(menu).toHaveAttribute('aria-expanded', 'false');
    await expect(drawer(page)).toHaveCount(0);
    expect(
      await page.evaluate(() => window.localStorage.getItem('interborough-sidebar-collapsed')),
    ).toBe('false');
  });

  test('a preference to fold the sidebar applies from 1200px, and only there (04b)', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem('interborough-sidebar-collapsed', 'true');
    });
    await open(page, '/', 1200);
    await expectWidth(sidebar(page), 56);
    await captureForDesignReview(page, {
      route: '/',
      state: 'desktop sidebar preference',
      source: SOURCE,
    });
    await resizeAndSettle(page, { width: 1280, height: 900 });
    await expectWidth(sidebar(page), 56);
  });
});

test.describe('on a phone', () => {
  test('a bottom tab bar holds Home, Chat, Reviews and Runs, with an accent icon and label on the current one, and More opens the drawer (COR-2315)', async ({
    page,
  }) => {
    await open(page, '/runs', 375, 812, false);
    const tabs = page.getByRole('navigation', { name: 'Main tabs' });
    await expect(tabs).toBeVisible();
    await expect(tabs.locator('.cinder-navigation-item')).toHaveText([
      'Home',
      'Chat',
      'Reviews',
      'Runs',
      'More',
    ]);
    // The bar sits at the bottom of the screen and every tab is a touch target.
    const bar = await boxOf(tabs);
    expect(bar.y + bar.height).toBeGreaterThanOrEqual(812 - 1);
    for (const tab of await tabs.locator('.cinder-navigation-item').all()) {
      expect(await heightOf(tab)).toBeGreaterThanOrEqual(44);
    }
    // Tabs whose labels fit share the bar equally, so their icons are evenly spaced.
    const widths = await tabs
      .locator('.cinder-navigation-item')
      .evaluateAll((items) => items.map((item) => item.getBoundingClientRect().width));
    expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(1);
    // The current tab has no fill and no top border: its icon and label take the accent colour.
    const current = tabs.getByRole('link', { name: 'Runs' });
    await expect(current).toHaveAttribute('aria-current', 'page');
    await expect(current).toHaveCSS('border-top-width', '0px');
    await expect(current).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');

    await tabs.getByRole('button', { name: 'More' }).click();
    await expect(drawer(page)).toBeVisible();
  });

  test('there is no sidebar, and the menu button opens the 280px drawer with 44px rows (04a, 05r)', async ({
    page,
    checkA11y,
  }) => {
    await open(page, '/', 375, 812, false);
    await expect(sidebar(page)).toHaveCount(0);
    const bar = page.getByRole('banner');
    const menu = bar.getByRole('button', { name: 'Open navigation' });
    // Menu button, then the title, then search, notifications and quick settings as icons.
    const controls = bar.locator('button:visible, a:visible');
    await expect(controls.first()).toHaveAccessibleName('Open navigation');
    await expect(bar.getByRole('navigation', { name: 'Breadcrumb' })).toHaveText('Home');
    // Each control is a Button's own square icon face and reaches 44px through the Button's hit
    // area, which takes no layout, so the faces sit one step (4px) apart and neighbours' hit areas
    // may overlap invisibly (COR-2445).
    const faces = [];
    for (const name of [/^Search everything/, /^Notifications/, 'Quick settings']) {
      const box = await boxOf(bar.getByRole('button', { name }));
      expect(box.width).toBeCloseTo(box.height, 0);
      faces.push(box);
    }
    for (let index = 1; index < faces.length; index += 1) {
      const gap = faces[index]!.x - (faces[index - 1]!.x + faces[index - 1]!.width);
      expect(gap).toBeCloseTo(4, 0);
      expect(faces[index]!.height).toBeCloseTo(faces[0]!.height, 0);
    }
    await expect(bar.locator('.weft-shell-search-trigger__kbd')).toBeHidden();
    await expectNoSidewaysScroll(page, 'phone');

    await menu.click();
    const panel = drawer(page);
    await expect(panel).toBeVisible();
    await expectWidth(panel.locator('.cinder-sidebar__panel'), 280);
    await expect(panel.locator('.cinder-sidebar__title')).toHaveText('Interborough');
    await expect(panel.getByRole('button', { name: 'Close navigation' })).toBeVisible();
    await expect(panel.locator('.cinder-side-navigation-group__heading')).toHaveCount(0);
    for (const name of ['Work', 'Build', 'System']) {
      await expect(panel.getByRole('list', { name, exact: true })).toBeVisible();
      await expect(panel.getByText(name, { exact: true })).toHaveCount(0);
    }
    const rows = panel.locator('a.cinder-side-navigation-item');
    await expect(rows).toHaveCount(13);
    for (const row of await rows.all()) expect(await heightOf(row)).toBeGreaterThanOrEqual(44);
    await expect(panel.getByRole('link', { name: REVIEWS })).toContainText('2');
    await expect(
      panel.getByRole('link', { name: HEALTH }).locator('.cinder-status-dot'),
    ).toHaveAttribute('data-cinder-status', 'warning');
    await expect(panel.getByRole('link', { name: 'Home' })).toHaveAttribute('aria-current', 'page');
    await captureForDesignReview(page, { route: '/', state: 'drawer open', source: SOURCE });
    await checkA11y('phone drawer');

    // Navigating closes it, and the shell's own preference is untouched.
    await panel.getByRole('link', { name: 'Runs' }).click();
    await expect(page).toHaveURL(/\/runs$/);
    await expect(drawer(page)).toHaveCount(0);
    expect(
      await page.evaluate(() => window.localStorage.getItem('interborough-sidebar-collapsed')),
    ).toBeNull();
  });

  test('the drawer holds its rows at 44px in the dark scheme, with the badge and the dot (07k)', async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await open(page, '/', 375, 812, false);
    await page.getByRole('button', { name: 'Open navigation' }).click();
    const panel = drawer(page);
    await expect(panel).toBeVisible();
    for (const row of await panel.locator('a.cinder-side-navigation-item').all()) {
      expect(await heightOf(row)).toBeGreaterThanOrEqual(44);
    }
    await expect(panel.getByRole('link', { name: REVIEWS })).toContainText('2');
    await expect(
      panel.getByRole('link', { name: HEALTH }).locator('.cinder-status-dot'),
    ).toHaveAttribute('data-cinder-status', 'warning');
    await expect(panel.getByRole('link', { name: 'Home' })).toHaveAttribute('aria-current', 'page');
  });

  test('below a section root the bar shows a back button labelled with the parent (04f)', async ({
    page,
  }) => {
    await open(page, '/agents/tool-runner/memory', 375, 812, false);
    await expect(page).toHaveURL(/\/agents\/tool-runner\/memory$/);
    const trail = page.getByRole('banner').getByRole('navigation', { name: 'Breadcrumb' });
    const back = trail.getByRole('link', { name: /Back to/ });
    const heading = page.getByRole('main').getByRole('heading', { level: 1 });
    await expect(back).toBeVisible();
    await expect(back).toHaveAccessibleName('Back to Tool runner');
    await expect(heading).toBeVisible();
    await expect(heading).toHaveText('Tool runner');
    // The leaf truncates first (04f): the parent's label is cut only when the current page is cut
    // too, never while the current page still shows whole.
    const cut = (locator: Locator) =>
      locator.evaluate((element) => element.scrollWidth > element.clientWidth);
    if (await cut(back.locator('.cinder-breadcrumbs__back-label'))) {
      expect(await cut(trail.locator('[aria-current="page"]'))).toBe(true);
    }
    // The back chevron's ink starts on the page title's edge, and the link's box (its hit area)
    // inside the trail, which clips sideways (2026-11-28 design review).
    const edges = await heading.evaluate((title) => {
      const path = document.querySelector<SVGGraphicsElement>(
        'header .cinder-breadcrumbs__back-icon path',
      )!;
      const svg = path.ownerSVGElement!;
      const scale = svg.getBoundingClientRect().width / svg.viewBox.baseVal.width;
      const half = Number.parseFloat(getComputedStyle(path).strokeWidth) / 2;
      const range = document.createRange();
      range.selectNodeContents(title);
      return {
        ink: svg.getBoundingClientRect().left + (path.getBBox().x - half) * scale,
        title: range.getBoundingClientRect().left,
        link: document.querySelector('header .cinder-breadcrumbs__back')!.getBoundingClientRect()
          .left,
        trail: document.querySelector('header nav.cinder-breadcrumbs')!.getBoundingClientRect()
          .left,
      };
    });
    expect(Math.abs(edges.ink - edges.title)).toBeLessThanOrEqual(1);
    expect(edges.link).toBeGreaterThanOrEqual(edges.trail - 0.5);
    await captureForDesignReview(page, {
      route: '/agents/:agent/memory',
      state: 'back button',
      source: SOURCE,
    });
  });

  test('on a tablet the current page gives way before the ancestor does, so Runs is never cut to nothing (03l)', async ({
    page,
  }) => {
    // The run's page is named by its chat. The sample world's chat titles are short (rows 56k, 01l),
    // so this one's chat answers with the long title a request can carry, and the leaf is the
    // trail's longest.
    const longTitle = 'Please refund order 4471, it arrived damaged and the box was open';
    await rewriteBureauAnswer(page, 'bureau.contexts.get', (context) => ({
      ...context,
      title: longTitle,
    }));
    await open(page, '/runs', 768);
    // The run is the sample world's own refund, never the newest row: a specification before this
    // one may leave a run on the showcase host whose chat it has since deleted, and that run's page
    // reads 404s.
    const href = await page
      .getByRole('link', { name: 'Refund order 4471', exact: true })
      .getAttribute('href');
    await page.goto(href ?? '/runs');
    const trail = page.getByRole('banner').getByRole('navigation', { name: 'Breadcrumb' });
    const runs = trail.getByRole('link', { name: 'Runs' });
    await expect(runs).toBeVisible();
    // The leaf reads the run's identifier until the chat's title arrives, and the trail keys each
    // crumb by its label, so the leaf is a new element then: measure only once it holds the title,
    // or the read can land on the identifier's crumb as it is removed.
    const leaf = trail.locator('[aria-current="page"]');
    await expect(leaf).toHaveText(longTitle);
    expect(await runs.evaluate((link) => link.scrollWidth <= link.clientWidth)).toBe(true);
    // The leaf is the one that ends in an ellipsis, and it starts inside the trail.
    expect(await leaf.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
    const leafBox = await boxOf(leaf);
    const trailBox = await boxOf(trail);
    expect(leafBox.x).toBeGreaterThanOrEqual(trailBox.x);
  });

  test('an ancestor that cannot show its first word folds into a "…" menu (S18)', async ({
    page,
  }) => {
    await open(page, '/agents/demo:assistant/memory', 1280);
    await resizeAndSettle(page, { width: 320, height: 640 });
    const trail = page.getByRole('banner').getByRole('navigation', { name: 'Breadcrumb' });
    // No fragment such as "C ›" is left over: every visible crumb shows its whole word.
    for (const text of await trail.locator('a, [aria-current]').allInnerTexts()) {
      expect(text.trim().length).not.toBe(1);
    }
    await expectNoSidewaysScroll(page, 'breadcrumb at 320');
  });
});

test.describe('on a touch tablet', () => {
  test.use({ hasTouch: true, isMobile: true });

  test('opens the same readable drawer on a touch tablet (04c)', async ({ page }) => {
    await open(page, '/', 768, 1024);
    await expect(sidebar(page)).toHaveCount(0);
    await expect(page.getByRole('navigation', { name: 'Main tabs' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Open navigation' }).tap();
    await expectWidth(drawer(page).locator('.cinder-sidebar__panel'), 280);
    const views = drawer(page).getByRole('navigation', { name: 'Views' });
    await expect(views.getByRole('link', { name: REVIEWS })).toBeVisible();
    await expect(views.getByRole('link', { name: HEALTH })).toBeVisible();
    const runs = views.getByRole('link', { name: 'Runs' });
    await expect(runs.locator('.cinder-side-navigation-item__label')).toBeVisible();
    await captureForDesignReview(page, {
      route: '/',
      state: 'tablet touch drawer',
      source: SOURCE,
    });
    await runs.tap();
    await expect(page).toHaveURL(/\/runs$/);
    await expect(drawer(page)).toHaveCount(0);
  });
});

test.describe('at the limits', () => {
  test('320px is the floor: nothing scrolls sideways, in the shell or its drawer (05h)', async ({
    page,
  }) => {
    for (const path of ['/', '/runs', '/health']) {
      await open(page, path, 320, 640, false);
      await expectNoSidewaysScroll(page, `${path} at 320`);
    }
    await page.getByRole('button', { name: 'Open navigation' }).click();
    await expect(drawer(page)).toBeVisible();
    expect(await widthOf(drawer(page).locator('.cinder-sidebar__panel'))).toBeLessThanOrEqual(280);
    await captureForDesignReview(page, { route: '/', state: 'drawer open at 320', source: SOURCE });
  });

  for (const width of [320, 375]) {
    test(`the phone drawer reaches its last navigation item at ${width}px (05h)`, async ({
      page,
    }) => {
      await open(page, '/', width, 640, false);
      await page.getByRole('button', { name: 'Open navigation' }).click();
      const panel = drawer(page);
      await expect(panel).toBeVisible();
      const links = panel.locator('a.cinder-side-navigation-item');
      const last = links.last();
      await expect(links).toHaveCount(13);
      for (
        let index = 0;
        index < 16 && !(await last.evaluate((element) => element === document.activeElement));
        index += 1
      ) {
        await page.keyboard.press('Tab');
      }
      await expect(last).toBeFocused();
      await expect(last).toBeInViewport({ ratio: 1 });
      await captureForDesignReview(page, {
        route: '/',
        state: 'phone drawer last navigation item',
        source: SOURCE,
        ready: async () => {
          await last.scrollIntoViewIfNeeded();
        },
      });
    });
  }

  test('at 200% text nothing clips: the bar grows, its controls stay Button faces, the title keeps room (05i)', async ({
    page,
  }) => {
    await open(page, '/runs', 375, 812, false);
    await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
    await settleTransitions(page);
    const bar = page.getByRole('banner');
    const boxes = [];
    for (const name of [/^Search everything/, /^Notifications/, 'Quick settings']) {
      const control = bar.getByRole('button', { name });
      const box = await boxOf(control);
      expect(box.width).toBeGreaterThan(0);
      expect(box.height).toBeGreaterThan(0);
      boxes.push(box);
    }
    const barBox = await boxOf(bar);
    for (const box of boxes) {
      expect(box.y).toBeGreaterThanOrEqual(barBox.y);
      expect(box.y + box.height).toBeLessThanOrEqual(barBox.y + barBox.height);
    }
    // The icons do not grow with the text: larger text grows the words, and faces that doubled
    // left the title room for one letter.
    for (const box of boxes) {
      expect(box.width).toBeLessThanOrEqual(36);
      expect(box.height).toBeLessThanOrEqual(36);
    }
    // The trail still has room to name the page, whole.
    const trail = await boxOf(bar.getByRole('navigation', { name: 'Breadcrumb' }));
    expect(trail.width).toBeGreaterThan(40);
    const current = bar
      .getByRole('navigation', { name: 'Breadcrumb' })
      .locator('[aria-current="page"]');
    await expect(current).toHaveText('Runs');
    expect(
      await current.evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
      'the page title is not cut at 200% text',
    ).toBe(true);
    await expectNoSidewaysScroll(page, '200% text on a phone');
    await captureForDesignReview(page, { route: '/runs', state: '200% text', source: SOURCE });

    await page.getByRole('button', { name: 'Open navigation' }).click();
    const rows = drawer(page).locator('a.cinder-side-navigation-item');
    const first = await boxOf(rows.first());
    const second = await boxOf(rows.nth(1));
    // Rows grow with the text and never overlap.
    expect(first.y + first.height).toBeLessThanOrEqual(second.y + 1);
    await captureForDesignReview(page, {
      route: '/',
      state: 'drawer open at 200% text',
      source: SOURCE,
    });
  });
});

test.describe('the top bar’s popovers on the sample world', () => {
  // Relative times and the 24-hour windows read the browser's clock, so it is the sample "now" in
  // the viewer's zone whether or not a capture pins it.
  test.use({ timezoneId: SAMPLE_TIME_ZONE });
  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(SAMPLE_NOW);
  });

  test('the bell carries a dot, and its popover is titled with the unread count (03l, 02w, 02x)', async ({
    page,
    checkA11y,
  }) => {
    await open(page, '/', 1280);
    const bell = page.getByRole('banner').getByRole('button', { name: /^Notifications/ });
    await expect(bell).toHaveAccessibleName('Notifications: 3 unread');
    const dot = bell.locator('.weft-notification-bell__dot');
    await expect(dot).toBeVisible();
    expect(await widthOf(dot)).toBe(9);
    await expect(bell.locator('.weft-notification-bell__count')).toHaveCount(0);

    await bell.click();
    const panel = page.getByRole('dialog', { name: 'Notifications' });
    await expect(panel).toBeVisible();
    expect(await widthOf(panel)).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0);
    await expect(panel.getByRole('heading', { level: 2 })).toHaveText('Notifications 3 unread');
    await expect(panel.getByRole('button', { name: 'Mark all read' })).toBeVisible();
    // What the person's own hooks announced was cleared; nothing else is a raw event.
    await expect(panel.locator('[data-kind="notice"]')).toHaveCount(0);

    // What waits on the person comes first, newest first: the refund approval, then the question.
    const rows = panel.locator('.weft-notification-panel__item');
    // The bell lists what waits on the person, the failures and missed schedules, and the standing
    // rule: a chat that finished ("Assistant answered") is not an item.
    await expect(rows).toHaveCount(4);
    await expect(panel.getByText(/answered/i)).toHaveCount(0);
    await expect(rows.nth(0)).toContainText('Refund order 4471');
    await expect(rows.nth(0)).toContainText('Waiting for your approval from Tool runner');
    await expect(rows.nth(0).locator('.weft-notification-panel__item-time')).toHaveText('4 min');
    await expect(rows.nth(1)).toContainText('Which environment should the release go to?');
    await expect(rows.nth(1)).toContainText('Waiting for your answer from Request human input');
    await expect(rows.nth(1).locator('.weft-notification-panel__item-time')).toHaveText('1 h');
    for (const index of [0, 1]) {
      await expect(rows.nth(index)).toHaveAttribute('data-read', 'false');
      await expect(rows.nth(index).getByRole('img', { name: 'Unread' })).toBeVisible();
    }

    // Then the schedule that missed runs, at the time its newest miss was due.
    const missed = rows.nth(2);
    await expect(missed).toHaveAttribute('data-kind', 'missed');
    await expect(missed).toContainText('Daily summary missed its 3:00\u00a0AM run');
    await expect(missed).toContainText('4 missed since Oct 30 for Assistant');
    await expect(missed.locator('.weft-notification-panel__item-time')).toHaveText('7 h');

    // The storage rule that is firing is listed read and does not count.
    const storage = rows.nth(3);
    await expect(storage).toHaveAttribute('data-kind', 'alert');
    await expect(storage).toContainText('Storage passed its warning level');
    await expect(storage).toContainText('1.6 GB used');
    await expect(storage).toHaveAttribute('data-read', 'true');
    await expect(storage.locator('.weft-notification-panel__item-time')).toHaveText('1 h');

    // The footer: the bell’s settings, and Hooks for email or webhooks.
    const links = panel.getByRole('navigation', { name: 'Where notifications are set up' });
    await expect(links.getByRole('link', { name: /Notification settings/ })).toHaveAttribute(
      'href',
      '/settings',
    );
    await expect(links.getByRole('link', { name: /set up a hook/ })).toHaveAttribute(
      'href',
      '/hooks',
    );
    await captureForDesignReview(page, {
      route: '/',
      state: 'notifications open',
      source: SOURCE,
    });
    await checkA11y('the notifications popover');
  });

  test('quick settings is the sliders icon: Theme, Sidebar and All settings, and no density (02y)', async ({
    page,
    checkA11y,
  }) => {
    await open(page, '/', 1280);
    const button = page.getByRole('banner').getByRole('button', { name: 'Quick settings' });
    await expect(button.locator('svg.lucide-sliders-horizontal')).toBeVisible();
    await button.click();

    const panel = page.getByRole('dialog', { name: 'Quick settings' });
    await expect(panel).toBeVisible();
    expect(await widthOf(panel)).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0);
    await expect(panel.getByRole('heading', { name: 'Quick settings' })).toBeVisible();
    await expect(
      panel.getByRole('radiogroup', { name: 'Color theme' }).getByRole('radio'),
    ).toHaveCount(3);
    for (const name of ['Light', 'System', 'Dark']) {
      await expect(panel.getByRole('radio', { name })).toBeVisible();
    }
    await expect(panel.getByRole('radiogroup', { name: 'Sidebar' }).getByRole('radio')).toHaveText([
      'Expanded',
      'Collapsed',
    ]);
    await expect(panel.getByText(/density|comfortable|compact/i)).toHaveCount(0);
    const all = panel.getByRole('link', { name: 'All settings' });
    await expect(all.locator('svg.lucide-chevron-right')).toBeVisible();
    await captureForDesignReview(page, {
      route: '/',
      state: 'quick settings open',
      source: SOURCE,
    });
    await checkA11y('the quick settings popover');

    await all.click();
    await expect(page).toHaveURL(/\/settings$/);
  });

  test('the Sidebar choice folds the sidebar at 1200px and wider, and survives a reload (02y, 04b)', async ({
    page,
  }) => {
    await open(page, '/', 1280);
    await page.getByRole('banner').getByRole('button', { name: 'Quick settings' }).click();
    const panel = page.getByRole('dialog', { name: 'Quick settings' });
    await expect(panel.getByRole('radio', { name: 'Expanded' })).toBeChecked();

    await panel.getByRole('radio', { name: 'Collapsed' }).click();
    await expectWidth(sidebar(page), 56);
    await page.reload();
    await expectWidth(sidebar(page), 56);

    await page.getByRole('banner').getByRole('button', { name: 'Quick settings' }).click();
    await page
      .getByRole('dialog', { name: 'Quick settings' })
      .getByRole('radio', { name: 'Expanded' })
      .click();
    await expectWidth(sidebar(page), 190);
  });

  test('both popovers open as bottom sheets under 640px and fit the screen (05d)', async ({
    page,
  }) => {
    await open(page, '/', 375, 812, false);
    for (const [name, state] of [
      [/^Notifications/, 'notifications open'],
      ['Quick settings', 'quick settings open'],
    ] as const) {
      await page.getByRole('banner').getByRole('button', { name }).click();
      const dialog = page.getByRole('dialog').last();
      await expect(dialog).toBeVisible();
      const box = await boxOf(dialog);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(375);
      await expectNoSidewaysScroll(page, 'a popover on a phone');
      await captureForDesignReview(page, { route: '/', state, source: SOURCE });
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
    }
  });

  // Last in this describe: Mark all read tells the Bureau, which then holds the showcase host's
  // notifications as read for the rest of the run, and the specifications before it (and their
  // captures) read them as the sample world leaves them. Another specification that reads the
  // bell's unread state on the showcase host must not run after this one.
  test('Mark all read clears the dot and keeps the rows (02w)', async ({ page }) => {
    await open(page, '/', 1280);
    const bell = page.getByRole('banner').getByRole('button', { name: /^Notifications/ });
    await bell.click();
    const panel = page.getByRole('dialog', { name: 'Notifications' });
    const rows = panel.locator('.weft-notification-panel__item');
    const before = await rows.count();

    await panel.getByRole('button', { name: 'Mark all read' }).click();

    await expect(rows.locator('[role="img"]')).toHaveCount(0);
    await expect(rows).toHaveCount(before);
    await expect(panel.getByRole('heading', { level: 2 })).toHaveText('Notifications');
    await expect(page.getByRole('banner').locator('.weft-notification-bell__dot')).toHaveCount(0);
  });
});

test.describe('on a touch phone the top bar controls reach 44px through hit areas (COR-2445)', () => {
  test.use({ hasTouch: true, isMobile: true });

  test('each control has a 44px hit area that takes no layout space', async ({ page }) => {
    await open(page, '/', 375, 812, false);
    // One read of each control's `::before` hit area. Neighbours' hit areas may overlap invisibly.
    const controls = await page.evaluate(() =>
      [...document.querySelectorAll('header.weft-shell-topbar button')]
        .filter((button) => button.getBoundingClientRect().width > 0)
        .map((button) => {
          const hit = getComputedStyle(button, '::before');
          return {
            name: button.getAttribute('aria-label') ?? button.textContent?.trim(),
            hitWidth: Number.parseFloat(hit.width),
            hitHeight: Number.parseFloat(hit.height),
          };
        }),
    );
    expect(controls.length).toBeGreaterThanOrEqual(4);
    for (const control of controls) {
      expect(control.hitWidth, `${control.name} hit width`).toBeGreaterThanOrEqual(44);
      expect(control.hitHeight, `${control.name} hit height`).toBeGreaterThanOrEqual(44);
    }
  });

  // A hit area read from styles can be clipped by the control's own `overflow`: the search
  // trigger's was, so a tap just above or below its glyph landed on the bar. This asks the
  // browser what a tap reaches, 18px above and below each face's centre (inside the 44px area,
  // outside the 32px face), in one pass.
  test('a tap just above or below each face still reaches its control', async ({ page }) => {
    await open(page, '/', 375, 812, false);
    const reached = await page.evaluate(() =>
      [...document.querySelectorAll('header.weft-shell-topbar button')]
        .filter((button) => button.getBoundingClientRect().width > 0)
        .map((button) => {
          const box = button.getBoundingClientRect();
          const x = box.left + box.width / 2;
          const y = box.top + box.height / 2;
          const at = (offset: number) => {
            const target = document.elementFromPoint(x, y + offset);
            return target !== null && (target === button || button.contains(target));
          };
          return {
            name: button.getAttribute('aria-label') ?? button.textContent?.trim(),
            faceHeight: box.height,
            above: at(-18),
            below: at(18),
          };
        }),
    );
    expect(reached.length).toBeGreaterThanOrEqual(4);
    for (const control of reached) {
      expect(control.faceHeight, `${control.name} face`).toBeLessThanOrEqual(36);
      expect(control.above, `${control.name} tap above the face`).toBe(true);
      expect(control.below, `${control.name} tap below the face`).toBe(true);
    }
  });

  // On a touch tablet the search control is the wide field, which clips its label sideways. It
  // must not clip its own hit area: a tap just above or below the field still reaches it.
  test('on a touch tablet a tap just above or below the search field still reaches it', async ({
    page,
  }) => {
    await open(page, '/', 768, 1024);
    const field = page.getByRole('banner').getByRole('button', { name: /^Search everything/ });
    await expect(field).toBeVisible();
    const reached = await field.evaluate((button) => {
      const box = button.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      const reach = (box.height < 44 ? (44 - box.height) / 2 - 1 : 0) + box.height / 2;
      const at = (offset: number) => {
        const target = document.elementFromPoint(x, y + offset);
        return target !== null && (target === button || button.contains(target));
      };
      return { height: box.height, above: at(-reach), below: at(reach) };
    });
    expect(reached.above, 'tap above the field').toBe(true);
    expect(reached.below, 'tap below the field').toBe(true);
  });
});
