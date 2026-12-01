/// <reference lib="dom" />
import { THEME_STORAGE_KEY } from '@lostgradient/testing';
import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test, type Locator, type Page } from '@playwright/test';

type Rect = { x: number; y: number; width: number; height: number };

const TOLERANCE = 0.5;

// Baseline derived from 188c8d52af and the fixture's fixed geometry.
// Rects are relative to the fixture column so the host's outer padding is incidental.
const inputBaseline = {
  fine: { height: 32, innerHeight: 30, groupTops: [80, 160, 240], nextTops: [120, 200, 280] },
  touch: { height: 44, innerHeight: 42, groupTops: [92, 184, 276], nextTops: [144, 236, 328] },
};
const addons = [
  { name: 'leading', width: 28 },
  { name: 'trailing', width: 28 },
  { name: 'interactive', width: 80 },
];

// 13px type at 1.3 line height, 8px or 12px per block edge, and 4px between lines.
const rowBaseline = [
  { top: 0, height: 32.9 },
  { top: 32.9, height: 53.8 },
  { top: 86.7, height: 40.9 },
  { top: 127.6, height: 61.8 },
];

// Literal colors and spreads from the raised surface and relative accent recipe at 188c8d52af.
const focusedShadow = {
  light: '0 0 0 0px oklch(1 0 255), 0 0 0 2px oklch(from oklch(0.52 0.24 272) 0.612 0.16 h)',
  dark: '0 0 0 0px oklch(0.235 0.028 265), 0 0 0 2px oklch(from oklch(0.72 0.14 270) 0.62 0.16 h)',
};

function expectWithinTolerance(actual: number, expected: number, label: string) {
  expect(Math.abs(actual - expected), label).toBeLessThanOrEqual(TOLERANCE);
}

function rectOf(locator: Locator): Promise<Rect> {
  return locator.evaluate((element) => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return { x, y, width, height };
  });
}

function expectRect(actual: Rect, origin: Rect, expected: Rect, label: string) {
  expectWithinTolerance(actual.x - origin.x, expected.x, `${label} x`);
  expectWithinTolerance(actual.y - origin.y, expected.y, `${label} y`);
  expectWithinTolerance(actual.width, expected.width, `${label} width`);
  expectWithinTolerance(actual.height, expected.height, `${label} height`);
}

async function expectNoHorizontalScroll(page: Page) {
  const { scrollWidth, clientWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
}

async function expectNeighborTarget(button: Locator) {
  const rect = await rectOf(button);
  expectWithinTolerance(rect.height, 24, 'neighbor height');
  expect(
    await button.evaluate((element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    }),
  ).toBe(true);
}

async function expectInputBorderTargets(group: Locator) {
  const hits = await group.evaluate((element) => {
    const input = element.querySelector('input');
    if (input === null) throw new Error('Expected the group to contain an input.');
    const { left, width, top, bottom } = element.getBoundingClientRect();
    const x = left + width / 2;
    return [top + 0.5, bottom - 0.5].map((y) => input.contains(document.elementFromPoint(x, y)));
  });
  expect(hits, 'top and bottom border bands').toEqual([true, true]);
}

for (const theme of ['light', 'dark'] as const) {
  for (const width of [1280, 375, 320]) {
    test.describe(`${width}px in ${theme}`, () => {
      const touch = width !== 1280;
      test.use({
        viewport: { width, height: 800 },
        hasTouch: touch,
        isMobile: touch,
        colorScheme: theme,
        reducedMotion: 'reduce',
      });

      test.beforeEach(async ({ page }) => {
        await page.addInitScript(([key, value]) => localStorage.setItem(key, value), [
          THEME_STORAGE_KEY,
          theme,
        ] as const);
      });

      test('the grouped input reaches its borders without moving the frame or addon', async ({
        page,
      }, testInfo) => {
        await page.goto(fixtureRoute('input-touch'));
        const column = page.getByTestId('input-column');
        await expect(column).toBeVisible();
        expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(touch);
        const origin = await rectOf(column);
        const baseline = touch ? inputBaseline.touch : inputBaseline.fine;
        const columnWidth = width === 320 ? 304 : 343;
        const plain = page.getByTestId('plain');
        const plainRect = await rectOf(plain.getByRole('textbox'));
        expectWithinTolerance(plainRect.height, baseline.height, 'plain input height');
        if (touch) await expectNeighborTarget(plain.getByRole('button', { name: 'Next step' }));
        if (width !== 320) {
          await testInfo.attach(`input-touch-${width}-${theme}`, {
            body: await page.screenshot(),
            contentType: 'image/png',
          });
        }

        for (const [index, { name, width: addonWidth }] of addons.entries()) {
          const field = page.getByTestId(name);
          const group = field.locator('.cinder-input-group');
          const input = group.getByRole('textbox');
          const addon = group.locator(
            '.cinder-input-group__leading, .cinder-input-group__trailing',
          );
          const next = field.getByRole('button', { name: 'Next step' });
          const groupTop = baseline.groupTops[index]!;
          expectRect(
            await rectOf(group),
            origin,
            { x: 0, y: groupTop, width: columnWidth, height: baseline.height },
            `${name} group`,
          );
          expectRect(
            await rectOf(addon),
            origin,
            {
              x: name === 'leading' ? 1 : columnWidth - addonWidth - 1,
              y: groupTop + 1,
              width: addonWidth,
              height: baseline.innerHeight,
            },
            `${name} addon`,
          );
          const nextRect = await rectOf(next);
          expectWithinTolerance(
            nextRect.y - origin.y,
            baseline.nextTops[index]!,
            `${name} next control top`,
          );

          const { height: inputHeight } = await rectOf(input);
          if (touch) {
            expect(inputHeight).toBeGreaterThanOrEqual(44);
            await expectInputBorderTargets(group);
            await expectNeighborTarget(next);
          } else {
            expectWithinTolerance(inputHeight, baseline.innerHeight, `${name} inner input height`);
          }

          await input.focus();
          await expect(input).toBeFocused();
          const shadow = await page.evaluate((expected) => {
            const probe = document.createElement('span');
            probe.style.boxShadow = expected;
            document.body.append(probe);
            const normalized = getComputedStyle(probe).boxShadow;
            probe.remove();
            return normalized;
          }, focusedShadow[theme]);
          expect(shadow).not.toBe('none');
          await expect(group).toHaveCSS('box-shadow', shadow);
        }
        if (width === 320) await expectNoHorizontalScroll(page);
      });

      test('the row and its primary action keep a painted touch minimum', async ({
        page,
      }, testInfo) => {
        await page.goto(`${fixtureRoute('selectable-row')}&condensed=1`);
        const list = page.getByTestId('row-list');
        const rows = list.locator('.cinder-selectable-row');
        await expect(rows).toHaveCount(rowBaseline.length);
        const origin = await rectOf(list);
        let precedingGrowth = 0;
        for (const [index, baseline] of rowBaseline.entries()) {
          const row = rows.nth(index);
          const primary = row.locator('.cinder-selectable-row__primary');
          const rowRect = await rectOf(row);
          const primaryRect = await rectOf(primary);
          const height = touch ? Math.max(44, baseline.height) : baseline.height;
          const expected = {
            x: 0,
            y: baseline.top + precedingGrowth,
            width: width === 320 ? 304 : 343,
            height,
          };
          expectRect(rowRect, origin, expected, `row ${index + 1}`);
          expectRect(primaryRect, origin, expected, `primary action ${index + 1}`);
          if (touch) {
            expect(rowRect.height).toBeGreaterThanOrEqual(44);
            expect(primaryRect.height).toBeGreaterThanOrEqual(44);
          }
          precedingGrowth += height - baseline.height;
        }
        if (width === 320) await expectNoHorizontalScroll(page);
        else {
          await testInfo.attach(`selectable-row-condensed-${width}-${theme}`, {
            body: await page.screenshot(),
            contentType: 'image/png',
          });
        }
      });
    });
  }
}
