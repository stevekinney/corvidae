/// <reference lib="dom" />
/** COR-2403: compact ToolCallRail faces keep their real targets without stealing adjacent rows. */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Browser, type Page } from '@playwright/test';

async function open(page: Page): Promise<void> {
  await page.goto(fixtureRoute('tool-call-rail'), { waitUntil: 'load' });
  await page.getByTestId('tool-call-rail-targets').waitFor();
}

async function coarsePage(browser: Browser): Promise<{ page: Page; close: () => Promise<void> }> {
  const context = await browser.newContext({
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 1,
    viewport: { width: 320, height: 640 },
  });
  return { page: await context.newPage(), close: () => context.close() };
}

test('the desktop summary has a 24px target without reaching its first row', async ({ page }) => {
  await resizeAndSettle(page, { width: 1280, height: 900 });
  await open(page);
  const summary = page.locator('button.cinder-tool-call-rail__summary');
  const firstRow = page.locator('[data-cinder-tool-call-row="linked"]');
  const [summaryBox, firstRowBox] = await Promise.all([
    summary.boundingBox(),
    firstRow.boundingBox(),
  ]);
  expect(summaryBox?.height).toBeLessThanOrEqual(24);
  expect((firstRowBox?.y ?? 0) - (summaryBox?.y ?? 0) - (summaryBox?.height ?? 0)).toBeGreaterThan(
    2,
  );
  await page.mouse.click(
    (summaryBox?.x ?? 0) + 4,
    (summaryBox?.y ?? 0) + (summaryBox?.height ?? 0) + 1,
  );
  await expect(summary).toHaveAttribute('aria-expanded', 'false');
});

test('a rail’s rows share one input edge and one result edge, and the result keeps the spare room (COR-2725)', async ({
  page,
}) => {
  await resizeAndSettle(page, { width: 1280, height: 900 });
  await open(page);
  const rail = page.getByTestId('tool-call-rail-columns');
  const read = await rail.evaluate((element) => {
    const rows = [...element.querySelectorAll('.cinder-tool-call-rail__row')];
    const left = (row: Element, selector: string) =>
      row.querySelector(selector)?.getBoundingClientRect().left ?? Number.NaN;
    return {
      inputs: rows.map((row) => left(row, '.cinder-tool-call-rail__input')),
      results: rows.map((row) => left(row, '.cinder-tool-call-rail__result')),
      inputWidth:
        rows[0]?.querySelector('.cinder-tool-call-rail__input')?.getBoundingClientRect().width ?? 0,
      rem: Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
    };
  });
  expect(read.inputs).toHaveLength(2);
  expect(Math.abs((read.inputs[0] ?? 0) - (read.inputs[1] ?? 1))).toBeLessThan(0.5);
  expect(Math.abs((read.results[0] ?? 0) - (read.results[1] ?? 1))).toBeLessThan(0.5);
  // The widest input here is "ORDER-4471": the column is as wide as that, under its 7.25rem cap.
  expect(read.inputWidth).toBeLessThan(7.25 * read.rem);
});

test('a name the row cuts off keeps a tooltip with all of it, and a name shown whole has none (COR-2725)', async ({
  page,
}) => {
  await resizeAndSettle(page, { width: 1280, height: 900 });
  await open(page);
  const cut = page.locator('[data-cinder-tool-call-row="columns-cut"]');
  const whole = page.locator('[data-cinder-tool-call-row="columns-whole"]');
  await expect(cut.locator('.cinder-tool-call-rail__name-text')).toHaveText(
    'Request human input for approval',
  );
  const tooltipOf = async (row: typeof cut) =>
    row.evaluate((element) => {
      const id = element.getAttribute('aria-describedby');
      return id === null ? null : (document.getElementById(id)?.textContent ?? null);
    });
  await expect.poll(() => tooltipOf(cut)).toBe('Request human input for approval');
  expect(await tooltipOf(whole)).toBeNull();
});

test('a rail whose only call is waiting reads that call’s badged name in full (COR-2725)', async ({
  page,
}) => {
  await resizeAndSettle(page, { width: 1280, height: 900 });
  await open(page);
  const name = page
    .getByTestId('tool-call-rail-waiting-only')
    .locator('.cinder-tool-call-rail__name-text');
  await expect(name).toHaveText('Issue refund');
  await expect
    .poll(() => name.evaluate((element) => element.scrollWidth - element.clientWidth))
    .toBeLessThanOrEqual(0);
});

test('a rail whose only call is no longer waiting reads its badged name in full (COR-2725)', async ({
  page,
}) => {
  await resizeAndSettle(page, { width: 1280, height: 900 });
  await open(page);
  const name = page
    .getByTestId('tool-call-rail-expired-only')
    .locator('.cinder-tool-call-rail__name-text');
  await expect(name).toHaveText('Discover agents');
  await expect
    .poll(() => name.evaluate((element) => element.scrollWidth - element.clientWidth))
    .toBeLessThanOrEqual(0);
});

test('coarse two-line rows stay compact and retain adjacent and linked ownership', async ({
  browser,
}) => {
  const { page, close } = await coarsePage(browser);
  try {
    await open(page);
    const waiting = page.locator('[data-cinder-tool-call-row="waiting"]');
    const adjacent = page.locator('[data-cinder-tool-call-row="adjacent"]');
    const waitingBox = await waiting.boundingBox();
    expect(waitingBox?.height).toBeGreaterThanOrEqual(44);
    expect(waitingBox?.height).toBeLessThanOrEqual(48);
    await expect(waiting).toHaveText(/Issue refund.*Waiting on you/);
    await adjacent.click({ position: { x: 8, y: 22 } });
    await expect(adjacent).toHaveAttribute('aria-pressed', 'true');
    await expect(waiting).toHaveAttribute('aria-pressed', 'false');
    await page.locator('.cinder-tool-call-rail__result-link').click();
    await expect(page).toHaveURL(/#linked-result$/);
  } finally {
    await close();
  }
});
