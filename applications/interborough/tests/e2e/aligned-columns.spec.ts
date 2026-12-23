/**
 * Things that must share an edge or a line, on the sample world: a reader sees a few pixels between
 * two of them as a mistake, and no unit test lays anything out. Each case is one a review found.
 */
import type { Locator, Page } from '@playwright/test';

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { SAMPLE_TIME_ZONE } from '~/fixtures/sample-now.ts';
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

  test(`a schedule's markers sit on their dates ${at}`, async ({ page }) => {
    const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
    await open(page, `/schedules/${encodeURIComponent(world.schedules.dailySummary)}`, viewport);
    const rows = page.getByTestId('schedule-runs').locator('.cinder-timeline-item__event');
    await expect(rows.first()).toBeVisible();
    const offsets = await rows.evaluateAll((elements) =>
      elements.map((element) => {
        const middle = (part: Element): number => {
          const box = part.getBoundingClientRect();
          return box.y + box.height / 2;
        };
        const marker = element.querySelector('.cinder-timeline-item__marker')!;
        return Math.abs(middle(marker) - middle(element.querySelector('time')!));
      }),
    );
    for (const offset of offsets) expect(offset).toBeLessThanOrEqual(1.5);
  });

  test(`the runs a schedule missed line up with its other runs ${at}`, async ({ page }) => {
    const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
    await open(page, `/schedules/${encodeURIComponent(world.schedules.dailySummary)}`, viewport);
    const runs = page.getByTestId('schedule-runs');
    await runs.getByRole('button', { name: /Show each/ }).click();
    const misses = page.getByTestId('schedule-misses');
    await expect(misses).toBeVisible();
    // Every row's own date; the Now line's time sits at the end of its row.
    const dates = runs.locator(
      '.cinder-timeline-item__header time, .cinder-timeline-item__run time',
    );
    const edges = await startEdges(dates);
    expect(new Set(edges).size).toBe(1);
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

test('Settings draws its navigation once, where it stays when a restart is waiting', async ({
  page,
}) => {
  await resizeAndSettle(page, DESKTOP);
  await page.addInitScript(() => {
    const seen: number[] = [];
    Object.assign(globalThis, { navigationTops: seen });
    const look = (): void => {
      const navigation = document.querySelector('.weft-settings__nav');
      const frame = navigation?.closest('.weft-settings');
      if (navigation && frame && getComputedStyle(frame).opacity !== '0') {
        const top = Math.round(navigation.getBoundingClientRect().y);
        if (seen.at(-1) !== top) seen.push(top);
      }
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  await page.goto('/settings/models');
  await expect(page.getByTestId('settings-banner')).toBeVisible();
  expect(await page.evaluate(() => Reflect.get(globalThis, 'navigationTops'))).toHaveLength(1);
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
