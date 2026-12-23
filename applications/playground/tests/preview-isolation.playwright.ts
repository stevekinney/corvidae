/// <reference lib="dom" />
/**
 * The playground's own frame wears Lost Gradient's typeface and accent; the components it shows
 * must not. A brand rule written on `:root`, or on an element that also holds a preview, would
 * restyle every specimen, and the page would document a Cinder nobody installs.
 *
 * The control is a blank document that holds only Cinder's stylesheet and the specimen's own
 * markup, so a leak from any part of the frame shows as a difference.
 */
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page } from '@playwright/test';

const BRAND_FONT = /schibsted/i;

const surfaces = [
  { name: 'component page', path: '/page/button', specimens: '.dx-stage__canvas' },
  { name: 'landing page', path: '/', specimens: '[data-landing-specimen]' },
] as const;

const PROPERTIES = [
  'color',
  'background-color',
  'border-top-color',
  'border-top-left-radius',
  'font-family',
  'font-size',
  'font-weight',
  'letter-spacing',
] as const;

/** Every token Cinder declares on the root, and the look of each button, inside `container`. */
async function readSpecimens(page: Page, container: string) {
  return page.evaluate(
    ({ selector, properties }) => {
      const names = new Set<string>();
      const collect = (rules: CSSRuleList): void => {
        for (const rule of rules) {
          if (rule instanceof CSSStyleRule && rule.selectorText.includes(':root')) {
            for (const name of rule.style) if (name.startsWith('--cinder-')) names.add(name);
          }
          if ('cssRules' in rule) collect(rule.cssRules as CSSRuleList);
        }
      };
      for (const sheet of document.styleSheets) collect(sheet.cssRules);
      return [...document.querySelectorAll(selector)].map((specimen) => {
        const style = getComputedStyle(specimen);
        return {
          font: style.fontFamily,
          tokens: Object.fromEntries(
            [...names].map((name) => [name, style.getPropertyValue(name).trim()]),
          ),
          buttons: [...specimen.querySelectorAll('.cinder-button')].map((button) => ({
            markup: button.outerHTML,
            look: Object.fromEntries(
              properties.map((name) => [name, getComputedStyle(button).getPropertyValue(name)]),
            ),
          })),
        };
      });
    },
    { selector: container, properties: [...PROPERTIES] },
  );
}

for (const surface of surfaces) {
  for (const theme of ['light', 'dark'] as const) {
    test(`previews on the ${surface.name} show stock Cinder in ${theme}`, async ({ page }) => {
      await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: theme });
      await page.goto(`${surface.path}?theme=${theme}`);
      await page
        .locator('[data-component-page][data-page-hydrated]')
        .waitFor({ state: 'attached' });
      await expect(page.locator(surface.specimens).locator('.cinder-button').first()).toBeVisible();
      const shown = await readSpecimens(page, surface.specimens);

      const stylesheet = await page
        .locator('link[rel="stylesheet"][href*="/playground-styles/"]')
        .first()
        .evaluate((link: HTMLLinkElement) => link.href);
      const specimens = shown
        .map(({ buttons }) => `<div class="control">${buttons.map((b) => b.markup).join('')}</div>`)
        .join('');
      const control = new URL('/preview-isolation-control', page.url()).href;
      await page.route(control, (route) =>
        route.fulfill({
          contentType: 'text/html',
          body: `<!doctype html><html data-theme="${theme}"><head><link rel="stylesheet" href="${stylesheet}"></head><body>${specimens}</body></html>`,
        }),
      );
      await page.goto(control);
      const stock = await readSpecimens(page, '.control');

      expect(Object.keys(stock[0]!.tokens).length).toBeGreaterThan(50);
      expect(stock.flatMap(({ buttons }) => buttons).length).toBeGreaterThan(0);
      for (const [index, specimen] of shown.entries()) {
        const expected = stock[index]!;
        expect(specimen.font).not.toMatch(BRAND_FONT);
        const tokens = Object.fromEntries(
          Object.keys(expected.tokens).map((name) => [name, specimen.tokens[name]]),
        );
        expect(tokens).toEqual(expected.tokens);
        expect(specimen.buttons.map(({ look }) => look)).toEqual(
          expected.buttons.map(({ look }) => look),
        );
      }
    });
  }
}

test('a small preview is in view at every simulated width', async ({ page }) => {
  await resizeAndSettle(page, { width: 1440, height: 900 });
  await page.goto('/page/button');
  await expect(page.locator('[data-component-page][data-page-hydrated]')).toBeAttached();
  const button = page.locator('.dx-playground .dx-stage__canvas button').first();
  for (const width of ['Mobile', 'Tablet', 'Desktop', 'Full']) {
    await page
      .getByRole('radiogroup', { name: 'Stage width' })
      .getByRole('radio', { name: width, exact: true })
      .click();
    await expect(button, width).toBeInViewport({ ratio: 1 });
  }
});
