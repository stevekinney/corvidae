/// <reference lib="dom" />
/**
 * COR-3515: a size container takes no width from its contents, so in a parent that shrinks its
 * children to fit (a `Stack` with `align` other than `stretch`) it has none unless its stylesheet
 * gives it one. Every component whose root is an inline-size container is measured in a block
 * parent and in each `Stack` alignment; the widths must match. Each theme and width is kept as a
 * full-page image beside the sweep's captures for design review.
 */

import { environmentConfiguration } from '@lostgradient/testing/environment-configuration';
import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page } from '@playwright/test';
import { resolve } from 'node:path';

const ALIGNMENTS = ['stretch', 'start', 'center', 'end'] as const;

/**
 * Each fixture row and its component's root. `shrunk` is what the root measures in a shrinking
 * parent when that is not its block width: a Statistic with a trend keeps an 8rem floor there.
 */
const ROWS: readonly { row: string; root: string; shrunk?: number }[] = [
  { row: 'accordion', root: '.cinder-accordion' },
  { row: 'approval-card', root: '.cinder-approval-card' },
  { row: 'article-card', root: '.cinder-article-card' },
  { row: 'article-header', root: '.cinder-article-header' },
  { row: 'banner', root: '.cinder-banner' },
  { row: 'breadcrumbs', root: '.cinder-breadcrumbs' },
  { row: 'call-to-action', root: '.cinder-call-to-action' },
  { row: 'callout', root: '.cinder-callout' },
  { row: 'chat', root: '.chat-artifact-layout' },
  { row: 'chat-input', root: '.chat-input' },
  { row: 'collapsible-flat', root: '.cinder-collapsible' },
  { row: 'color-picker', root: '.cinder-color-picker' },
  { row: 'contact-methods', root: '.cinder-contact-methods' },
  { row: 'description-list-two-column', root: '.cinder-description-list' },
  { row: 'description-list-fields', root: '.cinder-description-list' },
  { row: 'diff-review', root: '.diff-review' },
  { row: 'docked-action-bar', root: '.cinder-docked-action-bar' },
  { row: 'error-state-row', root: '.cinder-error-state' },
  { row: 'faq', root: '.cinder-faq' },
  { row: 'feature-list', root: '.cinder-feature-list' },
  { row: 'file-upload', root: '.cinder-file-upload' },
  { row: 'filter-bar', root: '.cinder-filter-bar' },
  { row: 'footer', root: '.cinder-footer' },
  { row: 'form-actions', root: '.cinder-form-actions' },
  { row: 'form-section', root: '.cinder-form-section' },
  { row: 'grid', root: '.cinder-grid' },
  { row: 'hero', root: '.cinder-hero' },
  { row: 'inspector', root: '.cinder-inspector' },
  { row: 'job-listing', root: '.cinder-job-listing' },
  { row: 'json-diff-viewer', root: '.cinder-json-diff-viewer' },
  { row: 'json-viewer', root: '.cinder-json-viewer' },
  { row: 'kanban-board', root: '.cinder-kanban-board' },
  { row: 'logo-cloud', root: '.cinder-logo-cloud' },
  { row: 'markdown-editor', root: '.markdown-editor-layout' },
  { row: 'navigation-bar', root: '.cinder-navigation-bar' },
  { row: 'page-header', root: '.cinder-page-header' },
  { row: 'pagination', root: '.cinder-pagination' },
  { row: 'person-card', root: '.cinder-person-card' },
  { row: 'pricing-comparison', root: '.cinder-pricing-comparison' },
  { row: 'review-editor', root: '.review-editor-container' },
  { row: 'ring-chart', root: '.cinder-ring-chart' },
  { row: 'schema-view', root: '.cinder-schema-view' },
  { row: 'section-display', root: '.cinder-section' },
  { row: 'setting-row', root: '.cinder-setting-row' },
  { row: 'stacked-list-item', root: '.cinder-stacked-list-item' },
  { row: 'statistic-trend', root: '.cinder-statistic', shrunk: 128 },
  { row: 'statistic-group', root: '.cinder-statistic-group' },
  { row: 'steps', root: '.cinder-steps' },
  { row: 'tabs', root: '.cinder-tabs' },
  { row: 'tag-input-flat', root: '.cinder-tag-input' },
  { row: 'testimonial', root: '.cinder-testimonial' },
  { row: 'timeline-list', root: '.cinder-timeline' },
  { row: 'transfer-list', root: '.cinder-transfer-list' },
  { row: 'week-schedule', root: '.cinder-week-schedule' },
];

// The full suite's capture directory. Unset in this package's own Turborepo task, where the images
// stay with the test's output under `browser/test-results`, outside every task's inputs.
const captures = environmentConfiguration().cinderVisualCaptureDirectory;

async function open(page: Page, width: number): Promise<void> {
  await resizeAndSettle(page, { width, height: 900 });
  await page.goto(fixtureRoute('size-containers'), { waitUntil: 'load' });
  for (const { row, root } of ROWS) {
    await expect(page.locator(`[data-row="${row}"] ${root}`).first()).toBeAttached();
  }
}

/** The root's width with its `Stack` laid out as a block, then in each alignment. */
async function measure(page: Page, row: string, root: string) {
  return page.locator(`[data-row="${row}"] > .cinder-stack`).evaluate(
    (stack: HTMLElement, { selector, alignments }) => {
      const element = stack.querySelector(selector)!;
      const width = () => Math.round(element.getBoundingClientRect().width);
      stack.style.display = 'block';
      const widths: Record<string, number> = { block: width() };
      stack.style.display = '';
      for (const alignment of alignments) {
        stack.dataset['cinderAlign'] = alignment;
        widths[alignment] = width();
      }
      stack.dataset['cinderAlign'] = 'start';
      return { containerType: getComputedStyle(element).containerType, widths };
    },
    { selector: root, alignments: ALIGNMENTS },
  );
}

test('every size container is as wide in a shrinking Stack as in a block parent', async ({
  page,
}) => {
  await open(page, 1280);
  for (const { row, root, shrunk } of ROWS) {
    const { containerType, widths } = await measure(page, row, root);
    const block = widths['block']!;
    expect.soft(containerType, `${row} is a size container`).toBe('inline-size');
    expect.soft(block, `${row} in a block parent`).toBeGreaterThan(300);
    expect.soft(widths, row).toEqual({
      block,
      stretch: block,
      start: shrunk ?? block,
      center: shrunk ?? block,
      end: shrunk ?? block,
    });
  }
});

test('a PageHeader in a start-aligned Stack keeps a short title on one line', async ({ page }) => {
  await open(page, 1280);
  const lines = await page
    .locator('[data-row="page-header"] .cinder-page-header__title')
    .evaluate(
      (title) =>
        title.getBoundingClientRect().height / parseFloat(getComputedStyle(title).lineHeight),
    );
  expect(lines).toBeLessThan(1.5);
});

for (const theme of ['light', 'dark'] as const) {
  for (const width of [320, 1280]) {
    test(`size containers in ${theme} at ${width}px`, async ({ page }, testInfo) => {
      await open(page, width);
      await page.evaluate(async (name) => {
        document.documentElement.dataset['theme'] = name;
        document.documentElement.dataset['cinderTheme'] = name;
        document.documentElement.style.colorScheme = name;
        await document.fonts.ready;
      }, theme);
      const name = `size-containers-${theme}-${width}`;
      const path = captures
        ? resolve(captures, 'size-containers', `${name}.png`)
        : testInfo.outputPath(`${name}.png`);
      await page.screenshot({ path, fullPage: true, animations: 'disabled' });
      await testInfo.attach(name, { path, contentType: 'image/png' });
    });
  }
}
