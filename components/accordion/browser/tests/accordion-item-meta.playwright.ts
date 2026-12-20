/// <reference lib="dom" />
import { expect, test } from '@playwright/test';
import {
  boxOf,
  firstLineOf,
} from '../../../../testing/testing/src/playwright/first-line-alignment.ts';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

const route = fixtureRoute('accordion');
const title = 'Lobster Tank Notebook observations from the current testing round';

test('the default Accordion fixture retains its three plain titles', async ({ page }) => {
  await page.goto(route);
  const accordion = page.locator('.cinder-accordion');
  await expect(accordion.getByRole('button')).toHaveText([
    'What is Cinder?',
    'How do I install it?',
    'Does it support SSR?',
  ]);
});

for (const colorScheme of ['light', 'dark'] as const) {
  for (const width of [1280, 375] as const) {
    test.describe(`Accordion metadata at ${width}px in ${colorScheme}`, () => {
      test.use({ viewport: { width, height: 800 }, colorScheme, hasTouch: width === 375 });

      test('lays out the title and badges inside the keyboard-operable trigger', async ({
        page,
      }, testInfo) => {
        await page.addInitScript(
          (theme) => localStorage.setItem('browser-fixture-theme', theme),
          colorScheme,
        );
        await page.goto(`${route}&meta=1`);
        await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);

        const accordion = page.locator('.cinder-accordion');
        const trigger = accordion.getByRole('button', {
          name: `${title} testing 7 firsthand`,
          exact: true,
        });
        await expect(trigger).toBeVisible();
        await page.evaluate(async () => {
          await document.fonts.ready;
        });

        const titleText = trigger.getByText(title, { exact: true });
        const metadata = trigger.locator('.cinder-accordion-item__meta');
        const chevron = await boxOf(trigger.locator('.cinder-accordion-item__chevron'));
        const titleBox = await boxOf(titleText);
        const metadataBox = await boxOf(metadata);
        expect(metadataBox.right).toBeLessThan(chevron.left);
        for (const badge of await metadata.locator('.cinder-badge').all()) {
          const badgeBox = await boxOf(badge);
          expect(badgeBox.right).toBeLessThan(chevron.left);
        }

        if (width === 375) {
          const firstLine = await firstLineOf(titleText);
          expect(firstLine.lines).toBeGreaterThan(1);
          expect(metadataBox.top).toBeGreaterThan(titleBox.bottom);
        } else {
          expect(metadataBox.left).toBeGreaterThan(titleBox.right);
          const baselines = await trigger.evaluate((button) => {
            // A zero-height inline block has its bottom edge on the text baseline.
            // Wrap the badge text so its inline probe shares the text's flex item.
            return ['.cinder-accordion-item__title', '.cinder-badge'].map((selector) => {
              const label = button.querySelector(selector);
              if (!label) throw new Error(`Missing baseline target ${selector}`);
              const text = document.createElement('span');
              const nodes = [...label.childNodes];
              text.append(...nodes);
              const probe = document.createElement('span');
              probe.style.cssText = 'display: inline-block; width: 0; height: 0;';
              text.append(probe);
              label.append(text);
              const baseline = probe.getBoundingClientRect().bottom;
              text.replaceWith(...nodes);
              return baseline;
            });
          });
          const [titleBaseline, statusBaseline] = baselines;
          if (titleBaseline === undefined || statusBaseline === undefined) {
            throw new Error('Missing title or status baseline');
          }
          expect(Math.abs(titleBaseline - statusBaseline)).toBeLessThanOrEqual(1);
        }

        await testInfo.attach(`accordion-meta-${width}-${colorScheme}`, {
          body: await accordion.screenshot(),
          contentType: 'image/png',
        });

        await trigger.focus();
        await trigger.press('Enter');
        await expect(trigger).toHaveAttribute('aria-expanded', 'true');
        await trigger.press('Space');
        await expect(trigger).toHaveAttribute('aria-expanded', 'false');
      });
    });
  }
}
