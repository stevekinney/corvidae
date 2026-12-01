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

    if (width === 1280) {
      test('reaches the inline documentation link without shifting the paragraph', async ({
        page,
      }, testInfo) => {
        await page.goto(fixtureRoute('link'));
        const link = page.getByRole('link', { name: 'documentation', exact: true });
        await expect(link).toHaveAttribute('href', '/docs');
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        await link.scrollIntoViewIfNeeded();

        const measurement = await link.evaluate((element) => {
          const paragraph = element.closest('p');
          if (!paragraph) throw new Error('Expected a link in a paragraph');
          const rectangle = ({ x, y, width, height }: DOMRect) => ({ x, y, width, height });
          const range = document.createRange();
          const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
          const textFragments = [];
          while (walker.nextNode()) {
            range.selectNodeContents(walker.currentNode);
            textFragments.push(...Array.from(range.getClientRects(), rectangle));
          }

          const linkRectangle = rectangle(element.getBoundingClientRect());
          const center = {
            x: linkRectangle.x + linkRectangle.width / 2,
            y: linkRectangle.y + linkRectangle.height / 2,
          };
          const hits = [-12, 0, 12].map((offset) => ({
            offset,
            hitsLink: element.contains(document.elementFromPoint(center.x, center.y + offset)),
          }));
          return {
            viewport: { width: innerWidth, height: innerHeight, devicePixelRatio },
            finePointer: matchMedia('(pointer: fine)').matches,
            coarsePointer: matchMedia('(any-pointer: coarse)').matches,
            text: paragraph.textContent,
            paragraphFont: getComputedStyle(paragraph).font,
            linkFont: getComputedStyle(element).font,
            paragraphRectangle: rectangle(paragraph.getBoundingClientRect()),
            textFragments: textFragments.filter(({ width, height }) => width > 0 && height > 0),
            linkRectangle,
            center,
            hits,
          };
        });
        await testInfo.attach('inline-link-measurement', {
          body: JSON.stringify(measurement, null, 2),
          contentType: 'application/json',
        });
        const hitOwnership = await link.evaluate((element) => {
          const { x, y, width, height } = element.getBoundingClientRect();
          const hitX = x + width / 2;
          const hitY = y + height / 2 + 12;
          const stack = () =>
            document.elementsFromPoint(hitX, hitY).map((hit) => ({
              tag: hit.tagName,
              className: hit.getAttribute('class'),
              position: getComputedStyle(hit).position,
              zIndex: getComputedStyle(hit).zIndex,
            }));
          const before = stack();
          const previous = element.getAttribute('style');
          (element as HTMLElement).style.zIndex = '1';
          const withZIndex = stack();
          if (previous === null) element.removeAttribute('style');
          else element.setAttribute('style', previous);
          return { hitX, hitY, before, withZIndex };
        });
        await testInfo.attach('inline-link-hit-ownership', {
          body: JSON.stringify(hitOwnership, null, 2),
          contentType: 'application/json',
        });
        await testInfo.attach('inline-link-paragraph', {
          body: await page.locator('p').filter({ has: link }).screenshot(),
          contentType: 'image/png',
        });

        expect(measurement.viewport).toEqual({ width: 1280, height: 800, devicePixelRatio: 1 });
        expect(measurement.finePointer).toBe(true);
        expect(measurement.coarsePointer).toBe(false);
        // Exact unchanged product 4949405669b8… in the same Linux Chromium witness.
        expect(measurement.text).toBe(
          'Read the documentation for more details, or visit the official site.',
        );
        const historical = [
          [24, 24, 1232, 21],
          [24, 26, 59.28125, 17],
          [83.28125, 26, 90.859375, 17],
          [174.140625, 26, 178.09375, 17],
          [352.234375, 26, 67.09375, 17],
          [419.328125, 26, 4.203125, 17],
        ];
        const actual = [measurement.paragraphRectangle, ...measurement.textFragments];
        expect(actual).toHaveLength(historical.length);
        for (const [index, expected] of historical.entries()) {
          const { x, y, width, height } = actual[index]!;
          for (const [coordinate, value] of [x, y, width, height].entries()) {
            expect(Math.abs(value - expected[coordinate]!)).toBeLessThanOrEqual(0.5);
          }
        }
        expect(
          measurement.hits,
          'Ownership at the lower sample: ' + JSON.stringify(hitOwnership),
        ).toEqual([-12, 0, 12].map((offset) => ({ offset, hitsLink: true })));
        await Promise.all([
          page.waitForURL('**/docs', { waitUntil: 'commit' }),
          page.mouse.click(measurement.center.x, measurement.center.y + 12),
        ]);
      });
    }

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
