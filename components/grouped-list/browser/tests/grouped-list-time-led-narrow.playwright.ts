import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

// COR-3557: in a narrow time-led row the name is never broken inside a word, a list can drop its
// row lines, and the whole of a linked row, its stale marker included, is the link.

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
  const overflow = await page
    .getByTestId('timed-280')
    .locator('.cinder-grouped-list__group')
    .evaluate((list) => list.scrollWidth - list.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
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

test('an action with no subtitle under it stays beside the name', async ({ page }) => {
  await open(page);
  const row = page.getByTestId('action-bare-350');
  const title = (await row.locator('.cinder-grouped-list-item__title').boundingBox())!;
  const action = (await row.locator('.cinder-grouped-list-item__action').boundingBox())!;
  expect(action.x).toBeGreaterThanOrEqual(title.x + title.width - 1);
  expect(action.y).toBeLessThan(title.y + title.height);
});

test('a subtitle beside an action keeps a line of its own under the distance', async ({ page }) => {
  await open(page);
  for (const testId of ['action-280', 'action-350']) {
    const row = page.getByTestId(testId);
    const distance = (await row.locator('.cinder-grouped-list-item__trailing').boundingBox())!;
    const subtitle = (await row.locator('.cinder-grouped-list-item__subtitle').boundingBox())!;
    expect(subtitle.y, testId).toBeGreaterThanOrEqual(distance.y + distance.height - 1);
  }
});

/** The bottom line each row of a list draws, and the space between one row's text and the next's. */
function rowLines(page: Page, testId: string) {
  return page.getByTestId(testId).evaluate((host) => {
    const contents = [
      ...host.querySelectorAll<HTMLElement>(
        '.cinder-grouped-list-item__content, .cinder-grouped-list__add-form',
      ),
    ];
    const widths = contents.map((content) => getComputedStyle(content).borderBlockEndWidth);
    const texts = [
      ...host.querySelectorAll(
        '.cinder-grouped-list-item__text, .cinder-grouped-list-item__heading',
      ),
    ]
      .filter((element) => getComputedStyle(element).display !== 'contents')
      .map((element) => element.getBoundingClientRect());
    const gaps = texts.slice(1).map((box, index) => box.top - texts[index]!.bottom);
    return { widths, gaps };
  });
}

for (const forcedColors of ['none', 'active'] as const) {
  test(`a list with divided={false} draws no lines and keeps its rows apart (forced colors ${forcedColors})`, async ({
    page,
  }) => {
    await page.emulateMedia({ forcedColors });
    await open(page);
    for (const testId of ['undivided-timed', 'undivided-kinds']) {
      const { widths, gaps } = await rowLines(page, testId);
      expect(widths.length, testId).toBeGreaterThan(3);
      expect(new Set(widths), testId).toEqual(new Set(['0px']));
      for (const gap of gaps) expect(gap, testId).toBeGreaterThanOrEqual(24);
    }
    const divided = await rowLines(page, 'timed-350');
    expect(new Set(divided.widths)).toEqual(new Set(['1px']));
  });
}

test('a click on the stale marker of a linked row reaches the row’s link', async ({ page }) => {
  await open(page);
  await expect(
    page.getByTestId('labelled').locator('.cinder-grouped-list-item__stale'),
  ).toHaveAttribute('title', 'Last checked 11 weeks ago. Hours may have changed.');
  for (const testId of ['labelled', 'labelled-untimed']) {
    const marker = page.getByTestId(testId).locator('.cinder-grouped-list-item__stale');
    const atCenter = await marker.evaluate((element) => {
      element.scrollIntoView({ block: 'center' });
      const box = element.getBoundingClientRect();
      const found = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return found?.getAttribute('class');
    });
    expect(atCenter, testId).toBe('cinder-grouped-list-item__link');
  }
});

test('a narrow photo row’s subtitle takes the width under the photo, clear of the chevron', async ({
  page,
}) => {
  await open(page);
  const row = page.getByTestId('photo-280');
  const subtitle = row.locator('.cinder-grouped-list-item__subtitle');
  const box = (await subtitle.boundingBox())!;
  const photo = (await row.locator('.cinder-grouped-list-item__photo').boundingBox())!;
  const chevron = (await row.locator('.cinder-grouped-list-item__chevron svg').boundingBox())!;
  const lineHeight = await subtitle.evaluate((element) =>
    Number.parseFloat(getComputedStyle(element).lineHeight),
  );
  expect(Math.round(box.height / lineHeight)).toBeLessThanOrEqual(3);
  expect(box.x + box.width).toBeGreaterThanOrEqual(photo.x + photo.width - 1);
  expect(box.x + box.width).toBeLessThanOrEqual(chevron.x);
  expect(box.y).toBeGreaterThanOrEqual(photo.y + photo.height - 1);
});

for (const testId of ['suggested-280', 'suggested-350', 'suggested-720']) {
  test(`in ${testId} “Suggested” has a line of its own, and the window and distance align with the name`, async ({
    page,
  }) => {
    await open(page);
    const row = page.getByTestId(testId);
    const box = async (name: string) =>
      (await row.locator(`.cinder-grouped-list-item__${name}`).boundingBox())!;
    const suggested = await box('suggested');
    const title = await box('title');
    const window = await box('lead-window');
    const distance = await box('trailing');
    expect(suggested.y + suggested.height).toBeLessThanOrEqual(title.y + 0.5);
    expect(suggested.y).toBeGreaterThanOrEqual((await row.boundingBox())!.y);
    expect(Math.abs(window.y - title.y)).toBeLessThanOrEqual(2);
    // At 280px the distance moves under the name when the two would not fit on one line.
    if (testId !== 'suggested-280') expect(Math.abs(distance.y - title.y)).toBeLessThanOrEqual(2);
  });
}

/**
 * How far short of the group's end edge each box of one row stops, in whole pixels. Every one is a
 * box whose end the layout sets, never where a line of text happens to end, which the fonts decide.
 * `content` is the edge the row's padding leaves; `column` is the box the subtitle's lines fill.
 */
function endInsets(page: Page, testId: string) {
  return page.getByTestId(testId).evaluate((row) => {
    const group = row.closest('.cinder-grouped-list__group');
    const content = row.querySelector('.cinder-grouped-list-item__content');
    if (group === null || content === null) throw new Error('The row stands in no group');
    const edge = group.getBoundingClientRect().right;
    const part = (name: string) => row.querySelector(`.cinder-grouped-list-item__${name}`);
    const inset = (name: string) => {
      const box = part(name)?.getBoundingClientRect();
      return box === undefined ? undefined : Math.round(edge - box.right);
    };
    const style = getComputedStyle(content);
    const padding = parseFloat(style.paddingRight) + parseFloat(style.borderRightWidth);
    // A wide row's column is the text column; a narrow one dissolves it into the heading.
    const column = getComputedStyle(part('text')!).display === 'contents' ? 'heading' : 'text';
    return {
      content: Math.round(edge - content.getBoundingClientRect().right + padding),
      column: inset(column),
      trailing: inset('trailing'),
      action: inset('action'),
      actions: inset('actions'),
    };
  });
}

// COR-3595: a time-led row with no chevron ends its text as far from the group's edge as it starts.
test('in a 358px group a time-led row with no chevron ends its text 16px from the edge', async ({
  page,
}) => {
  await open(page);
  expect(await endInsets(page, 'edge-open-358')).toMatchObject({
    content: 16,
    column: 16,
    trailing: 16,
  });
  expect(await endInsets(page, 'edge-open-bare-358')).toMatchObject({ content: 16, column: 16 });
});

test('in a wide group a time-led row with no chevron ends its text 16px from the edge', async ({
  page,
}) => {
  await open(page);
  // The text column ends before the distance, so only a row with none takes it to the end.
  expect(await endInsets(page, 'edge-open-720')).toMatchObject({ content: 16, trailing: 16 });
  expect(await endInsets(page, 'edge-open-bare-720')).toMatchObject({ content: 16, column: 16 });
});

test('rows with a chevron, its column or an action, and rows not time-led, keep their edges', async ({
  page,
}) => {
  await open(page);
  for (const width of [358, 720]) {
    for (const kind of ['chevron', 'column']) {
      expect(await endInsets(page, `edge-${kind}-${width}`), `${kind} ${width}`).toMatchObject({
        content: 36,
        trailing: 36,
      });
    }
  }
  expect(await endInsets(page, 'edge-action-358')).toMatchObject({
    content: 8,
    trailing: 64,
    action: 8,
  });
  expect(await endInsets(page, 'edge-action-720')).toMatchObject({ trailing: 64, action: 8 });
  // COR-3637: a narrow row's text actions end it 16px from the edge, with a gap above them.
  expect(await endInsets(page, 'edge-actions-358')).toMatchObject({
    content: 16,
    trailing: 16,
    actions: 16,
  });
  const actionsGap = await page.getByTestId('edge-actions-358').evaluate((row) => {
    const box = (name: string) =>
      row.querySelector(`.cinder-grouped-list-item__${name}`)!.getBoundingClientRect();
    return box('actions').top - box('subtitle').bottom;
  });
  expect(actionsGap).toBeCloseTo(8, 0);
  expect(await endInsets(page, 'edge-actions-720')).toMatchObject({ content: 8, actions: 8 });
  expect(await endInsets(page, 'edge-plain-358')).toMatchObject({ content: 8, trailing: 8 });
  expect(await endInsets(page, 'edge-plain-720')).toMatchObject({ content: 8, trailing: 8 });
});
