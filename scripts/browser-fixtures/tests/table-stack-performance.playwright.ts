/// <reference lib="dom" />
/**
 * COR-2907: a long Table can be edited without a style recalculation cost that grows with its row
 * count. The Temporal UI's History event log (about 150 rows) paid about 1.9 s of style
 * recalculation to append one cell, because the stacked form's rules asked `:has()` of the table,
 * which restyles every row under it each time a cell is added.
 *
 * The cost is read from a Chromium performance trace (`devtools.timeline`): the summed duration of
 * the `UpdateLayoutTree` events (style recalculation) that follow the appended cell. A trace holds
 * CPU time, which load can only lengthen, so each reading is the least of a few appends.
 *
 * The negative control is the same table as the server renders it: a copy of its markup with no
 * script, so no `data-cinder-stack-form`, and the `:has()` rules answer for it.
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test, type Page } from '@playwright/test';

const ROWS = 150;
/** The most one appended cell may cost, at either width. */
const BUDGET_MILLISECONDS = 50;
/** What the control must at least cost for the measurement to count as detecting the problem. */
const CONTROL_FLOOR_MILLISECONDS = BUDGET_MILLISECONDS * 4;
const APPENDS = 3;

type TraceEvent = { name: string; ph: string; dur?: number };

/**
 * The style recalculation, in milliseconds, of appending one cell to the last row of the table in
 * `section`, and how many recalculations the trace held (a trace with none measured nothing).
 */
async function appendedCellRecalculation(
  page: Page,
  section: string,
): Promise<{ milliseconds: number; recalculations: number }> {
  const client = await page.context().newCDPSession(page);
  const events: TraceEvent[] = [];
  client.on('Tracing.dataCollected', (payload) =>
    events.push(...(payload.value as unknown as TraceEvent[])),
  );
  const complete = new Promise<void>((resolve) =>
    client.once('Tracing.tracingComplete', () => resolve()),
  );
  await client.send('Tracing.start', {
    traceConfig: { includedCategories: ['devtools.timeline'] },
    transferMode: 'ReportEvents',
  } as never);
  await page.evaluate(async (id) => {
    const row = document.querySelector(`[data-testid="${id}"] tbody > tr:last-child`)!;
    const cell = document.createElement('td');
    cell.className = 'cinder-table__cell';
    cell.textContent = 'appended';
    row.append(cell);
    // Style is recalculated for the next frame; wait for it.
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  }, section);
  await client.send('Tracing.end');
  await complete;
  await client.detach();
  const recalculations = events.filter((event) => event.name === 'UpdateLayoutTree');
  const microseconds = recalculations.reduce((total, event) => total + (event.dur ?? 0), 0);
  return { milliseconds: microseconds / 1000, recalculations: recalculations.length };
}

/** The least cost of `APPENDS` appended cells, each to a table in the same state. */
async function leastRecalculation(page: Page, section: string): Promise<number> {
  const costs: number[] = [];
  for (let append = 0; append < APPENDS; append += 1) {
    const { milliseconds, recalculations } = await appendedCellRecalculation(page, section);
    expect(
      recalculations,
      'the trace holds the appended cell’s style recalculation',
    ).toBeGreaterThan(0);
    costs.push(milliseconds);
  }
  return Math.min(...costs);
}

async function openFixture(page: Page, width: number): Promise<void> {
  await page.setViewportSize({ width, height: 900 });
  await page.goto(fixtureRoute('table-long'), { waitUntil: 'load' });
  for (const section of ['history', 'history-custom-length', 'controls']) {
    await expect(page.locator(`[data-testid="${section}"] tbody > tr`)).toHaveCount(ROWS);
  }
  // The tables' script has run: each writes the form it may take.
  await page.waitForFunction(
    () => document.querySelectorAll('table[data-cinder-stack-form]').length === 3,
  );
}

for (const width of [1280, 390]) {
  for (const section of ['history', 'history-custom-length', 'controls']) {
    test(`appending a cell to the ${ROWS}-row ${section} table recalculates style in under ${BUDGET_MILLISECONDS} ms at ${width}px`, async ({
      page,
    }) => {
      await openFixture(page, width);
      const milliseconds = await leastRecalculation(page, section);
      console.log(`${section} at ${width}px: ${milliseconds.toFixed(1)} ms`);
      expect(milliseconds).toBeLessThan(BUDGET_MILLISECONDS);
    });
  }

  test(`the same tables as the server renders them (no script, so the :has() rules answer) cost more than ${CONTROL_FLOOR_MILLISECONDS} ms at ${width}px`, async ({
    page,
  }) => {
    await openFixture(page, width);
    // Replace each table's section with a copy of its markup: no attachments, no form attribute.
    await page.evaluate(() => {
      for (const section of document.querySelectorAll('[data-testid] > .cinder-table-container')) {
        const copy = section.cloneNode(true) as HTMLElement;
        copy.querySelector('table')?.removeAttribute('data-cinder-stack-form');
        section.replaceWith(copy);
      }
    });
    const control = await leastRecalculation(page, 'history');
    console.log(`history without script at ${width}px: ${control.toFixed(1)} ms`);
    expect(control).toBeGreaterThan(CONTROL_FLOOR_MILLISECONDS);
  });
}
