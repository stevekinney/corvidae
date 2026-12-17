/// <reference lib="dom" />
/**
 * MarkdownField's formatting toolbar runs horizontally beside the Write and Preview control
 * (COR-3165). A Toolbar is an inline-size container, which gives it no intrinsic width; as an
 * auto-sized item of the field's wrapping bar it collapsed to zero width, stacked its buttons one
 * per line off the right edge, and made the bar four buttons tall. This spec measures the rendered
 * `markdown-field` fixture at every viewport in both themes.
 */

import { THEMES, VIEWPORTS } from '@lostgradient/testing';
import { expect, test } from '@lostgradient/testing/playwright/component-page-fixture';
import { fixtureEntry } from '@lostgradient/testing/playwright/editor-fixture';

const entry = fixtureEntry('markdown-field');
/** Browsers report fractional box metrics. */
const TOLERANCE = 0.5;

for (const theme of THEMES) {
  for (const viewport of VIEWPORTS) {
    test(`MarkdownField's toolbar runs horizontally inside the viewport at ${viewport.name} in ${theme}`, async ({
      componentPage,
    }) => {
      const page = await componentPage.open({
        entry,
        theme,
        viewport,
        fixtureName: 'assertion',
      });
      const field = page.locator('.cinder-markdown-field:not(#example-mount-narrow *)');
      await expect(field.getByRole('toolbar', { name: 'Formatting' })).toBeVisible();

      const metrics = await field.evaluate((root) => {
        const box = (element: Element) => {
          const { top, bottom, left, right, height } = element.getBoundingClientRect();
          return { top, bottom, left, right, height };
        };
        const required = (selector: string): Element => {
          const element = root.querySelector(selector);
          if (element === null) throw new Error(`MarkdownField renders no ${selector}.`);
          return element;
        };
        const bar = required('.cinder-markdown-field__bar');
        const toolbar = required('.cinder-markdown-field__toolbar');
        const control = bar.firstElementChild;
        if (control === null) throw new Error('The bar renders no mode control.');
        const frame = root.closest('.cinder-form-field');
        const label = frame?.querySelector('.cinder-form-field__label') ?? null;
        const probe = document.createElement('span');
        // A block box: an inline span ignores block-size and would measure zero.
        probe.style.display = 'block';
        probe.style.blockSize = 'var(--cinder-space-2)';
        root.append(probe);
        const gap = probe.getBoundingClientRect().height;
        probe.remove();
        return {
          viewportWidth: document.documentElement.clientWidth,
          buttons: Array.from(toolbar.querySelectorAll('button'), box),
          toolbar: box(toolbar),
          control: box(control),
          bar: box(bar),
          label: label === null ? null : box(label),
          textarea: box(required('.cinder-markdown-field__textarea')),
          gap,
        };
      });

      expect(metrics.buttons).toHaveLength(4);
      for (const button of metrics.buttons) {
        expect(Math.abs(button.top - metrics.buttons[0]!.top)).toBeLessThanOrEqual(TOLERANCE);
        expect(button.right).toBeLessThanOrEqual(metrics.viewportWidth + TOLERANCE);
        expect(button.left).toBeGreaterThanOrEqual(-TOLERANCE);
      }
      // The toolbar is as tall as one button, not four, so the bar is one row of controls.
      expect(metrics.toolbar.height).toBeLessThan(metrics.buttons[0]!.height * 2);
      // The bar is one row where the pair fits and at most two rows where the toolbar wraps beneath
      // the mode control, never the height of a stacked column of buttons.
      expect(metrics.bar.height).toBeLessThanOrEqual(
        metrics.control.height + metrics.toolbar.height + metrics.gap + TOLERANCE,
      );
      if (viewport.name === 'desktop') {
        expect(metrics.bar.height).toBeLessThanOrEqual(
          Math.max(metrics.control.height, metrics.toolbar.height) + TOLERANCE,
        );
      }
      // No gap between the label, the control row and the textarea passes the field's own gap.
      expect(metrics.textarea.top - metrics.bar.bottom).toBeLessThanOrEqual(
        metrics.gap + TOLERANCE,
      );
      if (metrics.label !== null) {
        expect(metrics.bar.top - metrics.label.bottom).toBeLessThanOrEqual(metrics.gap + TOLERANCE);
      }
      if (viewport.name === 'desktop') {
        // One row: the toolbar's centre line is the mode control's.
        const centre = (box: { top: number; height: number }) => box.top + box.height / 2;
        expect(Math.abs(centre(metrics.toolbar) - centre(metrics.control))).toBeLessThanOrEqual(
          TOLERANCE,
        );
      }
    });
  }
}

test("MarkdownField's toolbar wraps whole beneath the mode control in a narrow container", async ({
  componentPage,
}) => {
  const page = await componentPage.open({
    entry,
    theme: 'light',
    viewport: { name: 'desktop', width: 1280, height: 900 },
    fixtureName: 'narrow',
  });
  const container = page.locator('#example-mount-narrow');
  await expect(container.getByRole('toolbar', { name: 'Formatting' })).toBeVisible();

  const metrics = await container.evaluate((root) => {
    const box = (element: Element) => {
      const { top, bottom, left, right } = element.getBoundingClientRect();
      return { top, bottom, left, right };
    };
    const required = (selector: string): Element => {
      const element = root.querySelector(selector);
      if (element === null) throw new Error(`MarkdownField renders no ${selector}.`);
      return element;
    };
    const bar = required('.cinder-markdown-field__bar');
    const control = bar.firstElementChild;
    if (control === null) throw new Error('The bar renders no mode control.');
    const probe = document.createElement('span');
    // A block box: an inline span ignores block-size and would measure zero.
    probe.style.display = 'block';
    probe.style.blockSize = 'var(--cinder-space-2)';
    root.append(probe);
    const gap = probe.getBoundingClientRect().height;
    probe.remove();
    return {
      container: box(root),
      control: box(control),
      toolbar: box(required('.cinder-markdown-field__toolbar')),
      buttons: Array.from(root.querySelectorAll('.cinder-markdown-field__toolbar button'), box),
      gap,
    };
  });

  expect(metrics.container.right - metrics.container.left).toBeCloseTo(240, 0);
  // The toolbar wrapped onto its own row beneath the mode control, one gap below it.
  expect(metrics.toolbar.top).toBeGreaterThanOrEqual(metrics.control.bottom - TOLERANCE);
  expect(metrics.toolbar.top - metrics.control.bottom).toBeLessThanOrEqual(metrics.gap + TOLERANCE);
  // It wrapped as a whole: still one horizontal row, every button inside the container.
  expect(metrics.buttons).toHaveLength(4);
  for (const button of metrics.buttons) {
    expect(Math.abs(button.top - metrics.buttons[0]!.top)).toBeLessThanOrEqual(TOLERANCE);
    expect(button.left).toBeGreaterThanOrEqual(metrics.container.left - TOLERANCE);
    expect(button.right).toBeLessThanOrEqual(metrics.container.right + TOLERANCE);
  }
});
