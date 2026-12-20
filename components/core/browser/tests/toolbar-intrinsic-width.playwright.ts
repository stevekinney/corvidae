/// <reference lib="dom" />
/**
 * A Toolbar keeps its content's width as an auto-sized flex item. It was once an inline-size
 * container, which gave it no intrinsic width, so it collapsed to zero beside its siblings
 * (COR-3165 patched MarkdownField; the review editor's diff-mode row had the same arrangement).
 * This spec moves the `toolbar` fixture's Toolbar into a plain flex row beside a sibling and
 * measures it.
 */

import { THEMES, VIEWPORTS } from '@lostgradient/testing';
import { expect, test } from '@lostgradient/testing/playwright/component-page-fixture';
import { fixtureEntry } from '@lostgradient/testing/playwright/editor-fixture';

const entry = fixtureEntry('toolbar');
/** Browsers report fractional box metrics. */
const TOLERANCE = 0.5;

for (const theme of THEMES) {
  for (const viewport of VIEWPORTS) {
    test(`A Toolbar keeps its content width as a flex item at ${viewport.name} in ${theme}`, async ({
      componentPage,
    }) => {
      const page = await componentPage.open({
        entry,
        theme,
        viewport,
        fixtureName: 'assertion',
      });
      const toolbar = page.getByRole('toolbar', { name: 'Document actions' });
      await expect(toolbar).toBeVisible();

      const metrics = await toolbar.evaluate((element) => {
        // Place the toolbar, auto-sized, in a flex row beside a sibling.
        const row = document.createElement('div');
        row.style.display = 'flex';
        row.style.alignItems = 'center';
        row.style.gap = '8px';
        element.before(row);
        row.append(element, document.createElement('span'));
        const box = (target: Element) => {
          const { top, left, right, width } = target.getBoundingClientRect();
          return { top, left, right, width };
        };
        const buttons = Array.from(element.querySelectorAll('button'), box);
        return { toolbar: box(element), buttons, content: element.scrollWidth };
      });

      expect(metrics.buttons).toHaveLength(3);
      // The toolbar is as wide as its buttons, not collapsed.
      expect(metrics.toolbar.width).toBeGreaterThan(0);
      for (const button of metrics.buttons) {
        expect(Math.abs(button.top - metrics.buttons[0]!.top)).toBeLessThanOrEqual(TOLERANCE);
        expect(button.left).toBeGreaterThanOrEqual(metrics.toolbar.left - TOLERANCE);
        expect(button.right).toBeLessThanOrEqual(metrics.toolbar.right + TOLERANCE);
      }
    });
  }
}
