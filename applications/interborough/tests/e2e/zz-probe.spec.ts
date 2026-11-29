/** Temporary probe: which DOM change makes the fitted phone Storage table restyle whole. Never merged. */
import { E2E_SHOWCASE_URL } from './e2e-constants.ts';
import { expect, test } from './fixtures.ts';

test.use({ baseURL: E2E_SHOWCASE_URL });

test('probe storage mutation cost at 375', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 900 });
  await page.goto('/health/storage');
  await expect(page.locator('main tbody tr[data-cinder-row-id]').first()).toBeVisible();
  // The load itself settles before the experiments start.
  await page.waitForTimeout(8000);
  const report = await page.evaluate(() => {
    const out: Record<string, number> = {};
    const table = document.querySelector<HTMLElement>('main .cinder-table');
    const cells = [...document.querySelectorAll<HTMLElement>('main tbody td')];
    if (!table || cells.length < 40) return { error: `table ${String(table)} cells ${cells.length}` };
    const settle = () => void document.body.offsetHeight;
    const time = (label: string, mutate: () => void) => {
      settle();
      mutate();
      const started = performance.now();
      settle();
      out[label] = Math.round((performance.now() - started) * 10) / 10;
    };
    const experiments = (suffix: string) => {
      const cell = cells[20] as HTMLElement;
      const span = document.createElement('span');
      time(`append span in cell ${suffix}`, () => cell.appendChild(span));
      time(`remove span ${suffix}`, () => span.remove());
      const comment = document.createComment('probe');
      time(`append comment in cell ${suffix}`, () => cell.appendChild(comment));
      time(`remove comment ${suffix}`, () => comment.remove());
      time(`tabindex on cell ${suffix}`, () => cell.setAttribute('tabindex', '0'));
      time(`class on cell ${suffix}`, () => cell.classList.add('probe-class'));
      time(`attribute on table ${suffix}`, () => table.setAttribute('data-probe', suffix));
      const tr = cell.parentElement as HTMLElement;
      time(`class on row ${suffix}`, () => tr.classList.add('probe-class'));
      const body = document.createElement('div');
      body.textContent = 'x';
      time(`append div to body ${suffix}`, () => document.body.appendChild(body));
      time(`remove div from body ${suffix}`, () => body.remove());
    };
    experiments('fit');
    table.removeAttribute('data-cinder-fit');
    settle();
    experiments('nofit');
    return out;
  });
  throw new Error(`PROBE ${JSON.stringify(report, null, 1)}`);
});
