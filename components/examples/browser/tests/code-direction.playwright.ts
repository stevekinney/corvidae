/// <reference lib="dom" />
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

async function open(page: Page, direction: 'ltr' | 'rtl', width: number) {
  await page.goto(`${fixtureRoute('drawer')}&small-fixes=1&dir=${direction}`);
  await resizeAndSettle(page, { width, height: 900 });
  await expect(page.getByTestId('code')).toBeVisible();
}

/** Whether the characters of an element's first line of text are drawn from left to right. */
const readsLeftToRight = (element: Locator) =>
  element.evaluate((host) => {
    const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
    const characters: DOMRect[] = [];
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const text = node.textContent ?? '';
      for (let index = 0; index < text.length; index += 1) {
        if (text[index]!.trim() === '') continue;
        const range = document.createRange();
        range.setStart(node, index);
        range.setEnd(node, index + 1);
        const box = range.getBoundingClientRect();
        const first = characters[0];
        // A new line starts its characters below the first line's.
        if (first !== undefined && box.top >= first.bottom - 1) {
          return characters.every(
            (each, place) => place === 0 || each.left > characters[place - 1]!.left,
          );
        }
        characters.push(box);
      }
    }
    return characters.every(
      (each, place) => place === 0 || each.left > characters[place - 1]!.left,
    );
  });

for (const direction of ['ltr', 'rtl'] as const) {
  for (const width of [1280, 320]) {
    test(`code reads left to right and its controls follow the page (${direction}, ${width})`, async ({
      page,
    }) => {
      await open(page, direction, width);
      for (const selector of [
        '[data-testid="code"] code',
        '[data-testid="code-long"] code',
        '[data-testid="inline"] code',
        '[data-testid="terminal"] .cinder-terminal-output__line',
      ]) {
        expect.soft(await readsLeftToRight(page.locator(selector).first()), selector).toBe(true);
      }

      // A note stands under the code column with its icon on the left; its words read their own way.
      for (const note of await page
        .getByTestId('code-notes')
        .locator('.cinder-code-block__annotation')
        .all()) {
        const { icon, words } = await note.evaluate((element) => ({
          icon: element.querySelector('svg')!.getBoundingClientRect().right,
          words: element.querySelector('bdi')!.getBoundingClientRect().left,
        }));
        expect.soft(icon, 'note icon').toBeLessThanOrEqual(words);
      }

      // A numbered line's number stands left of its code, clear of it.
      const gutter = await page.getByTestId('code-long').evaluate((host) => {
        const line = host.querySelector<HTMLElement>('.cinder-code-block__line')!;
        const number = getComputedStyle(line, '::before');
        return {
          left: number.left,
          padding: Number.parseFloat(getComputedStyle(line).paddingLeft),
        };
      });
      expect.soft(gutter.left, 'line number').not.toBe('auto');
      expect.soft(Number.parseFloat(gutter.left), 'line number').toBeLessThan(gutter.padding);

      // The filename starts the header, in as far from that edge as the code is padded.
      const inset = await page.getByTestId('code-long').evaluate((host) => {
        const name = host.querySelector('.cinder-code-block__filename')!.getBoundingClientRect();
        const meta = host.querySelector('.cinder-code-block__meta')!;
        const header = meta.getBoundingClientRect();
        const code = host.querySelector('.cinder-code-block__pre, pre.shiki')!;
        return {
          name:
            getComputedStyle(meta).direction === 'rtl'
              ? header.right - name.right
              : name.left - header.left,
          code: Number.parseFloat(getComputedStyle(code).paddingLeft),
        };
      });
      expect.soft(inset.name, 'filename inset').toBeCloseTo(inset.code, 0);

      for (const id of ['code', 'code-long', 'code-floating', 'code-wrapped']) {
        const block = page.getByTestId(id).locator('.cinder-code-block');
        const frame = (await block.boundingBox())!;
        const copy = (await block.locator('.cinder-code-block__copy').boundingBox())!;
        const onLeft = copy.x + copy.width / 2 < frame.x + frame.width / 2;
        // A header bar follows the page; floating Copy stays where the code never starts.
        // A block with no filename or language has no header, so its Copy floats too.
        const floating = id !== 'code-long';
        expect.soft(onLeft, `${id}: Copy's side`).toBe(direction === 'rtl' && !floating);
        // No character of the code runs under Copy.
        const covered = await block.locator('code').evaluate((element, button) => {
          // The text's own boxes: a line's wrapping element runs under Copy whatever its text does.
          const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
          const lines: DOMRect[] = [];
          for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
            const range = document.createRange();
            range.selectNodeContents(node);
            lines.push(...range.getClientRects());
          }
          const viewport = element.closest('.cinder-code-block__viewport')!.getBoundingClientRect();
          return lines.some(
            (line) =>
              Math.min(line.right, viewport.right, button.x + button.width) -
                Math.max(line.left, viewport.left, button.x) >
                1 &&
              Math.min(line.bottom, button.y + button.height) - Math.max(line.top, button.y) > 1,
          );
        }, copy);
        expect.soft(covered, `${id}: Copy covers no code`).toBe(false);
      }
    });
  }
}
