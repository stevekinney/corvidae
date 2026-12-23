/// <reference lib="dom" />
/**
 * A `flush` ghost Button is pulled back by its own padding, and that negative margin also narrows
 * the shrink-to-fit actions box it sits in. Its width cap has to give the margin back, or the
 * button is narrower than its one word and "Dismiss" breaks over two lines (COR-3504).
 */

import { loadManifest } from '@lostgradient/testing';
import { test } from '@lostgradient/testing/playwright/component-page-fixture';
import { expect, type Locator } from '@playwright/test';

const entry = loadManifest().find((candidate) => candidate.slug === 'banner');
const fixture = entry?.fixtures?.find((candidate) => candidate.name === 'actions');

async function measure(host: Locator) {
  await host.locator('.cinder-banner__actions button').waitFor({ state: 'visible' });
  return host.evaluate((element) => {
    const box = (selector: string) => {
      const target = element.querySelector(selector);
      if (target === null) throw new Error(`Missing ${selector}`);
      return target.getBoundingClientRect();
    };
    const button = element.querySelector('.cinder-banner__actions button');
    if (button === null) throw new Error('Missing the action.');
    const range = document.createRange();
    range.selectNodeContents(button);
    const words = range.getBoundingClientRect();
    const text = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
    const tops = new Set<number>();
    while (text.nextNode()) {
      const line = document.createRange();
      line.selectNodeContents(text.currentNode);
      if ((text.currentNode.textContent ?? '').trim() === '') continue;
      for (const rectangle of line.getClientRects()) tops.add(Math.round(rectangle.top));
    }
    const message = document.createRange();
    message.selectNodeContents(
      element.querySelector('.cinder-banner__text') ??
        element.querySelector('.cinder-banner__content')!,
    );
    const face = button.getBoundingClientRect();
    const actions = box('.cinder-banner__actions');
    return {
      lines: tops.size,
      spill: Math.max(
        words.left < face.left ? face.left - words.left : 0,
        words.right - face.right,
      ),
      wordStart: words.left,
      messageStart: message.getBoundingClientRect().left,
      under: actions.top >= box('.cinder-banner__content').bottom,
      endGap: actions.right - face.right,
    };
  });
}

for (const viewport of [
  { name: 'mobile', width: 390, height: 844 },
  { name: 'desktop', width: 1280, height: 900 },
] as const) {
  test(`a flush action keeps its word on one line in a banner (${viewport.width})`, async ({
    componentPage,
  }) => {
    if (entry === undefined || fixture === undefined) throw new Error('No banner actions fixture.');
    const page = await componentPage.open({
      entry,
      theme: 'light',
      viewport,
      fixtureName: 'actions',
      fixtureContentHash: fixture.fixtureContentHash,
    });
    // The words arrive through `label` in one and as children in the other.
    for (const id of ['flush-label', 'flush-children']) {
      const measured = await measure(page.getByTestId(id));
      expect(measured.lines, `${id}: lines`).toBe(1);
      expect(measured.spill, `${id}: words past the button`).toBeLessThanOrEqual(1);
      expect(Math.abs(measured.endGap), `${id}: gap after the button`).toBeLessThanOrEqual(1);
      expect(measured.under).toBe(viewport.width === 390);
      if (measured.under) {
        expect(
          Math.abs(measured.wordStart - measured.messageStart),
          `${id}: the word starts under the message`,
        ).toBeLessThanOrEqual(1);
      }
    }
  });
}
