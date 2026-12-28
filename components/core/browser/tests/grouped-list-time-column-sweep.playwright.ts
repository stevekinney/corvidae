/// <reference lib="dom" />
/**
 * COR-3628: a row of a `timeColumn="widest"` list is never wider than its list, whatever its slots
 * hold. Every combination of slots, at every width from a small phone to a tablet, in server HTML
 * that is never hydrated.
 */

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test } from '@playwright/test';

import {
  openServerRenderedPage,
  renderServerPage,
  type ServerRenderedPage,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';

const SOURCE = new URL('./server-rendered/time-column-sweep.svelte', import.meta.url).pathname;
const SIZES = [
  ['plain', {}],
  ['zoom', { zoom: true }],
] as const;
const WIDTHS = Array.from({ length: 66 }, (_, index) => 240 + index * 8);
const rendered = new Map<string, ServerRenderedPage>();

test.use({ javaScriptEnabled: false });

test.beforeAll(async () => {
  for (const [size, props] of SIZES) {
    rendered.set(size, await renderServerPage(SOURCE, props));
  }
});

for (const [size] of SIZES) {
  test(`no row is wider than its list (${size} text)`, async ({ page }) => {
    await resizeAndSettle(page, { width: 900, height: 900 });
    await openServerRenderedPage(page, rendered.get(size)!, {
      path: `/server-rendered/time-column-sweep-${size}`,
    });

    await expect(page.locator('html')).toHaveCSS('font-size', size === 'zoom' ? '32px' : '16px');

    const failures = await page.evaluate(
      ({ widths, plain }) => {
        const boxes = [
          ...document.querySelectorAll<HTMLElement>('.sweep:not([data-testid^="skeleton"])'),
        ];
        const found = new Map<string, string[]>();
        // All the boxes are on one page, so a read after a write lays out all of them. Each width
        // therefore writes to every box before reading any: the time then grows with the widths,
        // never with the boxes times their words (COR-3674).
        const cases = boxes.map((box) => {
          const list = box.querySelector('ul')!;
          const row = list.querySelector('li')!;
          const title = row.querySelector<HTMLElement>('.cinder-grouped-list-item__title')!;
          // A word is measured alone on one line, so one already broken counts in full.
          const words: Range[] = [];
          const probes: HTMLSpanElement[] = [];
          const walker = document.createTreeWalker(title, NodeFilter.SHOW_TEXT);
          for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
            for (const match of node.textContent!.matchAll(/\S+/g)) {
              const range = document.createRange();
              range.setStart(node, match.index);
              range.setEnd(node, match.index + match[0].length);
              words.push(range);
              const probe = document.createElement('span');
              probe.textContent = match[0];
              probe.style.cssText = 'position: absolute; white-space: nowrap';
              probes.push(probe);
            }
          }
          return {
            name: box.dataset['testid']!,
            list,
            row,
            title,
            words,
            probes,
            lead: row.querySelector('.cinder-grouped-list-item__lead')!,
            content: row.querySelector('.cinder-grouped-list-item__content')!,
            heading: row.querySelector('.cinder-grouped-list-item__heading')!,
            meta: row.querySelector<HTMLElement>('.cinder-grouped-list-item__meta')!,
            action: row.querySelector('.cinder-grouped-list-item__action'),
            eyebrow: row.querySelector('.cinder-grouped-list-item__suggested'),
          };
        });
        const titles = cases.map((item) => item.title);
        const values = cases.map((item) => item.meta);
        const oneLine = (elements: HTMLElement[]) => {
          for (const element of elements) {
            element.style.cssText =
              'flex: none; inline-size: max-content; min-inline-size: 0; max-inline-size: none; white-space: nowrap';
          }
          const taken = elements.map((element) => element.getBoundingClientRect().width);
          for (const element of elements) element.style.cssText = '';
          return taken;
        };
        const longestWords = () => {
          for (const item of cases) item.title.append(...item.probes);
          const longest = cases.map((item) =>
            Math.max(0, ...item.probes.map((probe) => probe.getBoundingClientRect().width)),
          );
          for (const item of cases) for (const probe of item.probes) probe.remove();
          return longest;
        };
        for (const width of widths) {
          for (const box of boxes) box.style.inlineSize = `${width}px`;
          // Everything that depends on no probe or one-line style is read first.
          const floor = 5 * Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
          const readings = cases.map((item) => {
            const { list, row, title, lead, content, heading, meta, action, eyebrow } = item;
            const scrolls = list.scrollWidth !== list.clientWidth;
            const bounds = row.getBoundingClientRect();
            const passesEnd = [...row.querySelectorAll('*')].some((element) => {
              const rect = element.getBoundingClientRect();
              return (
                rect.width > 0 && (rect.right > bounds.right + 0.5 || rect.left < bounds.left - 0.5)
              );
            });
            const column = lead.getBoundingClientRect();
            const leavesColumn = [...lead.querySelectorAll('*')].some((element) => {
              const rect = element.getBoundingClientRect();
              return (
                rect.width > 0 && (rect.left < column.left - 0.5 || rect.right > column.right + 0.5)
              );
            });
            let overSuggested = false;
            if (action !== null && eyebrow !== null) {
              const one = action.getBoundingClientRect();
              const two = eyebrow.getBoundingClientRect();
              overSuggested =
                one.left < two.right - 0.5 &&
                two.left < one.right - 0.5 &&
                one.top < two.bottom - 0.5 &&
                two.top < one.bottom - 0.5;
            }
            const contentStyle = getComputedStyle(content);
            const nameBox = title.getBoundingClientRect();
            return {
              scrolls,
              passesEnd,
              leavesColumn,
              overSuggested,
              room:
                content.clientWidth -
                Number.parseFloat(contentStyle.paddingLeft) -
                Number.parseFloat(contentStyle.paddingRight),
              space: heading.getBoundingClientRect().width,
              gap: Number.parseFloat(getComputedStyle(heading).columnGap),
              nameBox,
              line: Number.parseFloat(getComputedStyle(title).lineHeight),
              metaTop: meta.getBoundingClientRect().top,
              metaTops: [...meta.children].map((part) => part.getBoundingClientRect().top),
              windowTops: [
                ...lead.querySelectorAll('.cinder-grouped-list-item__lead-window-part'),
              ].map((part) => part.getBoundingClientRect().top),
              brokenWords: item.words.filter((range) => range.getClientRects().length > 1).length,
              actionTop: action?.getBoundingClientRect().top,
            };
          });
          // Then each thing that needs a style of its own, for every box together.
          const longest = longestWords();
          const titleLines = oneLine(titles);
          const valueLines = plain ? oneLine(values) : [];
          for (const [index, item] of cases.entries()) {
            const { name, action } = item;
            const read = readings[index]!;
            const longestWord = longest[index]!;
            const fail = (problem: string) =>
              found.set(`${problem}: ${name}`, [
                ...(found.get(`${problem}: ${name}`) ?? []),
                String(width),
              ]);
            const { space, nameBox, metaTop } = read;
            if (read.scrolls) fail('list scrolls');
            if (read.passesEnd) fail('passes the row end');
            // The time stays inside its column, so it never runs under the leading slot.
            if (read.leavesColumn) fail('time leaves its column');
            if (read.overSuggested) fail('button over Suggested');
            // Beside its value a name keeps 5rem, or all of itself when that is less, so a name of
            // short words never shrinks to one of them.
            if (
              metaTop < nameBox.bottom - 1 &&
              nameBox.width < Math.min(floor, titleLines[index]!) - 0.5
            )
              fail('name crushed beside its value');
            // Enlarged, a name keeps its longest word whole where its row can hold it, and
            // beside a button it still gets 6rem.
            if (!plain) {
              if (action !== null && space < Math.min(6 * 32, read.room) - 0.5)
                fail('name is a sliver');
              if (nameBox.width < Math.min(space, longestWord) - 0.5)
                fail('name narrower than a word');
              continue;
            }
            // At the default text size a short window is on one line.
            if (!name.includes(' long') && new Set(read.windowTops).size > 1)
              fail('short window splits');
            // At the default text size there is room for every word of an ordinary name.
            // The age and value share the name's first line wherever its longest word, or 5rem if
            // that is more, fits beside them, and otherwise move under it together.
            const needed =
              Math.min(space, Math.max(longestWord, floor)) + read.gap + valueLines[index]!;
            if (needed <= space - 0.5) {
              if (metaTop >= nameBox.top + read.line) fail('value off the name line');
            } else if (needed > space + 0.5) {
              // Together means on one line, wherever the column can hold the two on one.
              const apart = Math.max(...read.metaTops) - Math.min(...read.metaTops) > 6;
              if (metaTop < nameBox.bottom - 1 || (apart && valueLines[index]! <= space))
                fail('value not under the name together');
            }
            // Only a word wider than the whole text column may break: no row holds it.
            for (let word = 0; longestWord <= space && word < read.brokenWords; word += 1) {
              fail('breaks a word');
            }
            // A single button stays beside the name.
            if (read.actionTop !== undefined && read.actionTop >= nameBox.bottom)
              fail('button under the name');
          }
        }
        return [...found].map(
          ([problem, at]) => `${problem} at ${at[0]}–${at.at(-1)}px (${at.length} widths)`,
        );
      },
      { widths: WIDTHS, plain: size === 'plain' },
    );

    expect(failures).toEqual([]);
  });
}

// A placeholder that stays in two columns where its rows stack puts the name in a sliver, which
// then jumps across the row when the rows arrive.
for (const [size] of SIZES) {
  test(`a Skeleton row stacks where a row does (${size} text)`, async ({ page }) => {
    await resizeAndSettle(page, { width: 900, height: 900 });
    await openServerRenderedPage(page, rendered.get(size)!, {
      path: `/server-rendered/time-column-sweep-${size}`,
    });

    const differences = await page.evaluate((widths) => {
      const stacked = (testId: string, width: number) => {
        const box = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!;
        box.style.inlineSize = `${width}px`;
        const lead = box.querySelector('.cinder-grouped-list-item__lead')!.getBoundingClientRect();
        const name = box.querySelector('.cinder-grouped-list-item__title')!.getBoundingClientRect();
        return name.top >= lead.bottom - 1;
      };
      return [
        ['skeleton', 'none none long'],
        ['skeleton-leading', 'glyph none long'],
        ['skeleton-action', 'none action long'],
      ].flatMap(([skeleton, list]) =>
        widths
          .filter((width) => stacked(skeleton!, width) !== stacked(list!, width))
          .map((width) => `${skeleton} at ${width}px`),
      );
    }, WIDTHS);

    expect(differences).toEqual([]);
  });
}

test('a stacked one-line row keeps its name directly under its window', async ({ page }) => {
  await resizeAndSettle(page, { width: 900, height: 900 });
  await openServerRenderedPage(page, rendered.get('plain')!, {
    path: '/server-rendered/time-column-sweep-plain',
  });

  const row = page.getByTestId('one-line');
  const window_ = await row.locator('.cinder-grouped-list-item__lead-window').boundingBox();
  const name = await row.locator('.cinder-grouped-list-item__title').boundingBox();
  expect(name!.y - (window_!.y + window_!.height)).toBeLessThan(4);
});

test('a list with a button keeps two columns where its name has the room', async ({ page }) => {
  await resizeAndSettle(page, { width: 900, height: 900 });
  await openServerRenderedPage(page, rendered.get('plain')!, {
    path: '/server-rendered/time-column-sweep-plain',
  });

  const box = page.getByTestId('none action short');
  await box.evaluate((element) => (element.style.inlineSize = '328px'));
  const lead = await box.locator('.cinder-grouped-list-item__lead').boundingBox();
  const name = await box.locator('.cinder-grouped-list-item__title').boundingBox();
  expect(name!.x).toBeGreaterThanOrEqual(lead!.x + lead!.width - 0.5);
});
