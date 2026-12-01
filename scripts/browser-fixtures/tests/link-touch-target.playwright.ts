/// <reference lib="dom" />
import { expect, test, type Locator } from '@playwright/test';

import { fixtureRoute } from './layout-fixture.ts';

async function hitAtOffsets(link: Locator, offsets: number[]) {
  return link.evaluate((element, distances) => {
    element.scrollIntoView({ block: 'center' });
    const { x, y, width, height } = element.getBoundingClientRect();
    return distances.map((distance) => {
      const hit = document.elementFromPoint(x + width / 2, y + height / 2 + distance);
      if (hit === element) return 'link';
      if (hit === element.parentElement) return 'container';
      return 'elsewhere';
    });
  }, offsets);
}

async function expectLayoutNeutral(link: Locator) {
  const { enabled, disabled } = await link.evaluate((element) => {
    const container = element.parentElement;
    const attribute = 'data-cinder-touch-target';
    const value = element.getAttribute(attribute);
    if (!container || value === null) throw new Error('Expected an opted-in standalone link');
    function geometry(elements: Element[]) {
      return elements.flatMap((box) => {
        const { x, y, width, height } = box.getBoundingClientRect();
        return [x, y, width, height];
      });
    }
    const enabled = geometry([element, container]);
    element.removeAttribute(attribute);
    const disabled = geometry([element, container]);
    element.setAttribute(attribute, value);
    return { enabled, disabled };
  });
  for (const [index, value] of enabled.entries()) {
    expect(Math.abs(value - disabled[index]!)).toBeLessThanOrEqual(0.5);
  }
}

for (const width of [320, 375, 768, 1280]) {
  const hasTouch = width !== 1280;

  test.describe(`Link targets at ${width}px`, () => {
    test.use({
      viewport: { width, height: 800 },
      hasTouch,
      isMobile: hasTouch,
      deviceScaleFactor: 1,
    });

    if (width !== 768) {
      test('expands the opted-in link without moving its line', async ({ page }) => {
        await page.goto(`${fixtureRoute('link')}&touchTarget=1`);
        expect(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(
          hasTouch,
        );
        const link = page.getByTestId('standalone-touch-target').getByRole('link');
        const plain = page.getByTestId('standalone-plain').getByRole('link');
        if (hasTouch) {
          expect(await hitAtOffsets(link, [-21, 21])).toEqual(['link', 'link']);
          expect(await hitAtOffsets(plain, [-21, 21])).toEqual(['container', 'container']);
        } else {
          expect(await hitAtOffsets(link, [-11, 11, -14, 14])).toEqual([
            'link',
            'link',
            'container',
            'container',
          ]);
        }
        await expectLayoutNeutral(link);
      });
    }

    if (width === 320 || width === 375) {
      test('lets the later link win only where the stacked targets overlap', async ({ page }) => {
        await page.goto(`${fixtureRoute('link')}&touchTarget=1`);
        const stack = page.getByTestId('stacked-touch-targets');
        await stack.scrollIntoViewIfNeeded();
        const { distance, firstCenter, midpoint, secondCenter } = await stack.evaluate(
          (element) => {
            const [first, second] = element.querySelectorAll('a');
            if (!first || !second) throw new Error('Expected two stacked links');
            const upper = first.getBoundingClientRect();
            const lower = second.getBoundingClientRect();
            const x = upper.x + upper.width / 2;
            const upperY = upper.y + upper.height / 2;
            const lowerY = lower.y + lower.height / 2;
            return {
              distance: lowerY - upperY,
              firstCenter: document.elementFromPoint(x, upperY) === first,
              midpoint: document.elementFromPoint(x, (upperY + lowerY) / 2) === second,
              secondCenter: document.elementFromPoint(lower.x + lower.width / 2, lowerY) === second,
            };
          },
        );
        expect(distance).toBe(30);
        expect(firstCenter).toBe(true);
        expect(midpoint).toBe(true);
        expect(secondCenter).toBe(true);
        expect(
          await page.evaluate(() => {
            const { scrollWidth, clientWidth } = document.documentElement;
            return scrollWidth <= clientWidth;
          }),
        ).toBe(true);
      });
    }

    if (width === 768 || width === 1280) {
      test('reaches above and below the link inside a cut fit Table cell', async ({ page }) => {
        await page.goto(`${fixtureRoute('link')}&touchTarget=1`);
        expect(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(
          hasTouch,
        );
        const link = page.getByTestId('table-touch-target').getByRole('link', { name: 'Run 02' });
        const reach = hasTouch ? 21 : 11;
        expect(await hitAtOffsets(link, [-reach, reach])).toEqual(['link', 'link']);
      });
    }

    if (width !== 768) {
      test.describe('more label with inline code', () => {
        test('preserves the spaces around code', async ({ page }) => {
          await page.goto(`${fixtureRoute('link')}&moreLabel=1`);
          const gaps = (link: Locator) =>
            link.evaluate((element) => {
              const code = element.querySelector('code');
              const before = code?.previousSibling;
              const after = code?.nextSibling;
              if (!code || !(before instanceof Text) || !(after instanceof Text)) {
                throw new Error('Expected text on both sides of the inline code');
              }
              const range = document.createRange();
              range.selectNodeContents(before);
              const leading =
                code.getBoundingClientRect().left - range.getBoundingClientRect().right;
              range.selectNodeContents(after);
              const trailing =
                range.getBoundingClientRect().left - code.getBoundingClientRect().right;
              return { leading, trailing };
            });
          const more = await gaps(page.getByTestId('more-inline-label').getByRole('link'));
          const plain = await gaps(page.getByTestId('plain-inline-label').getByRole('link'));
          expect(Math.abs(more.leading - plain.leading)).toBeLessThanOrEqual(0.5);
          expect(Math.abs(more.trailing - plain.trailing)).toBeLessThanOrEqual(0.5);
        });
      });
    }
  });
}
