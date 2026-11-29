/** Temporary probe: what makes the fitted phone Storage table slow. Never merged. */
import { E2E_SHOWCASE_URL } from './e2e-constants.ts';
import { expect, test } from './fixtures.ts';

test.use({ baseURL: E2E_SHOWCASE_URL });

test('probe storage phone cost', async ({ page }) => {
  await page.addInitScript(() => {
    const tasks: number[] = [];
    (window as unknown as { __tasks: number[] }).__tasks = tasks;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) tasks.push(Math.round(entry.duration));
    }).observe({ type: 'longtask', buffered: true });
  });
  const timings: Record<string, number> = {};
  let mark = Date.now();
  const lap = (label: string) => {
    const now = Date.now();
    timings[label] = now - mark;
    mark = now;
  };
  await page.setViewportSize({ width: 375, height: 900 });
  lap('setViewportSize');
  await page.goto('/health/storage');
  lap('goto');
  await expect(page.locator('main tbody tr[data-cinder-row-id]').first()).toBeVisible();
  lap('firstRowVisible');
  await page.setViewportSize({ width: 376, height: 900 });
  lap('resize 376');
  await page.setViewportSize({ width: 375, height: 900 });
  lap('resize 375');
  const inPage = await page.evaluate(() => {
    const out: Record<string, number> = {};
    const time = (label: string, mutate: () => void) => {
      mutate();
      const started = performance.now();
      void document.body.offsetHeight;
      out[label] = Math.round(performance.now() - started);
    };
    const table = document.querySelector<HTMLElement>('main .cinder-table');
    const rows = [...document.querySelectorAll<HTMLElement>('main tbody tr[data-cinder-row-id]')];
    if (!table) return { error: 'no table' };
    let n = 0;
    time('attribute on a row', () => rows[3]?.setAttribute('data-probe', String(n++)));
    time('attribute on a row again', () => rows[4]?.setAttribute('data-probe', String(n++)));
    time('style variable on table', () => table.style.setProperty('--probe', String(n++)));
    time('fit off', () => table.removeAttribute('data-cinder-fit'));
    time('fit on', () => table.setAttribute('data-cinder-fit', ''));
    const container = document.querySelector<HTMLElement>('main .cinder-table-container');
    time('container fit off', () => container?.removeAttribute('data-cinder-fit'));
    time('container fit on', () => container?.setAttribute('data-cinder-fit', 'true'));
    for (const row of rows.slice(20)) row.remove();
    out['rows left'] = document.querySelectorAll('main tbody tr[data-cinder-row-id]').length;
    time('attribute on a row, 20 rows', () => rows[3]?.setAttribute('data-probe', String(n++)));
    time('fit off, 20 rows', () => table.removeAttribute('data-cinder-fit'));
    time('fit on, 20 rows', () => table.setAttribute('data-cinder-fit', ''));
    const tasks = (window as unknown as { __tasks: number[] }).__tasks;
    out['longtasks'] = tasks.length;
    out['longest'] = Math.max(0, ...tasks);
    out['total long'] = tasks.reduce((sum, value) => sum + value, 0);
    return out;
  });
  throw new Error(`PROBE ${JSON.stringify({ timings, inPage })}`);
});
