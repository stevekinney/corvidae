/// <reference lib="dom" />
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

// COR-3598: `divided={false}` draws no rule under a Drawer's or a Modal's header or over its
// footer, and what scrolls behind the header fades out under it instead.

const phone = { width: 390, height: 844 };
const desk = { width: 1280, height: 900 };

const surfaces = [
  // The phone docks a Modal as a sheet; the desk draws it as a centred card.
  { name: 'a bottom sheet Drawer', kind: 'bottom', viewport: phone, block: 'drawer' },
  { name: 'a side Drawer', kind: 'side', viewport: desk, block: 'drawer' },
  { name: 'a non-modal Drawer', kind: 'beside', viewport: desk, block: 'drawer' },
  { name: 'a docked Modal', kind: 'modal', viewport: phone, block: 'modal' },
  { name: 'a centred Modal', kind: 'modal', viewport: desk, block: 'modal' },
] as const;

async function show(page: Page, block: string, label: string): Promise<Locator> {
  await page.goto(fixtureRoute('dialog-divided'), { waitUntil: 'load' });
  await page.getByRole('button', { name: label, exact: true }).click();
  const panel = page.locator(`.cinder-${block}__panel`);
  await expect(panel).toBeVisible();
  return panel;
}

/** The width of the rule under the header and of the one over the footer. */
function rules(panel: Locator, block: string): Promise<string[]> {
  return panel.evaluate(
    (element, name) => [
      getComputedStyle(element.querySelector(`.cinder-${name}__header`)!).borderBottomWidth,
      getComputedStyle(element.querySelector(`.cinder-${name}__footer`)!).borderTopWidth,
    ],
    block,
  );
}

const startFade = (body: Locator) =>
  body.evaluate((element) => {
    const fade = getComputedStyle(element, '::before');
    return {
      drawn: fade.content !== 'none',
      opacity: Number(fade.opacity),
      top: fade.top,
      paddingTop: getComputedStyle(element).paddingTop,
    };
  });

async function startOpacity(body: Locator): Promise<number> {
  const fade = await startFade(body);
  return fade.opacity;
}

for (const colorScheme of ['light', 'dark'] as const) {
  for (const forcedColors of ['none', 'active'] as const) {
    test.describe(`${colorScheme}, forced colors ${forcedColors}`, () => {
      test.beforeEach(async ({ page }) => {
        await page.emulateMedia({ colorScheme, forcedColors, reducedMotion: 'reduce' });
        await page.addInitScript(
          (theme) => localStorage.setItem('browser-fixture-theme', theme),
          colorScheme,
        );
      });

      for (const { name, kind, viewport, block } of surfaces) {
        test(`${name} with divided={false} draws no rule and fades what scrolls under its header`, async ({
          page,
        }) => {
          await resizeAndSettle(page, viewport);
          const panel = await show(page, block, `Open ${kind} undivided`);
          await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
          const body = panel.locator(`.cinder-${block}__body`);
          await expect(body).toHaveAttribute('data-cinder-scrollable', '');
          expect(await rules(panel, block)).toEqual(['0px', '0px']);
          const atStart = await startFade(body);
          expect(atStart.opacity, 'nothing is above the start').toBe(0);

          await body.evaluate((element) => {
            element.scrollTop = element.scrollHeight / 2;
          });
          // The attribute is what draws the fade where no scroll timeline does.
          await expect(body).toHaveAttribute('data-cinder-overflows-start', '');
          expect(await rules(panel, block)).toEqual(['0px', '0px']);
          // Forced colours draws no fade, as a GroupedList with no lines draws none there either.
          await expect.poll(() => startOpacity(body)).toBe(forcedColors === 'active' ? 0 : 1);
          const fade = await startFade(body);
          expect(fade.drawn).toBe(true);
          expect(fade.top, 'the fade meets the header').toBe(`-${fade.paddingTop}`);
        });
      }

      test('a body that fits draws no rule and no fade', async ({ page }) => {
        await resizeAndSettle(page, phone);
        for (const [kind, block] of [
          ['bottom', 'drawer'],
          ['modal', 'modal'],
        ] as const) {
          const panel = await show(page, block, `Open ${kind} undivided short`);
          expect(await rules(panel, block), kind).toEqual(['0px', '0px']);
          expect(await startOpacity(panel.locator(`.cinder-${block}__body`)), kind).toBe(0);
        }
      });
    });
  }
}

test('left divided, a scrolling Drawer and Modal keep both rules and draw no start fade', async ({
  page,
}) => {
  await resizeAndSettle(page, desk);
  for (const [kind, block] of [
    ['side', 'drawer'],
    ['modal', 'modal'],
  ] as const) {
    const panel = await show(page, block, `Open ${kind}`);
    const body = panel.locator(`.cinder-${block}__body`);
    await expect(body).toHaveAttribute('data-cinder-scrollable', '');
    expect(await rules(panel, block), kind).toEqual(['1px', '1px']);
    const fade = await startFade(body);
    expect(fade.drawn, kind).toBe(false);
  }
});
