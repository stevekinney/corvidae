/// <reference lib="dom" />
/**
 * A stacked SegmentedControl row whose label wraps at 200% text keeps every line inside the row.
 * The row's explicit minimum height let it shrink in its column below a wrapped label, and lines
 * set one em apart ran their glyphs past its edges.
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test } from '@playwright/test';

for (const fullWidth of [false, true]) {
  test(`a wrapped label stays inside its stacked row at 200% text${fullWidth ? ', full width' : ''}`, async ({
    page,
  }) => {
    await resizeAndSettle(page, { width: 320, height: 640 });
    await page.goto(fixtureRoute('segmented-control', { fixtureName: 'described-narrow' }), {
      waitUntil: 'load',
    });
    await expect(page.locator('[data-cinder-stacked]')).toHaveCount(1);
    await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
    const rows = await page.evaluate((wide) => {
      // A full-width control's options share the row equally, which in a column became a share
      // of the column's height.
      if (wide)
        document
          .querySelector('[data-cinder-stacked] .cinder-segmented-control')!
          .setAttribute('data-cinder-full-width', '');
      const options = [
        ...document.querySelectorAll<HTMLElement>(
          '[data-cinder-stacked] .cinder-segmented-control-option',
        ),
      ];
      const first = options[0]!;
      const walker = document.createTreeWalker(first, NodeFilter.SHOW_TEXT);
      let words: Text | null = null;
      for (let node = walker.nextNode(); node !== null && words === null; node = walker.nextNode())
        if (node.textContent?.trim()) words = node as Text;
      if (words === null) throw new Error('Missing option label.');
      words.data = 'Save all your changes and exit';
      return options.map((option) => {
        const box = option.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(option);
        const text = range.getBoundingClientRect();
        return {
          lines: new Set(
            [...range.getClientRects()]
              .filter((line) => line.width > 0)
              .map((l) => Math.round(l.top)),
          ).size,
          outside: Math.max(box.top - text.top, text.bottom - box.bottom),
        };
      });
    }, fullWidth);
    expect(rows[0]!.lines).toBeGreaterThan(1);
    for (const row of rows) expect(row.outside).toBeLessThanOrEqual(1);
  });
}
