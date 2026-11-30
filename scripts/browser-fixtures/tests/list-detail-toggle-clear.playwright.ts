/// <reference lib="dom" />
/**
 * ListDetail's list toggle is a handle on the divider, inside the list pane, never in the list
 * header beside its title (COR-2438, criterion 20): the header's first row starts on the header's
 * own edge whatever that row holds. On the `list-collapsible` fixture the first row is a plain
 * `<h2>`, not a SectionHeading, so the toggle's box and the title's text box must not meet, the
 * title's words start on the header's content edge, and the toggle sits inside the list pane at its
 * divider. Read in a browser; the spec takes no screenshots.
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test } from '@playwright/test';

for (const viewport of [
  { name: 'desktop', width: 1280, height: 900 },
  { name: 'tablet', width: 768, height: 900 },
] as const) {
  test.describe(`ListDetail toggle against the header title, ${viewport.name}`, () => {
    test.beforeEach(async ({ page }) => {
      await resizeAndSettle(page, { width: viewport.width, height: viewport.height });
      await page.goto(fixtureRoute('list-detail', { fixtureName: 'list-collapsible' }), {
        waitUntil: 'load',
      });
      await page.locator('.cinder-list-detail__toggle button').waitFor();
    });

    test('the toggle does not meet the first text of a plain heading', async ({ page }) => {
      const read = await page.locator('.cinder-list-detail').evaluate((root) => {
        const toggle = root.querySelector('.cinder-list-detail__toggle button');
        const header = root.querySelector('.cinder-list-detail__header');
        const heading = header?.querySelector('h2') ?? null;
        const list = root.querySelector('.cinder-list-detail__list');
        if (toggle === null || header === null || heading === null || list === null) {
          throw new Error('Missing toggle, header, heading or list');
        }
        const range = document.createRange();
        range.selectNodeContents(heading);
        const text = range.getBoundingClientRect();
        const box = toggle.getBoundingClientRect();
        const headerBox = header.getBoundingClientRect();
        const listBox = list.getBoundingClientRect();
        const headerStart =
          headerBox.left + Number.parseFloat(getComputedStyle(header).paddingLeft);
        return {
          textStart: text.left,
          headerStart,
          toggle: { left: box.left, right: box.right },
          list: { left: listBox.left, right: listBox.right },
          overlapsAcross: box.left < text.right && text.left < box.right,
          overlapsDown: box.top < text.bottom && text.top < box.bottom,
        };
      });
      expect(read.overlapsAcross && read.overlapsDown).toBe(false);
      // Nothing stands before the title: its words start on the header's own content edge.
      expect(Math.abs(read.textStart - read.headerStart)).toBeLessThanOrEqual(1);
      // The handle is inside the list pane, past the title's start, at the divider's side.
      expect(read.toggle.left).toBeGreaterThanOrEqual(read.list.left - 0.5);
      expect(read.toggle.right).toBeLessThanOrEqual(read.list.right + 0.5);
      expect(read.toggle.left).toBeGreaterThan(read.textStart);
    });
  });
}

// The handle floats over the list's rows with either pointer. The pane is never padded for it, so
// its search, segments and heading bands keep their width (COR-2725); the list names an inset for
// the rows' text, only where the handle is drawn beside it, never on the stacked phone layout.
for (const pointer of ['touch', 'mouse'] as const) {
  test.describe(`ListDetail handle inset, ${pointer}`, () => {
    test.use(pointer === 'touch' ? { hasTouch: true, isMobile: true } : {});

    for (const viewport of [
      { name: 'stacked phone at 375', width: 375, height: 800, inset: false },
      { name: 'stacked phone at 320', width: 320, height: 640, inset: false },
      { name: 'side by side at 768', width: 768, height: 900, inset: true },
      { name: 'side by side at 1280', width: 1280, height: 900, inset: true },
    ] as const) {
      // A mouse never meets the stacked layout at a phone width in this fixture.
      if (pointer === 'mouse' && !viewport.inset) continue;
      test(`${viewport.name}: ${viewport.inset ? 'the rows get an inset and the list is not padded' : 'no inset, no padding'}`, async ({
        page,
      }) => {
        await resizeAndSettle(page, { width: viewport.width, height: viewport.height });
        await page.goto(
          fixtureRoute('list-detail', { fixtureName: 'list-collapsible-unselected' }),
          { waitUntil: 'load' },
        );
        await page.locator('.cinder-list-detail__list').waitFor();
        const readInset = () =>
          page.locator('.cinder-list-detail').evaluate((root) => {
            const probe = document.createElement('div');
            probe.style.cssText =
              'position:absolute;visibility:hidden;inline-size:var(--_cinder-list-detail-handle-inset, 0px)';
            (root.querySelector('.cinder-list-detail__rows') ?? root).append(probe);
            const inset = probe.getBoundingClientRect().width;
            probe.remove();
            return inset;
          });
        if (pointer === 'mouse') {
          // The gutter follows the handle: nothing is reserved while the handle is not drawn, so
          // row titles keep their whole width (the pointer rests outside the list).
          // Over the detail pane's far corner: the list sits at the start edge, so (0, 0) is on it.
          await page.mouse.move(viewport.width - 2, viewport.height - 2);
          await page.locator('.cinder-list-detail__toggle').waitFor({ state: 'attached' });
          expect(await readInset()).toBe(0);
          await page.locator('.cinder-list-detail__list').hover();
          await expect.poll(readInset).toBeGreaterThan(0);
        }
        const read = await page.locator('.cinder-list-detail').evaluate((root) => {
          const list = root.querySelector('.cinder-list-detail__list');
          if (list === null) throw new Error('Missing list');
          const probe = document.createElement('div');
          probe.style.cssText =
            'position:absolute;visibility:hidden;inline-size:var(--_cinder-list-detail-handle-inset, 0px)';
          // The inset is named on the rows' region, which the heading bands and rows sit in.
          (root.querySelector('.cinder-list-detail__rows') ?? list).append(probe);
          const inset = probe.getBoundingClientRect().width;
          probe.remove();
          return {
            padding: Number.parseFloat(getComputedStyle(list).paddingInlineEnd),
            inset,
            handle: root.querySelector('.cinder-list-detail__toggle') !== null,
          };
        });
        expect(read.handle).toBe(viewport.inset);
        expect(read.padding).toBe(0);
        // A finger always sees the handle, and a mouse is hovering the list here.
        if (viewport.inset) expect(read.inset).toBeGreaterThan(0);
        else expect(read.inset).toBe(0);
      });
    }
  });
}
