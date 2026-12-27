/// <reference lib="dom" />
/**
 * COR-3628: `GroupedList timeColumn="widest"` sizes one time column to the widest window or caption
 * of the whole list, in server HTML that is never hydrated, in both writing directions.
 */

import { environmentConfiguration } from '@lostgradient/testing/environment-configuration';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page } from '@playwright/test';

import {
  openServerRenderedPage,
  renderServerPage,
  type ServerRenderedPage,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';

const SOURCE = new URL('./server-rendered/time-column.svelte', import.meta.url).pathname;
const DIRECTIONS = ['ltr', 'rtl'] as const;
const rendered = new Map<string, ServerRenderedPage>();

test.use({ javaScriptEnabled: false });

test.beforeAll(async () => {
  for (const direction of DIRECTIONS) {
    rendered.set(direction, await renderServerPage(SOURCE, { direction }));
  }
});

/** Each timed row's own column width, its name's inline start, and the text its column holds. */
function readRows(page: Page, testId: string) {
  return page.getByTestId(testId).evaluate((box) => {
    const list = box.querySelector('ul, .cinder-skeleton-wrapper') ?? box;
    const rows = [...list.querySelectorAll('.cinder-grouped-list-item--timed')].filter(
      (row) => row.parentElement?.closest('.cinder-grouped-list-item') === null,
    );
    return rows.map((row) => {
      // A `widest` row draws its lead beside its content, any other row inside it.
      const lead = row.querySelector(
        ':scope > .cinder-grouped-list-item__lead, :scope > * > .cinder-grouped-list-item__lead',
      )!;
      const columnEnd = Number.parseFloat(getComputedStyle(lead).paddingInlineEnd);
      const title = row.querySelector('.cinder-grouped-list-item__title')!;
      const rightToLeft = getComputedStyle(row).direction === 'rtl';
      const titleBox = title.getBoundingClientRect();
      const leadBox = lead.getBoundingClientRect();
      const rowBox = row.getBoundingClientRect();
      const widestText = Math.max(
        ...[...lead.children].map((part) => {
          const range = document.createRange();
          range.selectNodeContents(part);
          return range.getBoundingClientRect().width;
        }),
      );
      return {
        column: leadBox.width - columnEnd,
        widestText,
        nameStart: rightToLeft ? rowBox.right - titleBox.right : titleBox.left - rowBox.left,
        nameGap:
          (rightToLeft ? leadBox.left - titleBox.right : titleBox.left - leadBox.right) + columnEnd,
        // How far the photo and the action end from the row's own end.
        endGaps: ['photo', 'action'].flatMap((part) => {
          const found = row.querySelector(`.cinder-grouped-list-item__${part}`);
          if (found === null) return [];
          const box = found.getBoundingClientRect();
          return [rightToLeft ? box.left - rowBox.left : rowBox.right - box.right];
        }),
        photoWidth: row.querySelector('.cinder-grouped-list-item__photo')?.getBoundingClientRect()
          .width,
        overflows: row.scrollWidth > row.clientWidth + 0.5,
      };
    });
  });
}

for (const direction of DIRECTIONS) {
  for (const width of [360, 720]) {
    test(`the list's time column holds its widest text at ${width}px (${direction})`, async ({
      page,
    }) => {
      await resizeAndSettle(page, { width: 900, height: 900 });
      await openServerRenderedPage(page, rendered.get(direction)!, {
        path: `/server-rendered/time-column-${direction}`,
      });

      const rows = await readRows(page, `widest-${width}`);
      expect(rows).toHaveLength(4);
      const widest = Math.max(...rows.map((row) => row.widestText));
      for (const row of rows) {
        expect(row.column, 'one column for every row').toBeCloseTo(rows[0]!.column, 0);
        // The column holds its widest text, and is never under 6rem less its 12px gap. At 360px
        // the long window breaks, and whether its half fills that floor depends on the font.
        expect(row.column, 'as wide as the widest text').toBeCloseTo(Math.max(widest, 84), 0);
        expect(row.nameStart, 'the names line up').toBeCloseTo(rows[0]!.nameStart, 0);
        expect(row.nameGap, 'the name clears the column').toBeCloseTo(12, 0);
        expect(row.overflows).toBe(false);
      }

      // The photo keeps its size, and the last of the photo and the action ends the row.
      const photoRow = rows[2]!;
      expect(photoRow.photoWidth).toBeGreaterThanOrEqual(40);
      expect(Math.min(...photoRow.endGaps)).toBeCloseTo(8, 0);

      const [minimum] = await readRows(page, `minimum-${width}`);
      // A narrow box caps the page's minimum at what leaves the name its own.
      expect(minimum!.column).toBeCloseTo(width === 360 ? 164 : 176, 0);
      const [skeleton] = await readRows(page, `skeleton-${width}`);
      expect(skeleton!.column).toBeCloseTo(minimum!.column, 0);

      // A list inside a row keeps its own fixed column; the outer one sizes to its own window.
      const [outer] = await readRows(page, `nested-${width}`);
      expect(outer!.column).toBeCloseTo(outer!.widestText, 0);
      const inner = await page
        .getByRole('list', { name: `Inner ${width}` })
        .locator('.cinder-grouped-list-item__lead')
        .boundingBox();
      // The inner row is narrower than the outer one, but wide enough for its own wide column here.
      expect(inner?.width).toBeCloseTo(width === 360 ? 100 : 112, 0);

      // A list that doesn't ask keeps the fixed column: its default, or the page's width. The
      // 360px box draws the narrow row, the 720px box the wide one.
      const [plain] = await readRows(page, `default-${width}`);
      expect(plain!.column).toBeCloseTo(width === 360 ? 100 : 112, 0);
      const [fixed] = await readRows(page, `fixed-${width}`);
      expect(fixed!.column).toBeCloseTo(144, 0);
    });
  }
}

/** Each row's separator, in its two halves: the lead's and the content's. */
function readSeparators(page: Page, testId: string) {
  return page.getByTestId(testId).evaluate((box) =>
    [...box.querySelectorAll('.cinder-grouped-list-item')].map((row) =>
      ['lead', 'content'].map((part) => {
        const style = getComputedStyle(row.querySelector(`.cinder-grouped-list-item__${part}`)!);
        return `${style.borderBottomWidth} ${style.borderBottomColor}`;
      }),
    ),
  );
}

test('a row draws one separator in forced colors', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' });
  await openServerRenderedPage(page, rendered.get('ltr')!, {
    path: '/server-rendered/time-column-ltr',
  });

  const divided = await readSeparators(page, 'widest-720');
  for (const [lead, content] of divided) expect(lead).toBe(content);
  // An undivided list draws none.
  for (const [lead] of await readSeparators(page, 'undivided-720')) expect(lead).toMatch(/^0px /);
});

test('a one-line linked row sits where it does in a fixed column', async ({ page }) => {
  await resizeAndSettle(page, { width: 900, height: 900 });
  await openServerRenderedPage(page, rendered.get('ltr')!, {
    path: '/server-rendered/time-column-ltr',
  });

  for (const width of [360, 720]) {
    const [widest, fixed] = await Promise.all(
      ['widest', 'fixed'].map((mode) =>
        page
          .getByTestId(`one-${mode}-${width}`)
          .evaluate((box) =>
            [...box.querySelectorAll('.cinder-grouped-list-item')].flatMap((row) =>
              ['title', 'lead-window'].map(
                (part) =>
                  row.querySelector(`.cinder-grouped-list-item__${part}`)!.getBoundingClientRect()
                    .top - row.getBoundingClientRect().top,
              ),
            ),
          ),
      ),
    );
    for (const [index, part] of [
      'name',
      'window',
      'captioned name',
      'captioned window',
    ].entries()) {
      expect(widest![index], `${part} at ${width}px`).toBeCloseTo(fixed![index]!, 0);
    }
  }
});

const NARROW = new URL('./server-rendered/time-column-narrow.svelte', import.meta.url).pathname;
const WIDTHS = [288, 358, 424, 480, 720];
const LISTS = ['short', 'long', 'photo', 'glyph', 'minimum'];
const narrow = new Map<string, ServerRenderedPage>();

test.beforeAll(async () => {
  narrow.set('plain', await renderServerPage(NARROW, { zoom: false }));
  narrow.set('zoom', await renderServerPage(NARROW, { zoom: true }));
});

async function openNarrow(page: Page, size: string): Promise<void> {
  await resizeAndSettle(page, { width: 900, height: 900 });
  await openServerRenderedPage(page, narrow.get(size)!, {
    path: `/server-rendered/time-column-narrow-${size}`,
  });
}

/** What each row of one list draws: its words, its parts and whether anything leaves the list. */
function readNarrow(page: Page, testId: string) {
  return page.getByTestId(testId).evaluate((box) => {
    const list = box.querySelector('ul')!;
    const listBox = list.getBoundingClientRect();
    return [...list.querySelectorAll(':scope > li')].map((row) => {
      const part = (name: string) => row.querySelector(`.cinder-grouped-list-item__${name}`);
      const rect = (name: string) => part(name)?.getBoundingClientRect();
      // Words that take more than one line box, in the name and in each half of the window.
      const broken = (element: Element, pattern: RegExp) => {
        const found: string[] = [];
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          for (const match of node.textContent!.matchAll(pattern)) {
            const range = document.createRange();
            range.setStart(node, match.index);
            range.setEnd(node, match.index + match[0].length);
            if (range.getClientRects().length > 1) found.push(match[0]);
          }
        }
        return found;
      };
      const title = rect('title')!;
      const window_ = part('lead-window')!;
      const lead = rect('lead')!;
      const stale = rect('stale');
      const value = rect('trailing');
      const photo = rect('photo');
      const outside = [...row.querySelectorAll('*')].filter((element) => {
        const found = element.getBoundingClientRect();
        return (
          found.width > 1 && (found.right > listBox.right + 0.5 || found.left < listBox.left - 0.5)
        );
      });
      const overlaps =
        lead.right > title.left + 0.5 &&
        title.right > lead.left + 0.5 &&
        rect('lead-window')!.bottom > title.top + 0.5 &&
        title.bottom > rect('lead-window')!.top + 0.5;
      return {
        brokenName: broken(part('title')!, /\S+/g),
        brokenWindow: broken(window_, /[^–]+–?/g),
        windowText: window_.textContent,
        windowHeight: rect('lead-window')!.height,
        beside: title.left >= lead.right - 0.5,
        above: lead.bottom <= title.top + 0.5,
        overlaps,
        outside: outside.map((element) => element.getAttribute('class')),
        metaApart: stale && value ? Math.abs(stale.top - value.top) : 0,
        // The name's box must not run into the photo or the button beside it.
        collides: ['photo', 'action'].filter((name) => {
          const other = rect(name);
          return (
            other !== undefined &&
            other.top < title.bottom &&
            other.bottom > title.top &&
            title.right > other.left + 0.5
          );
        }),
        valueCut: [part('trailing')].some(
          (found) => found !== null && found.scrollWidth > found.clientWidth,
        ),
        photo: photo && {
          width: photo.width,
          fromEnd: row.getBoundingClientRect().right - photo.right,
          onNameLine: photo.top < title.bottom,
        },
      };
    });
  });
}

for (const size of ['plain', 'zoom']) {
  const rem = size === 'zoom' ? 32 : 16;
  for (const width of size === 'zoom' ? [288, 390, 424, 480, 720] : WIDTHS) {
    test(`a ${width}px widest list keeps its words whole at ${size} text`, async ({ page }) => {
      await openNarrow(page, size);
      for (const list of LISTS) {
        const rows = await readNarrow(page, `${list}-${width}`);
        for (const [index, row] of rows.entries()) {
          const which = `${list} row ${index}`;
          expect.soft(row.brokenName, `${which}: name words`).toEqual([]);
          expect.soft(row.brokenWindow, `${which}: window halves`).toEqual([]);
          expect.soft(row.outside, `${which}: overflow`).toEqual([]);
          expect.soft(row.overlaps, `${which}: time over name`).toBe(false);
          expect.soft(row.collides, `${which}: name over photo or button`).toEqual([]);
          expect.soft(row.metaApart, `${which}: age and value`).toBeLessThan(6);
          expect.soft(row.valueCut, `${which}: value cut off`).toBe(false);
          // The name is beside the time or under it, and `brokenName` above holds its words.
          expect.soft(row.beside || row.above, `${which}: placed`).toBe(true);
          if (row.photo) {
            expect.soft(row.photo.width, `${which}: photo`).toBeGreaterThanOrEqual(3 * rem - 0.5);
            if (size === 'plain' && width >= 358) {
              expect.soft(row.photo.onNameLine, `${which}: photo line`).toBe(true);
              expect.soft(row.photo.fromEnd, `${which}: photo end`).toBeLessThan(40);
            }
          }
          if (size === 'zoom' && width <= 390) {
            expect.soft(row.above, `${which}: large text stacks`).toBe(true);
          }
          if (size === 'plain' && (list === 'short' || width === 720)) {
            expect.soft(row.beside, `${which}: side by side`).toBe(true);
          }
          if (width === 720 && size === 'plain') {
            expect.soft(row.windowHeight, `${which}: one line`).toBeLessThan(32);
          }
        }
      }
      const [long] = await readNarrow(page, `long-${width}`);
      expect(long!.windowText).toBe('10:30 pm–12:30 am');
    });
  }
}

// COR-3637: a button shares the name's baseline, and a wider font than CI's breaks no word, puts no
// row past its list and drops no button under its name.

const WIDE_FONT = new URL('./server-rendered/time-column-wide-font.svelte', import.meta.url)
  .pathname;
/** `CINDER_WIDE_FONT=verdana` draws Verdana itself, on a host that has it. */
const VERDANA = environmentConfiguration().cinderWideFont === 'verdana';
/** "Fern and Fig Neighborhood Kitchen" in Verdana at 16px, in CSS pixels. */
const VERDANA_NAME_WIDTH = 283;
/** At least Verdana's width, and wide enough that "Neighborhood" broke before the fix. */
const LETTER_SPACING = '0.08em';
const WIDE_LISTS = ['image-save', 'image-long-save', 'image-suggested', 'image-suggested-save'];
const wide = new Map<string, ServerRenderedPage>();

test.beforeAll(async () => {
  for (const size of ['plain', 'zoom']) {
    const props = { verdana: VERDANA, spacing: LETTER_SPACING, zoom: size === 'zoom' };
    wide.set(size, await renderServerPage(WIDE_FONT, props));
  }
});

async function openWide(page: Page, size = 'plain'): Promise<void> {
  await resizeAndSettle(page, { width: 900, height: 900 });
  await openServerRenderedPage(page, wide.get(size)!, {
    path: `/server-rendered/time-column-wide-font-${size}`,
  });
}

test('a button’s label shares the name’s first baseline', async ({ page }) => {
  await openWide(page);
  for (const timeColumn of ['fixed', 'widest']) {
    for (const width of [300, 358, 720]) {
      const offsets = await page.getByTestId(`baseline-${timeColumn}-${width}`).evaluate((box) =>
        [...box.querySelectorAll('.cinder-grouped-list-item')].map((row) => {
          /** Where the first line of an element's text sits: an empty box in it ends there. */
          const baseline = (part: string) => {
            const element = row.querySelector(part)!;
            const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
            let text = walker.nextNode() as Text;
            while (text.textContent.trim() === '') text = walker.nextNode() as Text;
            const line = document.createElement('span');
            const mark = document.createElement('span');
            mark.style.cssText = 'display: inline-block; inline-size: 0; block-size: 0';
            text.replaceWith(line);
            line.append(mark, text);
            const at = mark.getBoundingClientRect().bottom;
            line.replaceWith(text);
            return at;
          };
          return (
            baseline('.cinder-grouped-list-item__action') -
            baseline('.cinder-grouped-list-item__title')
          );
        }),
      );
      expect(offsets).toHaveLength(3);
      for (const [index, offset] of offsets.entries()) {
        expect
          .soft(Math.abs(offset), `${timeColumn} ${width}px row ${index}: ${offset}`)
          .toBeLessThanOrEqual(1);
      }
    }
  }
});

test('in Verdana’s width a 352px list breaks no word and keeps its button by the name', async ({
  page,
}) => {
  await openWide(page);
  const nameWidth = await page
    .getByTestId('name-width')
    .evaluate((name) => name.getBoundingClientRect().width);
  // Only the stand-in has a width to prove: Verdana is as wide as the host draws it.
  if (!VERDANA) {
    expect(nameWidth, 'the text is at least as wide as in Verdana').toBeGreaterThanOrEqual(
      VERDANA_NAME_WIDTH - 0.5,
    );
  }
  for (const testId of WIDE_LISTS) {
    const row = await page.getByTestId(testId).evaluate((box) => {
      const item = box.querySelector('.cinder-grouped-list-item')!;
      const part = (name: string) => item.querySelector(`.cinder-grouped-list-item__${name}`);
      const broken: string[] = [];
      for (const name of ['title', 'subtitle', 'lead-caption', 'suggested']) {
        const element = part(name);
        if (element === null) continue;
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
          for (const match of node.textContent!.matchAll(/\S+/g)) {
            const range = document.createRange();
            range.setStart(node, match.index);
            range.setEnd(node, match.index + match[0].length);
            if (range.getClientRects().length > 1) broken.push(match[0]);
          }
        }
      }
      const title = part('title')!.getBoundingClientRect();
      const action = part('action')?.getBoundingClientRect();
      return {
        broken,
        beside:
          action === undefined ||
          (action.left >= title.right - 0.5 && action.top < title.bottom - 0.5),
      };
    });
    expect.soft(row.broken, `${testId}: broken words`).toEqual([]);
    expect.soft(row.beside, `${testId}: button beside the name`).toBe(true);
  }
});

for (const size of ['plain', 'zoom']) {
  test(`in Verdana’s width no row is wider than its list from 240px up (${size} text)`, async ({
    page,
  }) => {
    await openWide(page, size);
    const widths = Array.from({ length: 61 }, (_, index) => 240 + index * 8);
    const failures = await page.evaluate(
      ({ lists, widths }) =>
        lists.flatMap((testId) => {
          const box = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!;
          const at = widths.filter((width) => {
            box.style.inlineSize = `${width}px`;
            const list = box.querySelector('ul')!;
            const row = list.querySelector('li')!;
            const bounds = row.getBoundingClientRect();
            const own = list.getBoundingClientRect();
            return (
              list.scrollWidth > list.clientWidth ||
              bounds.right > own.right + 0.5 ||
              bounds.left < own.left - 0.5 ||
              [...row.querySelectorAll('*')].some((element) => {
                const rect = element.getBoundingClientRect();
                return (
                  rect.width > 0 && (rect.right > own.right + 0.5 || rect.left < own.left - 0.5)
                );
              })
            );
          });
          return at.length === 0
            ? []
            : [`${testId} at ${at[0]}–${at.at(-1)}px (${at.length} widths)`];
        }),
      { lists: WIDE_LISTS, widths },
    );
    expect(failures).toEqual([]);
  });
}

test('at 200% text a button that wraps keeps the row’s padding under it', async ({ page }) => {
  await openWide(page, 'zoom');
  for (const testId of ['image-save', 'image-long-save', 'image-suggested-save']) {
    for (const width of [352, 390]) {
      const gaps = await page.getByTestId(testId).evaluate((box, width) => {
        box.style.inlineSize = `${width}px`;
        const rect = (name: string) =>
          box.querySelector(`.cinder-grouped-list-item__${name}`)!.getBoundingClientRect();
        const row = box.querySelector('.cinder-grouped-list-item')!.getBoundingClientRect();
        const button = box
          .querySelector('.cinder-grouped-list-item__action .cinder-button')!
          .getBoundingClientRect();
        return {
          wrapped: button.top >= rect('title').bottom - 0.5,
          above: button.top - rect('heading').bottom,
          below: row.bottom - button.bottom,
        };
      }, width);
      const which = `${testId} at ${width}px`;
      expect.soft(gaps.wrapped, `${which}: the button is under the name`).toBe(true);
      // The row's own block padding is 0.625rem, 20px at this text size.
      expect.soft(gaps.below, `${which}: under the button`).toBeGreaterThanOrEqual(19.5);
      // A "Suggested" row keeps no room above its button for that word once it has wrapped.
      expect.soft(gaps.above, `${which}: over the button`).toBeLessThanOrEqual(24);
    }
  }
});

test('each separator is as visible in forced colors as a fixed list’s', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' });
  await resizeAndSettle(page, { width: 900, height: 900 });
  await openServerRenderedPage(page, rendered.get('ltr')!, {
    path: '/server-rendered/time-column-ltr',
  });

  /** The colour painted on each row's bottom line, in the middle of each half. */
  const painted = async (testId: string) => {
    const rows = page.getByTestId(testId).locator('.cinder-grouped-list-item');
    const found: string[][] = [];
    for (const row of await rows.all()) {
      await row.scrollIntoViewIfNeeded();
      const halves: string[] = [];
      for (const half of ['lead', 'content']) {
        const box = (await row.locator(`.cinder-grouped-list-item__${half}`).boundingBox())!;
        const bottom = (await row.boundingBox())!;
        const image = await page.screenshot({
          clip: { x: box.x + box.width / 2, y: bottom.y + bottom.height - 1, width: 1, height: 1 },
        });
        halves.push(image.toString('base64'));
      }
      found.push(halves);
    }
    return found;
  };

  const widest = await painted('one-widest-720');
  const fixed = await painted('one-fixed-720');
  expect(widest[0]![0], 'the lead half is painted as the content half').toBe(widest[0]![1]);
  expect(widest.map((halves) => halves[1])).toEqual(fixed.map((halves) => halves[1]));
  expect(widest[0]![0], 'a line, not the surface').not.toBe(widest[1]![0]);
});
