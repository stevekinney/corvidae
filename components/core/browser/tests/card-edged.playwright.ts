/// <reference lib="dom" />
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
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

// COR-3627: a linked or clickable plain card answers the pointer with a tint behind it.

/** The tint's pseudo-element. */
function tint(locator: Locator) {
  return locator.evaluate((element) => {
    const style = getComputedStyle(element, '::before');
    return {
      drawn: style.content !== 'none',
      fill: style.backgroundColor,
      edge: style.outlineStyle,
    };
  });
}

/**
 * Columns at the card's mid-height, both sides: `edge` across the card's own side edge, two pixels
 * just inside the tint's reach (space-3 past the words, which start one border-width in) and two
 * just beyond it.
 */
async function reach(page: Page, target: Locator) {
  const box = (await target.boundingBox())!;
  const column = (x: number, width = 2) =>
    page.screenshot({ clip: { x, y: box.y + box.height / 2, width, height: 2 } });
  return {
    edge: [await column(box.x - 2, 4), await column(box.x + box.width - 2, 4)],
    inside: [await column(box.x - 11), await column(box.x + box.width + 9)],
    beyond: [await column(box.x - 14), await column(box.x + box.width + 12)],
  };
}

/** Where every run of words sits. */
function words(locator: Locator) {
  return locator.evaluate((element) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const boxes: number[][] = [];
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      if (!node.textContent?.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const box = range.getBoundingClientRect();
      boxes.push([box.x, box.y, box.width, box.height]);
    }
    return boxes;
  });
}

/** What is drawn in the card and the 12px beside it, where the tint reaches. */
async function pixels(page: Page, target: Locator) {
  const box = (await target.boundingBox())!;
  return page.screenshot({
    clip: { x: box.x - 12, y: box.y, width: box.width + 24, height: box.height },
  });
}

/** The card at rest, under the pointer and pressed. The pointer leaves before it is released. */
async function pointed(page: Page, target: Locator) {
  await target.scrollIntoViewIfNeeded();
  await page.mouse.move(0, 0);
  const read = async () => ({
    image: await pixels(page, target),
    tint: await tint(target),
    words: await words(target),
    reach: await reach(page, target),
  });
  const rest = await read();
  await target.hover();
  const hover = await read();
  await page.mouse.down();
  const press = await read();
  await page.mouse.move(0, 0);
  await page.mouse.up();
  return { rest, hover, press };
}

for (const { mode, theme, forced } of [
  { mode: 'light', theme: 'light', forced: false },
  { mode: 'dark', theme: 'dark', forced: false },
  { mode: 'forced colors light', theme: 'light', forced: true },
  { mode: 'forced colors dark', theme: 'dark', forced: true },
] as const) {
  test(`a linked or clickable plain card shows hover and press in ${mode}`, async ({ page }) => {
    await open(page, theme, forced);
    for (const name of ['plain-linked', 'plain-button', 'plain-filled']) {
      const target = card(page, `unedged-${name}`);
      const { rest, hover, press } = await pointed(page, target);
      expect.soft(rest.tint.drawn, `${name} draws nothing at rest`).toBe(false);
      expect.soft(hover.image.equals(rest.image), `${name} hover is visible`).toBe(false);
      expect.soft(press.image.equals(rest.image), `${name} press is visible`).toBe(false);
      if (forced) {
        expect.soft(hover.tint.edge, `${name} hover edge`).toBe('solid');
        expect.soft(press.tint.edge, `${name} press edge`).toBe('solid');
      } else {
        expect.soft(press.image.equals(hover.image), `${name} press differs`).toBe(false);
        expect.soft(press.tint.fill, `${name} press fill`).not.toBe(hover.tint.fill);
        expect.soft(hover.tint.edge, `${name} draws no edge`).toBe('none');
      }
      for (const side of [0, 1]) {
        // Forced colors thickens the card's own edge and reaches no further than it.
        expect
          .soft(hover.reach.inside[side]!.equals(rest.reach.inside[side]!), `${name} reaches`)
          .toBe(forced);
        if (forced) {
          expect
            .soft(hover.reach.edge[side]!.equals(rest.reach.edge[side]!), `${name} edge thickens`)
            .toBe(false);
        }
        expect
          .soft(hover.reach.beyond[side]!.equals(rest.reach.beyond[side]!), `${name} stops`)
          .toBe(true);
      }
      expect.soft(hover.words, `${name} hover keeps its words`).toStrictEqual(rest.words);
      expect.soft(press.words, `${name} press keeps its words`).toStrictEqual(rest.words);
    }
  });

  test(`a disabled or plainly static plain card does not change in ${mode}`, async ({ page }) => {
    await open(page, theme, forced);
    for (const name of ['plain-disabled', 'plain']) {
      const { rest, hover, press } = await pointed(page, card(page, `unedged-${name}`));
      for (const [state, seen] of [
        ['hover', hover],
        ['press', press],
      ] as const) {
        expect.soft(seen.tint.drawn, `${name} ${state} draws nothing`).toBe(false);
        expect.soft(seen.image.equals(rest.image), `${name} ${state}`).toBe(true);
      }
    }
  });
}

for (const direction of ['ltr', 'rtl'] as const) {
  test(`the tint never makes a 320px ${direction} page scroll sideways`, async ({ page }) => {
    await resizeAndSettle(page, { width: 320, height: 800 });
    await open(page, 'light');
    await page.evaluate((value) => (document.documentElement.dir = value), direction);
    await card(page, 'unedged-plain-linked').hover();
    const past = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(past).toBeLessThanOrEqual(0);
  });
}
