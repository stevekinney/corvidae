/**
 * One visual system (COR-1647): the shell's outlet is the one place that pads a page, each view
 * says how dense and how wide it is, a chat does not spend its height on chrome, and the agent
 * form fits its fields above the fold. Every measure is a bounding box or a computed style on the
 * real page against the real host, at the two widths the application is built for.
 */
import type { Page } from '@playwright/test';

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { routes } from '~/src/application/routes.ts';
import { pageWidth, VIEW_NAMES } from '~/src/application/views.ts';
import { approveThroughMount, conversation, newThreadId, runToEnd } from './chat-support.ts';
import { E2E_BUREAU_URL } from './e2e-constants.ts';
import { expandToolCalls } from './expand-tool-calls.ts';
import { expect, test } from './fixtures.ts';
import { readBoxes } from './read-boxes.ts';

/** A chat is a transcript of one user message, tool calls, and one reply: nothing needs more. */
const TRANSCRIPT_HEIGHT = 400;
const DESKTOP = { width: 1280, height: 812 } as const;

/** The page roots in the outlet: its children, looking through the view frame (`display: contents`). */
async function pageRootPaddings(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const outlet = document.querySelector('main.weft-shell-outlet');
    if (outlet === null) return ['no outlet'];
    const roots: Element[] = [];
    const visit = (element: Element) => {
      for (const child of Array.from(element.children)) {
        if (getComputedStyle(child).display === 'contents') visit(child);
        else roots.push(child);
      }
    };
    visit(outlet);
    return roots
      .filter((root) => root.tagName !== 'DIALOG' && root.getAttribute('role') !== 'status')
      .map((root) => {
        const style = getComputedStyle(root);
        return `${root.tagName.toLowerCase()}.${root.className.split(' ')[0]} ${style.paddingTop} ${style.paddingRight} ${style.paddingBottom} ${style.paddingLeft}`;
      });
  });
}

const PAGES = [
  '/chats',
  '/agents',
  '/agents/new',
  '/capabilities',
  '/workflows',
  '/runs',
  '/schedules',
  '/reviews',
  '/health/workers',
  '/health/storage',
  '/settings/api-reference',
  '/health/audit',
  '/settings',
  '/goals',
  '/health',
] as const;

test.describe('the outlet pads a page and nothing else does', () => {
  for (const path of PAGES) {
    test(`${path} has no padding of its own at the top of the page`, async ({ page, request }) => {
      // A host with no chat a person started opens /chats on its welcome, which the view frame
      // draws (COR-1645). The page under test is the list, so there is a chat to list.
      if (path === '/chats') {
        await runToEnd(request, 'demo:echo', newThreadId('visual-system-list'), 'Hello echo');
      }
      await resizeAndSettle(page, DESKTOP);
      await page.goto(path);
      await expect(page.locator('[data-view]').first()).not.toHaveAttribute(
        'data-state',
        'loading',
      );
      const roots = await pageRootPaddings(page);
      expect(roots.length).toBeGreaterThan(0);
      for (const root of roots) {
        expect(root, `${path}: ${root}`).toMatch(/ 0px 0px 0px 0px$/);
      }
    });
  }

  test('the outlet pads 16px above, 24px at the sides on a table page, and less on a phone', async ({
    page,
  }) => {
    await resizeAndSettle(page, DESKTOP);
    await page.goto('/health/workers');
    const outlet = page.locator('main.weft-shell-outlet');
    await expect(outlet).toHaveAttribute('data-width', 'full');
    await expect(outlet).toHaveCSS('padding-top', '16px');
    await expect(outlet).toHaveCSS('padding-left', '24px');
    await expect(outlet).toHaveCSS('padding-right', '24px');
    await resizeAndSettle(page, { width: 375, height: 812 });
    await expect(outlet).toHaveCSS('padding-top', '12px');
    await expect(outlet).toHaveCSS('padding-left', '16px');
    await expect(outlet).toHaveCSS('padding-right', '16px');
  });
});

test.describe('the first-use chat screen on a fresh host', () => {
  // The second host holds nothing a person did, so /chats has no chats (`24-chat-sessions.spec.ts`).
  test.use({ baseURL: E2E_BUREAU_URL });

  test('adds no padding of its own inside the outlet, which pads the page', async ({ page }) => {
    await resizeAndSettle(page, DESKTOP);
    await page.goto('/chats');
    // The frame is ready: with no chats there is no list pane, and one empty state ("No chats
    // yet") is the page (COR-2438, criterion 21a), never two side by side.
    await expect(page.locator('[data-view="chat"]')).toHaveAttribute('data-state', 'ready');
    const outlet = page.locator('main.weft-shell-outlet');
    await expect(outlet.getByRole('heading', { name: 'No chats yet' })).toHaveCount(1);
    await expect(outlet.getByRole('heading', { name: 'No chats yet' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Chats' })).toHaveCount(0);

    // The outlet's padding is the only one: the chat screen's roots add none of their own.
    const roots = await pageRootPaddings(page);
    expect(roots.length).toBeGreaterThan(0);
    for (const root of roots) {
      expect(root, `/chats (first use): ${root}`).toMatch(/ 0px 0px 0px 0px$/);
    }
  });
});

test.describe('each route says what kind of page it is, and every page has one density', () => {
  test('the outlet carries the width of the route’s kind and no density', async ({ page }) => {
    await resizeAndSettle(page, DESKTOP);
    const paths: Partial<Record<(typeof VIEW_NAMES)[number], string>> = {
      agents: '/agents',
      capabilities: '/capabilities',
      runs: '/runs',
      reviews: '/reviews',
      audit: '/health/audit',
      health: '/health',
    };
    for (const path of Object.values(paths)) {
      await page.goto(path);
      const outlet = page.locator('main.weft-shell-outlet');
      const route = routes.find((candidate) => candidate.pattern === path);
      await expect(outlet).not.toHaveAttribute('data-density', /.*/);
      await expect(outlet).toHaveAttribute('data-width', pageWidth(route?.kind ?? 'reading'));
    }
  });

  test('the outlet uses the reading, full, and list widths for the corresponding page kinds', async ({
    page,
  }) => {
    await resizeAndSettle(page, DESKTOP);
    // The new-workflow builder is a form, which keeps the reading width: the outlet pads its content
    // into the column, so the column is the outlet's width less its padding.
    await page.goto('/workflows/new');
    const outlet = page.locator('main.weft-shell-outlet');
    await expect(outlet).toHaveAttribute('data-width', 'reading');
    await expect(outlet.getByRole('heading', { level: 1 })).toBeVisible();
    const column = await outlet.evaluate((element) => {
      const style = getComputedStyle(element);
      return (
        element.clientWidth -
        Number.parseFloat(style.paddingLeft) -
        Number.parseFloat(style.paddingRight)
      );
    });
    expect(column).toBeLessThanOrEqual(720);
    expect(column).toBeGreaterThanOrEqual(700);
    // Settings is a full-width page whose section navigation sits beside one reading column of at
    // most 46rem (design rows 05f and 47a), which the page header and the content share.
    await page.goto('/settings');
    await expect(page.locator('[data-view="settings"]')).toHaveAttribute('data-state', 'ready');
    await expect(outlet).toHaveAttribute('data-width', 'full');
    const settingsColumn = await page
      .locator('.weft-settings__title-area')
      .evaluate((element) => element.getBoundingClientRect().width);
    expect(settingsColumn).toBeLessThanOrEqual(46 * 16);
    expect(settingsColumn).toBeGreaterThanOrEqual(700);
    await page.goto('/runs');
    await expect(outlet).toHaveAttribute('data-width', 'list');
    const runsList = page.locator('[data-page="runs"]');
    await expect(runsList).toBeVisible();
    // Runs uses the 60rem list measure below 90rem and shares the wider Checks cap above it.
    for (const [width, expected] of [
      [1280, 960],
      [1920, 1152],
    ] as const) {
      await resizeAndSettle(page, { ...DESKTOP, width });
      const listWidth = await runsList.evaluate((element) => element.getBoundingClientRect().width);
      expect(listWidth).toBe(expected);
    }
    // A form column starts where a list does, at the outlet's leading gutter, never centred: the
    // empty space is on the right. Each offset is read in one evaluation on its own page.
    const offsetFromGutter = (element: Element): number => {
      const outlet = element.closest('.weft-shell-outlet');
      if (outlet === null) return Number.NaN;
      const gutter = Number.parseFloat(getComputedStyle(outlet).paddingInlineStart);
      return element.getBoundingClientRect().left - outlet.getBoundingClientRect().left - gutter;
    };
    for (const width of [1280, 1920] as const) {
      await resizeAndSettle(page, { ...DESKTOP, width });
      await page.goto('/runs');
      await expect(runsList).toBeVisible();
      expect(Math.abs(await runsList.evaluate(offsetFromGutter)), `list at ${width}`).toBeLessThan(
        1,
      );
      await page.goto('/schedules/new');
      const formColumn = page.locator('[data-page="schedule-new"]');
      await expect(formColumn).toBeVisible();
      expect(
        Math.abs(await formColumn.evaluate(offsetFromGutter)),
        `form at ${width}`,
      ).toBeLessThan(1);
    }
  });

  test('every page reads the same row height, the comfortable one', async ({ page }) => {
    await resizeAndSettle(page, DESKTOP);
    const heights: string[] = [];
    for (const path of ['/runs', '/agents', '/health']) {
      await page.goto(path);
      const height = await page
        .locator('main.weft-shell-outlet')
        .evaluate((outlet) =>
          getComputedStyle(outlet).getPropertyValue('--cinder-density-row-height'),
        );
      heights.push(height.trim());
    }
    expect(heights).toEqual(['3.5rem', '3.5rem', '3.5rem']);
  });
});

test.describe('a chat', () => {
  test('with one message, its tool calls, and one reply fits in 400px of transcript at 1280', async ({
    page,
    request,
  }) => {
    const threadId = newThreadId('visual-system');
    const stream = await runToEnd(request, 'demo:tool-runner', threadId, 'Refund order-1001');
    await approveThroughMount(request, threadId, stream);
    await resizeAndSettle(page, DESKTOP);
    await page.goto(`/chats/${threadId}`);
    await expect(
      conversation(page).getByText(
        'The refund for order order-1001 is pending with the processor.',
      ),
    ).toBeVisible();
    // The tool calls are steps of one group, the tallest the transcript gets.
    await expandToolCalls(page);
    await expect(page.locator('.chat-tool-call-row').first()).toBeVisible();

    const timeline = page.locator('.chat-timeline');
    const messages = timeline.locator('.chat-message-wrapper');
    const { first, last } = await readBoxes(page, {
      first: timeline.locator('> *').first(),
      last: messages.last(),
    });
    expect(last.y + last.height - first.y).toBeLessThanOrEqual(TRANSCRIPT_HEIGHT);
  });
});

test.describe('the agent form', () => {
  test('fits its fields above the fold at 1280 by 812, with the instructions visible', async ({
    page,
  }) => {
    await resizeAndSettle(page, DESKTOP);
    await page.goto('/agents/new');
    // A new agent's ID follows its name as a line with Change (S7), not a field of its own until
    // Change is pressed, so the line is what has to fit.
    for (const field of [
      page.locator('#agent-name'),
      page.getByTestId('agent-identifier'),
      page.locator('#agent-description'),
      page.locator('#agent-model'),
    ]) {
      await expect(field).toBeVisible();
      const box = await field.boundingBox();
      expect(box, String(field)).not.toBeNull();
      expect((box?.y ?? 0) + (box?.height ?? 0), String(field)).toBeLessThanOrEqual(DESKTOP.height);
    }
    const instructions = page.locator('#agent-instructions');
    await expect(instructions).toBeInViewport({ ratio: 1 });
  });
});
