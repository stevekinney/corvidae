/// <reference lib="dom" />
/**
 * COR-3631: a `breakable` Chip's leading icon is centered on the label's first line, on one line
 * and wrapped, at every size and density.
 */

import { expect, test } from '@playwright/test';

import {
  openServerRenderedPage,
  renderServerPage,
  type ServerRenderedPage,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';

const SOURCE = new URL('./server-rendered/breakable-chip.svelte', import.meta.url).pathname;
let rendered: ServerRenderedPage;

test.beforeAll(async () => {
  rendered = await renderServerPage(SOURCE);
});

test("the icon is centered on the label's first line", async ({ page }) => {
  await openServerRenderedPage(page, rendered, { path: '/server-rendered/breakable-chip' });
  const measure = (testId: string) =>
    page.getByTestId(testId).evaluate((box) => {
      const chip = box.querySelector('.cinder-chip')!;
      const range = document.createRange();
      range.selectNodeContents(chip.querySelector('.cinder-chip__label')!);
      const lines = [...range.getClientRects()];
      const first = lines[0]!;
      const icon = chip.querySelector('.cinder-chip__icon svg')!.getBoundingClientRect();
      return {
        lines: new Set(lines.map((line) => Math.round(line.top))).size,
        apart: Math.abs((icon.top + icon.bottom) / 2 - (first.top + first.bottom) / 2),
      };
    });

  for (const shape of ['md', 'sm', 'toolbar']) {
    for (const mode of ['display', 'toggle', 'removable']) {
      for (const text of ['one', 'many']) {
        const id = `${mode}-${shape}-${text}`;
        const measured = await measure(id);
        if (text === 'one') expect(measured.lines, id).toBe(1);
        else expect(measured.lines, id).toBeGreaterThan(1);
        expect(measured.apart, id).toBeLessThanOrEqual(1);
      }
    }
    const rigid = await measure(`rigid-${shape}`);
    expect(rigid.apart).toBeLessThanOrEqual(1);
  }
});
