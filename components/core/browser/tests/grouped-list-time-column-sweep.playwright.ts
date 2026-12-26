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
        for (const width of widths) {
          for (const box of boxes) box.style.inlineSize = `${width}px`;
          for (const box of boxes) {
            const name = box.dataset['testid']!;
            const fail = (problem: string) =>
              found.set(`${problem}: ${name}`, [
                ...(found.get(`${problem}: ${name}`) ?? []),
                String(width),
              ]);
            const list = box.querySelector('ul')!;
            const row = list.querySelector('li')!;
            if (list.scrollWidth !== list.clientWidth) fail('list scrolls');
            const end = row.getBoundingClientRect().right;
            if (
              [...row.querySelectorAll('*')].some((element) => {
                const rect = element.getBoundingClientRect();
                return rect.width > 0 && rect.right > end + 0.5;
              })
            )
              fail('passes the row end');
            // The time stays inside its column, so it never runs under the leading slot.
            const lead = row.querySelector('.cinder-grouped-list-item__lead')!;
            const column = lead.getBoundingClientRect();
            if (
              [...lead.querySelectorAll('*')].some((element) => {
                const rect = element.getBoundingClientRect();
                return (
                  rect.width > 0 &&
                  (rect.left < column.left - 0.5 || rect.right > column.right + 0.5)
                );
              })
            )
              fail('time leaves its column');
            const button = row.querySelector('.cinder-grouped-list-item__action');
            const eyebrow = row.querySelector('.cinder-grouped-list-item__suggested');
            if (button !== null && eyebrow !== null) {
              const one = button.getBoundingClientRect();
              const two = eyebrow.getBoundingClientRect();
              if (
                one.left < two.right - 0.5 &&
                two.left < one.right - 0.5 &&
                one.top < two.bottom - 0.5 &&
                two.top < one.bottom - 0.5
              )
                fail('button over Suggested');
            }
            const oneLine = (element: HTMLElement) => {
              element.style.cssText =
                'flex: none; inline-size: max-content; min-inline-size: 0; max-inline-size: none; white-space: nowrap';
              const { width: taken } = element.getBoundingClientRect();
              element.style.cssText = '';
              return taken;
            };
            // Enlarged, the name still gets 6rem, all of a row that has less than that, or all
            // of itself on one line.
            if (!plain) {
              const content = row.querySelector('.cinder-grouped-list-item__content')!;
              const style = getComputedStyle(content);
              const room =
                content.clientWidth -
                Number.parseFloat(style.paddingLeft) -
                Number.parseFloat(style.paddingRight);
              const text = row.querySelector<HTMLElement>('.cinder-grouped-list-item__title')!;
              const taken = text.getBoundingClientRect().width;
              if (taken < Math.min(6 * 32, room, oneLine(text)) - 0.5) fail('name is a sliver');
              continue;
            }
            // At the default text size a short window is on one line.
            if (!name.includes(' long')) {
              const tops = [
                ...lead.querySelectorAll('.cinder-grouped-list-item__lead-window-part'),
              ].map((part) => part.getBoundingClientRect().top);
              if (new Set(tops).size > 1) fail('short window splits');
            }
            // At the default text size there is room for every word of an ordinary name.
            const title = row.querySelector('.cinder-grouped-list-item__title')!;
            // A name that fits beside the value on one line keeps the value on its line.
            const heading = row.querySelector('.cinder-grouped-list-item__heading')!;
            const meta = row.querySelector<HTMLElement>('.cinder-grouped-list-item__meta')!;
            const needed =
              oneLine(row.querySelector<HTMLElement>('.cinder-grouped-list-item__title')!) +
              Number.parseFloat(getComputedStyle(heading).columnGap) +
              oneLine(meta);
            if (needed <= heading.getBoundingClientRect().width - 0.5) {
              const top = title.getBoundingClientRect().top;
              const line = Number.parseFloat(getComputedStyle(title).lineHeight);
              const value = meta.querySelector('.cinder-grouped-list-item__trailing')!;
              if (value.getBoundingClientRect().top >= top + line) fail('value under a short name');
            }
            const walker = document.createTreeWalker(title, NodeFilter.SHOW_TEXT);
            for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
              for (const match of node.textContent!.matchAll(/\S+/g)) {
                const range = document.createRange();
                range.setStart(node, match.index);
                range.setEnd(node, match.index + match[0].length);
                if (range.getClientRects().length > 1) fail('breaks a word');
              }
            }
            // A single button stays beside the name.
            const action = row.querySelector('.cinder-grouped-list-item__action');
            if (
              action !== null &&
              action.getBoundingClientRect().top >= title.getBoundingClientRect().bottom
            )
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
