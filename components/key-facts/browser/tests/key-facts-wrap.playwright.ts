/// <reference lib="dom" />
/**
 * COR-3734: with `labelsVisible`, a fact longer than its row wraps as one run of text, with its
 * value straight after its label, and a fact that fits keeps its place.
 */
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page } from '@playwright/test';
import {
  openServerRenderedPage,
  renderServerPage,
  type ServerRenderedPage,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';

const KEY_FACTS = new URL('../../src/components/key-facts/key-facts.svelte', import.meta.url)
  .pathname;
const items = [
  { label: 'Route', value: '/checkout' },
  { label: 'State, from the agent', value: 'Guest checkout, not signed in, with a saved card' },
  { label: 'Key', value: 'k'.repeat(120) },
  { label: 'State, from the agent', value: 'Guest checkout, not signed in at all', href: '#state' },
];
let rendered: ServerRenderedPage;

test.beforeAll(async () => {
  rendered = await renderServerPage(KEY_FACTS, { labelsVisible: true, items });
});

test.use({ javaScriptEnabled: false });

/** Each fact's edges, with the first and last line box of its label and its value. */
async function facts(page: Page) {
  await resizeAndSettle(page, { width: 320, height: 800 });
  await openServerRenderedPage(page, rendered, { path: '/server-rendered/key-facts' });
  return page.locator('.cinder-key-facts__item').evaluateAll((elements) =>
    elements.map((element) => {
      // The words, not their element: a link's box is wider than its words, for its focus ring.
      const lines = (selector: string) => {
        const words = document.createRange();
        words.selectNodeContents(element.querySelector(selector)!);
        return [...words.getClientRects()].map((line) => ({
          left: line.left,
          right: line.right,
          middle: (line.top + line.bottom) / 2,
        }));
      };
      const { left, right } = element.getBoundingClientRect();
      return {
        left,
        right,
        rowRight: element.parentElement!.getBoundingClientRect().right,
        label: lines('.cinder-key-facts__label'),
        value: lines('.cinder-key-facts__value'),
      };
    }),
  );
}

test('a fact that fits stays on one line, a gap after its label', async ({ page }) => {
  const [route] = await facts(page);
  expect(route!.label).toHaveLength(1);
  expect(route!.value).toHaveLength(1);
  expect(route!.value[0]!.left - route!.label[0]!.right).toBeCloseTo(6, 1);
  expect(Math.abs(route!.value[0]!.middle - route!.label[0]!.middle)).toBeLessThan(1);
});

test('a long fact runs on after its label and continues from the row’s leading edge', async ({
  page,
}) => {
  const all = await facts(page);
  for (const fact of [all[1]!, all[3]!]) {
    expect(fact.label).toHaveLength(1);
    expect(fact.value.length).toBeGreaterThan(1);
    expect(fact.value[0]!.left - fact.label[0]!.right).toBeCloseTo(6, 1);
    expect(Math.abs(fact.value[0]!.middle - fact.label[0]!.middle)).toBeLessThan(1);
    expect(fact.value[1]!.left).toBeCloseTo(fact.left, 0);
  }
});

test('a value with no spaces wraps and does not run past the row', async ({ page }) => {
  const all = await facts(page);
  const key = all[2]!;
  expect(key.value.length).toBeGreaterThan(1);
  expect(key.right).toBeLessThanOrEqual(key.rowRight + 0.5);
  for (const line of key.value) expect(line.right).toBeLessThanOrEqual(key.rowRight + 0.5);
});
