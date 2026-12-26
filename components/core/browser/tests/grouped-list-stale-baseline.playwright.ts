/// <reference lib="dom" />
/** COR-3629: a row's stale age and trailing value share a baseline, with the clock on the age. */

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test } from '@playwright/test';

import {
  openServerRenderedPage,
  renderServerPage,
  type ServerRenderedPage,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';

const SOURCE = new URL('./server-rendered/stale-baseline.svelte', import.meta.url).pathname;
let rendered: ServerRenderedPage;

test.beforeAll(async () => {
  rendered = await renderServerPage(SOURCE);
});

test('the stale age and the trailing value share a baseline', async ({ page }) => {
  await resizeAndSettle(page, { width: 900, height: 900 });
  await openServerRenderedPage(page, rendered, { path: '/server-rendered/stale-baseline' });

  for (const width of [360, 720]) {
    for (const row of ['timed', 'widest', 'basic', 'actions']) {
      const measured = await page.getByTestId(`${row}-${width}`).evaluate((element) => {
        const stale = element.querySelector('.cinder-grouped-list-item__stale')!;
        const trailing = element.querySelector('.cinder-grouped-list-item__trailing')!;
        // The age's text, or with `staleLabel` the span that draws it.
        let age = stale.querySelector('[aria-hidden="true"]:not(svg)');
        if (age === null) {
          const text = [...stale.childNodes].findLast(
            (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim() !== '',
          )!;
          age = document.createElement('span');
          text.replaceWith(age);
          age.append(text);
        }
        const range = document.createRange();
        range.selectNodeContents(age);
        const text = range.getBoundingClientRect();
        const clock = stale.querySelector('svg')!.getBoundingClientRect();
        // A zero-size inline box sits on its line's baseline.
        const baseline = (target: Element): number => {
          const probe = document.createElement('span');
          probe.style.cssText = 'display:inline-block;inline-size:0;block-size:0';
          target.append(probe);
          const { bottom } = probe.getBoundingClientRect();
          probe.remove();
          return bottom;
        };
        return {
          apart: Math.abs(baseline(age) - baseline(trailing)),
          clockOffCenter: Math.abs((clock.top + clock.bottom) / 2 - (text.top + text.bottom) / 2),
        };
      });
      expect(measured.apart, `${row}-${width} baselines`).toBeLessThanOrEqual(0.5);
      expect(measured.clockOffCenter, `${row}-${width} clock`).toBeLessThanOrEqual(0.5);
    }
    // A row without a stale age keeps its trailing value at the top of the content, as before.
    const fresh = await page.getByTestId(`fresh-${width}`).evaluate((element) => {
      const trailing = element.querySelector('.cinder-grouped-list-item__trailing')!;
      const title = element.querySelector('.cinder-grouped-list-item__title')!;
      return {
        alignSelf: getComputedStyle(trailing).alignSelf,
        offTitle: trailing.getBoundingClientRect().top - title.getBoundingClientRect().top,
      };
    });
    expect(fresh.alignSelf).toBe('flex-start');
    expect(fresh.offTitle).toBeCloseTo(0, 0);
  }
});
