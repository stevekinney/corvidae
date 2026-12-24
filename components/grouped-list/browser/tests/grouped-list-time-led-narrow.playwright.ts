import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';
import {
  readOnePixel,
  readPixelRegion,
} from '../../../../testing/testing/src/playwright/pixel-probe.ts';

// COR-3557: in a narrow time-led row the name is never broken inside a word, each separator starts
// at the text column, and the stale marker's text can be hovered on a linked row.

test.use({ deviceScaleFactor: 2 });

async function open(page: Page): Promise<void> {
  await resizeAndSettle(page, { width: 900, height: 900 });
  await page.goto(fixtureRoute('grouped-list-time-led'), { waitUntil: 'load' });
}

/** The words of a row's name drawn in more than one piece, and the parts outside the row. */
function measure(page: Page, testId: string) {
  return page.getByTestId(testId).evaluate((row) => {
    const part = (name: string) => row.querySelector(`.cinder-grouped-list-item__${name}`);
    const title = part('title');
    if (title === null) throw new Error('The row drew no name');
    const walker = document.createTreeWalker(title, NodeFilter.SHOW_TEXT);
    const brokenWords: string[] = [];
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      for (const match of (node.textContent ?? '').matchAll(/\S+/g)) {
        const range = document.createRange();
        range.setStart(node, match.index);
        range.setEnd(node, match.index + match[0].length);
        if (range.getClientRects().length > 1) brokenWords.push(match[0]);
      }
    }
    const bounds = row.getBoundingClientRect();
    const outside = ['title', 'subtitle', 'stale', 'trailing', 'photo'].filter((name) => {
      const box = part(name)?.getBoundingClientRect();
      return box !== undefined && (box.width === 0 || box.right > bounds.right + 0.5);
    });
    const top = (name: string) => part(name)?.getBoundingClientRect().top ?? null;
    return {
      brokenWords,
      outside,
      titleTop: title.getBoundingClientRect().top,
      titleBottom: title.getBoundingClientRect().bottom,
      staleTop: top('stale'),
      trailingTop: top('trailing'),
    };
  });
}

test('in a 280px container a name is never broken inside a word, and the stale age and distance stay in the row', async ({
  page,
}) => {
  await open(page);
  for (const testId of ['stale-280', 'open-280', 'long-280', 'photo-280']) {
    const row = await measure(page, testId);
    expect(row.brokenWords, `${testId} broken words`).toEqual([]);
    expect(row.outside, `${testId} parts outside the row`).toEqual([]);
  }
  // The name would not fit beside them, so the two move under it together.
  const stale = await measure(page, 'stale-280');
  expect(stale.staleTop).toBeGreaterThanOrEqual(stale.titleBottom - 1);
  expect(stale.trailingTop).toBeCloseTo(stale.staleTop!, 0);
});

test('in a 350px container the name, the stale age and the distance share the first line', async ({
  page,
}) => {
  await open(page);
  for (const testId of ['stale-350', 'open-350']) {
    const row = await measure(page, testId);
    expect(row.brokenWords, testId).toEqual([]);
    expect(row.staleTop, `${testId} stale`).toBeCloseTo(row.titleTop, 0);
    expect(row.trailingTop, `${testId} distance`).toBeCloseTo(row.titleTop, 0);
  }
  // A word too long for the space beside the distance moves the distance, never breaks.
  const long = await measure(page, 'long-350');
  expect(long.brokenWords).toEqual([]);
});

/** Whether the separator under a row is drawn at this many pixels past the name's start edge. */
async function separatorAt(page: Page, testId: string, offset: number): Promise<boolean> {
  const row = page.getByTestId(testId);
  await row.scrollIntoViewIfNeeded();
  const edge = await row.evaluate((element) => {
    const content = element.querySelector('.cinder-grouped-list-item__content')!;
    const title = element.querySelector('.cinder-grouped-list-item__title')!;
    const rightToLeft = getComputedStyle(element).direction === 'rtl';
    const name = title.getBoundingClientRect();
    return {
      start: rightToLeft ? name.right : name.left,
      sign: rightToLeft ? -1 : 1,
      bottom: content.getBoundingClientRect().bottom,
    };
  });
  const x = edge.start + edge.sign * offset;
  const surface = await readOnePixel(page, { x, y: edge.bottom - 6 });
  // The hairline lands on a fraction of a pixel, so the last pixels of the row are read.
  const edgePixels = await readPixelRegion(
    page,
    { x, y: edge.bottom - 3, width: 1, height: 3.5 },
    0,
  );
  return edgePixels.some(
    (pixel) => pixel.r !== surface.r || pixel.g !== surface.g || pixel.b !== surface.b,
  );
}

test('each separator starts at the text column, and a row with no lead keeps its own', async ({
  page,
}) => {
  await open(page);
  for (const testId of [
    'stale-280',
    'stale-350',
    'stale-720',
    'lead-first',
    'rtl-first',
    'plain-first',
  ]) {
    expect(await separatorAt(page, testId, 2), `${testId} under the name`).toBe(true);
    expect(await separatorAt(page, testId, -3), `${testId} before the name`).toBe(false);
  }
});

test('the stale marker of a linked row can be hovered, and carries the full text', async ({
  page,
}) => {
  await open(page);
  const row = page.getByTestId('labelled');
  const marker = row.locator('.cinder-grouped-list-item__stale');
  await expect(marker).toHaveAttribute(
    'title',
    'Last checked 11 weeks ago. Hours may have changed.',
  );
  // `hover` fails when another element, such as the row link's cover, would take the pointer.
  await marker.hover({ trial: true });
});
