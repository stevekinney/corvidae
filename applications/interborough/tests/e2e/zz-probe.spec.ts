/** Temporary probe: how Storage loads pages at three widths. Never merged. */
import { E2E_SHOWCASE_URL } from './e2e-constants.ts';
import { expect, test } from './fixtures.ts';

test.use({ baseURL: E2E_SHOWCASE_URL });

for (const width of [375, 768, 1280]) {
  test(`probe storage loading at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/health/storage');
    await expect(page.locator('main tbody tr[data-cinder-row-id]').first()).toBeVisible();
    const report = await page.evaluate(
      () =>
        new Promise<unknown>((resolve) => {
          const samples: unknown[] = [];
          const started = performance.now();
          const take = () => {
            const end = document.querySelector('.cinder-data-table__end');
            const rect = end?.getBoundingClientRect();
            samples.push({
              at: Math.round(performance.now() - started),
              count: document.querySelector('[data-testid="storage-count"]')?.textContent,
              rows: document.querySelectorAll('main tbody tr[data-cinder-row-id]').length,
              endTop: rect ? Math.round(rect.top) : null,
              endHeight: rect ? rect.height : null,
              innerHeight,
              scrollY,
              documentHeight: document.documentElement.scrollHeight,
            });
          };
          take();
          const timer = setInterval(take, 1500);
          setTimeout(() => {
            clearInterval(timer);
            const end = document.querySelector('.cinder-data-table__end');
            const chain: unknown[] = [];
            for (let node = end; node instanceof HTMLElement; node = node.parentElement) {
              const style = getComputedStyle(node);
              const box = node.getBoundingClientRect();
              chain.push(
                `${node.tagName.toLowerCase()}.${String(node.className).slice(0, 60)} ` +
                  `pos=${style.position} disp=${style.display} ovY=${style.overflowY} ` +
                  `h=${Math.round(box.height)} top=${Math.round(box.top)} ch=${node.clientHeight} sh=${node.scrollHeight}`,
              );
            }
            resolve({ samples, chain, fit: document.querySelector('[data-cinder-fit]') !== null });
          }, 12000);
        }),
    );
    throw new Error(`PROBE ${width} ${JSON.stringify(report)}`);
  });
}
