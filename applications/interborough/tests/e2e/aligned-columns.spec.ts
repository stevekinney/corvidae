/**
 * Things that must share an edge or a line, on the sample world: a reader sees a few pixels between
 * two of them as a mistake, and no unit test lays anything out. Each case is one a review found.
 */
import type { Locator, Page } from '@playwright/test';

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { SAMPLE_NOW, SAMPLE_TIME_ZONE } from '~/fixtures/sample-now.ts';
import { readSampleWorldRecords } from '~/fixtures/sample-world-records.ts';
import { E2E_SHOWCASE_URL } from './e2e-constants.ts';
import { expect, test } from './fixtures.ts';
import { readBoxes } from './read-boxes.ts';
import { openHowItRan } from './workflow-support.ts';

test.use({ baseURL: E2E_SHOWCASE_URL, timezoneId: SAMPLE_TIME_ZONE });

const DESKTOP = { width: 1280, height: 900 } as const;
const PHONE = { width: 375, height: 812 } as const;

/** The start edge of every element `locator` finds, read from one layout. */
async function startEdges(locator: Locator): Promise<number[]> {
  await expect(locator.first()).toBeVisible();
  return locator.evaluateAll((elements) =>
    elements.map((element) => Math.round(element.getBoundingClientRect().x)),
  );
}

async function open(page: Page, path: string, viewport: { width: number; height: number }) {
  await resizeAndSettle(page, viewport);
  await page.goto(path);
}

for (const viewport of [DESKTOP, PHONE]) {
  const at = `at ${String(viewport.width)} pixels`;

  test(`a run's step names start on one line, whatever their status ${at}`, async ({ page }) => {
    const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
    await open(page, `/runs/${encodeURIComponent(world.runs.failed)}`, viewport);
    const how = await openHowItRan(page);
    const edges = await startEdges(how.locator('.ib-step-row__name'));
    expect(edges.length).toBeGreaterThan(1);
    expect(new Set(edges).size).toBe(1);
  });

  test(`Start again sits beside Edit while a model provider is missing ${at}`, async ({ page }) => {
    const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
    await open(page, `/goals/${encodeURIComponent(world.goals.summarizeRefunds)}`, viewport);
    const actions = page.getByTestId('goal-actions');
    const { edit, again } = await readBoxes(page, {
      edit: actions.getByRole('link', { name: 'Edit' }),
      again: actions.getByRole('link', { name: 'Start again' }),
    });
    expect(again.x - (edit.x + edit.width)).toBeLessThanOrEqual(16);
  });

  test(`a schedule's runs start at their heading's edge, and its missed runs under the band's title ${at}`, async ({
    page,
    context,
  }) => {
    // On the sample world's day, or its upcoming runs are past and say nothing of how far off they are.
    await context.clock.setFixedTime(SAMPLE_NOW);
    const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
    await open(page, `/schedules/${encodeURIComponent(world.schedules.dailySummary)}`, viewport);
    const runs = page.getByTestId('schedule-runs');
    const showEach = runs.locator('summary').filter({ hasText: 'Show each' });
    await expect(showEach.locator('xpath=..')).toHaveJSProperty('open', false);
    await showEach.click();
    await expect(showEach.locator('xpath=..')).toHaveJSProperty('open', true);
    const misses = page.getByTestId('schedule-misses');
    await expect(misses).toBeVisible();
    // The heading, every row's own date, the Now pill and the band's tint.
    const heading = page.getByRole('heading', { level: 2, name: 'Runs' });
    const rows = runs.locator(
      [
        '> li > .cinder-timeline-item__event time',
        '> li > .cinder-timeline-item__run time',
        '.cinder-timeline-item__now-label',
        '.cinder-stacked-list-item__band-surface',
      ].join(', '),
    );
    const edges = [...(await startEdges(heading)), ...(await startEdges(rows))];
    expect(edges.length).toBe(7);
    expect(Math.max(...edges) - Math.min(...edges)).toBeLessThanOrEqual(1);
    const inside = [
      ...(await startEdges(runs.locator('.cinder-stacked-list-item__band-title'))),
      ...(await startEdges(misses.locator('time'))),
    ];
    expect(inside.length).toBe(5);
    expect(Math.max(...inside) - Math.min(...inside)).toBeLessThanOrEqual(1);
    if (viewport === PHONE) return;
    // Beside the dates, how far off each run is and how each one ended share a line too.
    const beside = await startEdges(
      runs.locator(
        [
          '> li > .cinder-timeline-item__event .cinder-timeline-item__title',
          '> li > .cinder-timeline-item__run .cinder-status-dot',
        ].join(', '),
      ),
    );
    expect(beside.length).toBe(4);
    expect(Math.max(...beside) - Math.min(...beside)).toBeLessThanOrEqual(1);
  });
}

test('a long Run ID keeps its copy button beside it', async ({ page }) => {
  const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
  await open(page, `/runs/${encodeURIComponent(world.runs.canceled)}`, DESKTOP);
  const group = page.locator('.cinder-description-list__identifier-group').first();
  const { value, button } = await readBoxes(page, {
    value: group.locator('code'),
    button: group.getByRole('button', { name: 'Copy Run ID' }),
  });
  expect(button.x).toBeGreaterThanOrEqual(value.x + value.width);
  expect(button.y + button.height / 2).toBeLessThan(value.y + value.height);
  // Neither runs out of the row.
  expect(
    await group.evaluate((element) => element.scrollWidth - element.clientWidth),
  ).toBeLessThanOrEqual(0);
});

test('a retention choice and the days under it share both edges', async ({ page }) => {
  await open(page, '/settings/data-and-retention', DESKTOP);
  const field = page.locator('.ib-retention-field[data-choice="after"]').first();
  const { choice, days } = await readBoxes(page, {
    choice: field.locator('.cinder-segmented-control').first(),
    days: field.locator('.cinder-input-group').first(),
  });
  expect(Math.abs(choice.x - days.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(choice.x + choice.width - (days.x + days.width))).toBeLessThanOrEqual(1);
});

test('a goal’s attempts start where its page does on a phone', async ({ page }) => {
  const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
  await open(page, `/goals/${encodeURIComponent(world.goals.summarizeRefunds)}`, PHONE);
  const { heading, title } = await readBoxes(page, {
    heading: page.getByTestId('goal-attempts-heading'),
    title: page
      .locator('li[data-attempt]')
      .first()
      .getByText(/^Attempt \d/)
      .first(),
  });
  expect(Math.abs(title.x - heading.x)).toBeLessThanOrEqual(1);
});

test('an agent whose only hook is off lists it at the edge of the page', async ({ page }) => {
  await open(page, '/agents/tool-runner/hooks', DESKTOP);
  const { line, title } = await readBoxes(page, {
    line: page.locator('.ib-agent-hooks__line'),
    title: page.locator('li[data-hook]').getByText('Refund audit', { exact: true }).first(),
  });
  expect(Math.abs(title.x - line.x)).toBeLessThanOrEqual(16);
});

test('a sidebar name too long for its row ends in an ellipsis', async ({ page }) => {
  await open(page, '/', DESKTOP);
  const label = page.locator('.cinder-side-navigation-item__label').first();
  await expect(label).toBeVisible();
  // `text-overflow` draws nothing on a flex box, which cuts the name mid-letter.
  expect(
    await label.evaluate((element) => {
      const { display, textOverflow } = getComputedStyle(element);
      return { display, textOverflow };
    }),
  ).toEqual({ display: 'block', textOverflow: 'ellipsis' });
});

test('a phone never shows the wide Settings list a server draws', async ({ browser }) => {
  const context = await browser.newContext({
    baseURL: E2E_SHOWCASE_URL,
    viewport: PHONE,
    javaScriptEnabled: false,
  });
  const page = await context.newPage();
  await page.goto('/settings/api-keys');
  await expect(page.locator('.weft-settings')).toHaveCount(1);
  await expect(page.locator('.weft-settings-nav')).toBeHidden();
  await context.close();
});
