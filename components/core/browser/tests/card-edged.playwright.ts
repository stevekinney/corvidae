/// <reference lib="dom" />
import { expect, test, type Locator, type Page } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

// COR-3620: `edged={false}` draws a filled card with no line and no shadow.

async function open(page: Page, theme: 'light' | 'dark', forced = false) {
  await page.addInitScript((value) => localStorage.setItem('browser-fixture-theme', value), theme);
  await page.emulateMedia({ colorScheme: theme, forcedColors: forced ? 'active' : 'none' });
  await page.goto(fixtureRoute('card-edged'), { waitUntil: 'load' });
  await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; }' });
  await expect(page.getByTestId('unedged')).toBeVisible();
}

const card = (page: Page, testId: string) => page.getByTestId(testId).locator('.cinder-card');

function paint(locator: Locator) {
  return locator.evaluate((element) => {
    const style = getComputedStyle(element);
    const clear = (color: string) => color === 'rgba(0, 0, 0, 0)' || color === 'transparent';
    return {
      line: [
        style.borderTopColor,
        style.borderRightColor,
        style.borderBottomColor,
        style.borderLeftColor,
      ].some((color) => !clear(color)),
      shadow: style.boxShadow,
      fill: style.backgroundColor,
      filled: !clear(style.backgroundColor),
      // The page's own fill, read through a probe: the fixture's body may paint nothing.
      page: (() => {
        const probe = document.body.appendChild(document.createElement('div'));
        probe.style.background = 'var(--cinder-surface-canvas)';
        const color = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return color;
      })(),
      parts: [...element.children]
        .filter((part) => !part.matches('.cinder-card__action'))
        .map((part) => getComputedStyle(part).backgroundColor)
        .filter((color) => !clear(color)),
    };
  });
}

for (const theme of ['light', 'dark'] as const) {
  test(`an unedged card is one fill with no line or shadow in ${theme}`, async ({ page }) => {
    await open(page, theme);
    for (const name of ['card', 'card-linked', 'well', 'well-linked', 'button', 'bordered']) {
      const painted = await paint(card(page, `unedged-${name}`));
      expect.soft(painted.line, `${name} draws no line`).toBe(false);
      expect.soft(painted.shadow, `${name} casts no shadow`).toBe('none');
      expect.soft(painted.filled, `${name} is filled`).toBe(true);
      expect.soft(painted.fill, `${name} parts from the page`).not.toBe(painted.page);
      expect.soft(painted.parts, `${name} draws one fill`).toStrictEqual([]);
    }
    const shadowed = await paint(card(page, 'unedged-shadowed'));
    expect(shadowed.shadow).toBe('none');
    for (const name of ['plain', 'plain-linked']) {
      const plain = await paint(card(page, `unedged-${name}`));
      expect(plain.filled).toBe(false);
    }
    await expect(card(page, 'edged-card')).not.toHaveAttribute('data-cinder-edged');
  });

  test(`a linked unedged card shows hover, press and focus in ${theme}`, async ({ page }) => {
    await open(page, theme);
    for (const name of ['card-linked', 'well-linked', 'button', 'muted-linked']) {
      const target = card(page, `unedged-${name}`);
      const { fill: rest } = await paint(target);
      await target.hover();
      const { fill: hover } = await paint(target);
      expect(hover, `${name} hover`).not.toBe(rest);
      const { parts } = await paint(target);
      expect(parts, `${name} washes as one fill`).toStrictEqual([]);
      await page.mouse.down();
      const { fill: press } = await paint(target);
      expect(press, `${name} press`).not.toBe(hover);
      expect(press, `${name} press`).not.toBe(rest);
      await page.mouse.move(0, 0);
      await page.mouse.up();
      await page.keyboard.press('Shift');
      await (name === 'button' ? target.locator('.cinder-card__action') : target).focus();
      const { shadow } = await paint(target);
      expect(shadow, `${name} focus ring`).not.toBe('none');
    }
  });
}

/** Where the body's words and the footer's sit under the top of the card, and how tall it is. */
function spacing(locator: Locator) {
  return locator.evaluate((element) => {
    const top = element.getBoundingClientRect().top;
    const words = (selector: string) => {
      const range = document.createRange();
      range.selectNodeContents(element.querySelector(selector)!);
      return Math.round(range.getBoundingClientRect().top - top);
    };
    return {
      body: words('.cinder-card__body'),
      footer: words('.cinder-card__footer'),
      height: Math.round(element.getBoundingClientRect().height),
    };
  });
}

test('a muted region in an unedged card takes no tint and no extra space', async ({ page }) => {
  await open(page, 'light');
  for (const variant of ['card', 'well']) {
    const usual = await spacing(card(page, `unedged-toneless-${variant}`));
    for (const name of [`muted-${variant}`, `muted-header-${variant}`]) {
      const target = card(page, `unedged-${name}`);
      const { parts } = await paint(target);
      expect.soft(parts, `${name} draws one fill`).toStrictEqual([]);
      expect.soft(await spacing(target), `${name} spacing`).toStrictEqual(usual);
      // With its line the card keeps the muted region.
      const { parts: lined } = await paint(card(page, `edged-${name}`));
      expect(lined.length).toBeGreaterThan(0);
    }
  }
});

test('forced colors keeps an edge on an unedged card', async ({ page }) => {
  await open(page, 'light', true);
  for (const name of ['card', 'card-linked', 'well', 'button', 'muted-card', 'danger']) {
    const { line } = await paint(card(page, `unedged-${name}`));
    expect(line, name).toBe(true);
  }
  const linked = card(page, 'unedged-card-linked');
  const color = () => linked.evaluate((element) => getComputedStyle(element).borderTopColor);
  const rest = await color();
  await linked.hover();
  expect(await color()).not.toBe(rest);
  await page.mouse.move(0, 0);
  await page.keyboard.press('Shift');
  await linked.focus();
  await expect(linked).not.toHaveCSS('outline-style', 'none');
});
