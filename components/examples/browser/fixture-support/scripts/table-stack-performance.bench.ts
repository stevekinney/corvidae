#!/usr/bin/env bun
// COR-2907: measures the style recalculation cost of appending one cell to a long Table, and what
// the same table costs without its script. A measurement, never a gate (AGENTS.md: a wall-clock
// target is a `*.bench.ts`): the target is under 50 ms per appended cell, and a control that
// should cost over 200 ms. Nothing here fails on a duration.
//
//   bun components/examples/browser/fixture-support/scripts/table-stack-performance.bench.ts
//
// The Temporal UI's History event log (about 150 rows) paid about 1.9 s of style recalculation to
// append one cell, because the stacked form's rules asked `:has()` of the table, which restyles
// every row under it each time a cell is added. The cost is read from a Chromium performance trace
// (`devtools.timeline`): the summed duration of the `UpdateLayoutTree` events that follow the
// appended cell. Each reading is the least of a few appends. The control is the same table as the
// server renders it: a copy of its markup with no script, so no `data-cinder-stack-form`, and the
// `:has()` rules answer for it. The deterministic half (which form each table takes) is
// `table-stack-form.test.ts`.

import { chromium, type Page } from '@playwright/test';
import { resolve as resolvePath } from 'node:path';

const ROWS = 150;
const TARGET_MILLISECONDS = 50;
const CONTROL_FLOOR_MILLISECONDS = TARGET_MILLISECONDS * 4;
const APPENDS = 3;
const SECTIONS = ['history', 'history-custom-length', 'controls'];
const WIDTHS = [1280, 390];
const root = resolvePath(import.meta.dirname, '..', '..', '..', '..', '..');
const browserFixtures = resolvePath(root, 'components', 'examples', 'browser', 'fixture-support');

type TraceEvent = { name: string; ph: string; dur?: number };

async function run(command: string[]): Promise<void> {
  const child = Bun.spawn(command, { cwd: root, stdout: 'inherit', stderr: 'inherit' });
  if ((await child.exited) !== 0) throw new Error(`${command.join(' ')} failed`);
}

async function freePort(): Promise<number> {
  const probe = Bun.serve({ port: 0, fetch: () => new Response() });
  const port = probe.port!;
  await probe.stop(true);
  return port;
}

await run(['bun', 'components/examples/browser/fixture-support/scripts/prepare-manifest.ts']);
process.env['BROWSER_FIXTURE_MANIFEST'] ??= resolvePath(
  root,
  'components',
  'examples',
  'browser',
  '.playwright',
  'manifest.json',
);
const { fixtureRoute } = await import('@lostgradient/testing/playwright/overlay-fixture');

const port = await freePort();
const origin = `http://localhost:${port}`;
const server = Bun.spawn(['bun', 'scripts/serve.ts', '--port', String(port)], {
  cwd: browserFixtures,
  stdout: 'ignore',
  stderr: 'inherit',
});
const browser = await (async () => {
  for (let attempt = 0; attempt < 600; attempt += 1) {
    const ready = await fetch(`${origin}/ready`).then(
      (response) => response.ok,
      () => false,
    );
    if (ready) return chromium.launch();
    await Bun.sleep(500);
  }
  throw new Error('The fixture host never answered /ready.');
})();

async function appendedCellRecalculation(page: Page, section: string): Promise<number> {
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
  if (recalculations.length === 0) throw new Error('The trace held no style recalculation.');
  return recalculations.reduce((total, event) => total + (event.dur ?? 0), 0) / 1000;
}

async function leastRecalculation(page: Page, section: string): Promise<number> {
  const costs: number[] = [];
  for (let append = 0; append < APPENDS; append += 1) {
    costs.push(await appendedCellRecalculation(page, section));
  }
  return Math.min(...costs);
}

async function openFixture(width: number): Promise<Page> {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  await page.goto(`${origin}${fixtureRoute('table-long')}`, { waitUntil: 'load' });
  await page.waitForFunction(
    () => document.querySelectorAll('table[data-cinder-stack-form]').length === 3,
  );
  return page;
}

try {
  for (const width of WIDTHS) {
    const page = await openFixture(width);
    for (const section of SECTIONS) {
      const milliseconds = await leastRecalculation(page, section);
      console.log(
        `${ROWS}-row ${section} at ${width}px: ${milliseconds.toFixed(1)} ms (target under ${TARGET_MILLISECONDS}, ${milliseconds < TARGET_MILLISECONDS ? 'within' : 'over'})`,
      );
    }
    await page.close();

    const control = await openFixture(width);
    // Replace each table's section with a copy of its markup: no attachments, no form attribute.
    await control.evaluate(() => {
      for (const section of document.querySelectorAll('[data-testid] > .cinder-table-container')) {
        const copy = section.cloneNode(true) as HTMLElement;
        copy.querySelector('table')?.removeAttribute('data-cinder-stack-form');
        section.replaceWith(copy);
      }
    });
    const milliseconds = await leastRecalculation(control, 'history');
    console.log(
      `history without script at ${width}px: ${milliseconds.toFixed(1)} ms (control floor ${CONTROL_FLOOR_MILLISECONDS}, ${milliseconds > CONTROL_FLOOR_MILLISECONDS ? 'detects the problem' : 'does not detect the problem'})`,
    );
    await control.close();
  }
} finally {
  await browser.close();
  server.kill();
}
