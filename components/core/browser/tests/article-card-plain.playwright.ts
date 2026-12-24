/// <reference lib="dom" />
/**
 * COR-3499: `ArticleCard`'s `plain` layout and title settings, on server HTML with JavaScript off
 * (`scripts/server-rendered-page.ts`), so what is measured is what Cinder's CSS alone decides.
 */

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  openServerRenderedPage,
  renderServerPage,
  type ServerRenderedPage,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';

const SOURCE = new URL('./server-rendered/article-card-plain.svelte', import.meta.url).pathname;
// The server render returns the body only, so the stylesheets join the served head, each after the
// ones it is built from.
const STYLESHEETS = [
  '../../../link/src/components/link/link.css',
  '../../../badge/src/components/badge/badge.css',
  '../../../article-card/src/components/article-card/article-card.css',
];
const VARIANTS = {
  unset: '',
  font: "--cinder-article-card-title-font-family: 'Courier New', monospace;",
  sized: [
    '--cinder-article-card-title-font-size: clamp(1.875rem, 4cqi, 2.3125rem)',
    '--cinder-article-card-title-font-weight: 300',
    '--cinder-article-card-title-letter-spacing: -1px',
    '--cinder-article-card-title-line-height: 48px',
  ].join('; '),
} as const;

type Variant = keyof typeof VARIANTS;

const rendered = new Map<Variant, ServerRenderedPage>();

test.beforeAll(async () => {
  const css = await Promise.all(
    STYLESHEETS.map((path) => Bun.file(new URL(path, import.meta.url)).text()),
  );
  const foundation = await Bun.file(
    new URL('../../../foundation/src/styles/foundation.css', import.meta.url),
  ).text();
  // The foundation goes in its own layer, as `cinder/styles` imports it, so the components' layer
  // outranks it here as it does in an application.
  const styles = [`@layer cinder.foundation { ${foundation} }`, ...css]
    .map((sheet) => `<style>${sheet}</style>`)
    .join('');
  await Promise.all(
    (Object.keys(VARIANTS) as Variant[]).map(async (variant) => {
      const page = await renderServerPage(SOURCE, { style: VARIANTS[variant] });
      rendered.set(variant, {
        ...page,
        document: (theme) => page.document(theme).replace('</head>', () => `${styles}</head>`),
      });
    }),
  );
});

test.use({ javaScriptEnabled: false });

async function open(page: Page, width: number, variant: Variant = 'unset'): Promise<void> {
  await resizeAndSettle(page, { width, height: 900 });
  const document = rendered.get(variant);
  if (document === undefined) throw new Error(`Nothing rendered for ${variant}`);
  await openServerRenderedPage(page, document, {
    path: `/server-rendered/article-card-plain/${variant}`,
  });
  await expect(page.locator('.cinder-article-card')).toHaveCount(5);
}

const card = (page: Page, id: string): Locator => page.getByTestId(id);
const title = (page: Page, id: string): Locator =>
  card(page, id).locator('.cinder-article-card__title');

async function box(locator: Locator) {
  const bounds = await locator.boundingBox();
  if (bounds === null) throw new Error('Expected a box');
  return bounds;
}

/** The text baseline of an element's first line, found with an empty inline block. */
async function baseline(locator: Locator): Promise<number> {
  return locator.evaluate((element) => {
    // A badge is a flex box, so its text is measured inside a single item of its own.
    let host: Element = element;
    if (getComputedStyle(element).display.includes('flex')) {
      host = document.createElement('span');
      host.append(...element.childNodes);
      element.append(host);
    }
    const probe = document.createElement('span');
    probe.style.cssText = 'display:inline-block;inline-size:0;block-size:0';
    host.prepend(probe);
    const { bottom } = probe.getBoundingClientRect();
    probe.remove();
    return bottom;
  });
}

async function expectDateBesideBody(page: Page): Promise<void> {
  for (const [id, firstLine] of [
    ['short', '.cinder-article-card__title'],
    ['badged', '.cinder-badge'],
  ] as const) {
    const subject = card(page, id);
    const cardBox = await box(subject);
    const date = await box(subject.locator('time'));
    const body = await box(subject.locator('.cinder-article-card__body'));
    // An 8rem column, then a space-6 gap.
    expect(date.x).toBeCloseTo(cardBox.x, 0);
    expect(body.x - cardBox.x).toBeCloseTo(128 + 24, 0);
    const offset =
      (await baseline(subject.locator('time'))) - (await baseline(subject.locator(firstLine)));
    expect(Math.abs(offset)).toBeLessThanOrEqual(1);
  }
}

test('plain draws no border, radius, background, shadow or body padding, at rest and on hover', async ({
  page,
}) => {
  await open(page, 1280);
  const subject = card(page, 'short');
  const flat = async () =>
    subject.evaluate((element) => {
      const style = getComputedStyle(element);
      const body = element.querySelector('.cinder-article-card__body');
      return {
        border: style.borderTopWidth,
        radius: style.borderTopLeftRadius,
        background: style.backgroundColor,
        shadow: style.boxShadow,
        padding: body === null ? 'missing' : getComputedStyle(body).padding,
      };
    });
  const expected = {
    border: '0px',
    radius: '0px',
    background: 'rgba(0, 0, 0, 0)',
    shadow: 'none',
    padding: '0px',
  };
  expect(await flat()).toEqual(expected);
  await subject.hover();
  expect(await flat()).toEqual(expected);
});

test('from 32rem the date has its own column, on the first line of the body', async ({ page }) => {
  await open(page, 1280);
  await expectDateBesideBody(page);
});

test('below 32rem the date sits above the title with a space-1 gap', async ({ page }) => {
  await open(page, 390);
  const subject = card(page, 'short');
  const date = await box(subject.locator('time'));
  const body = await box(subject.locator('.cinder-article-card__body'));
  expect(body.x).toBeCloseTo(date.x, 0);
  expect(body.y - (date.y + date.height)).toBeCloseTo(4, 0);
});

test('every title starts at the same position, whatever the date', async ({ page }) => {
  await open(page, 1280);
  const starts: number[] = [];
  for (const id of ['short', 'badged', 'portuguese', 'undated']) {
    const bounds = await box(title(page, id));
    starts.push(bounds.x);
  }
  for (const start of starts) expect(start).toBeCloseTo(starts[0]!, 0);
});

test('the title link is the one tab stop and covers the card; hovering underlines it', async ({
  page,
}) => {
  await open(page, 1280);
  const subject = card(page, 'short');
  const link = subject.locator('a');
  await expect(link).toHaveCount(1);
  await expect(link).toHaveCSS('text-decoration-line', 'none');

  const bounds = await box(subject);
  for (const point of [
    { x: bounds.x + 4, y: bounds.y + 4 },
    { x: bounds.x + bounds.width - 4, y: bounds.y + bounds.height - 4 },
  ]) {
    const hit = await page.evaluate(
      ({ x, y }) => document.elementFromPoint(x, y)?.closest('a')?.getAttribute('href') ?? null,
      point,
    );
    expect(hit).toBe('#short');
  }

  await page.mouse.move(bounds.x + 4, bounds.y + 4);
  await expect(link).toHaveCSS('text-decoration-line', 'underline');
});

test('keyboard focus draws the card focus ring, also in forced colors', async ({ page }) => {
  await open(page, 1280);
  const subject = card(page, 'short');
  await page.keyboard.press('Tab');
  await expect(subject.locator('a')).toBeFocused();
  await expect(subject).not.toHaveCSS('box-shadow', 'none');

  // The pointer over the card must not replace the ring with a hover style.
  await subject.hover();
  await expect(subject).not.toHaveCSS('box-shadow', 'none');

  await page.emulateMedia({ forcedColors: 'active' });
  await expect(subject).toHaveCSS('outline-style', 'solid');
  await expect(subject).not.toHaveCSS('outline-width', '0px');
});

/** Letter spacing as a share of the font size, since the base heading's is set in `em`. */
async function spacingRatio(locator: Locator): Promise<number> {
  return locator.evaluate((element) => {
    const style = getComputedStyle(element);
    return Number.parseFloat(style.letterSpacing) / Number.parseFloat(style.fontSize);
  });
}

test("an unset title keeps the base heading's letter spacing", async ({ page }) => {
  await open(page, 1280);
  const base = await spacingRatio(page.getByTestId('base-heading'));
  // Negative only when the foundation loaded; `normal` parses to NaN.
  expect(base).toBeLessThan(0);
  expect(await spacingRatio(title(page, 'short'))).toBeCloseTo(base, 4);
});

test('the font property sets the title and nothing else', async ({ page }) => {
  await open(page, 1280, 'font');
  const subject = card(page, 'short');
  await expect(title(page, 'short')).toHaveCSS('font-family', /Courier New/u);
  await expect(subject.locator('time')).not.toHaveCSS('font-family', /Courier New/u);
  await expect(subject.locator('.cinder-article-card__excerpt')).not.toHaveCSS(
    'font-family',
    /Courier New/u,
  );
});

test('the size, weight, letter spacing and line height reach a plain title, still aligned', async ({
  page,
}) => {
  await open(page, 1280, 'sized');
  const heading = title(page, 'short');
  await expect(heading).toHaveCSS('font-size', '37px');
  await expect(heading).toHaveCSS('font-weight', '300');
  await expect(heading).toHaveCSS('letter-spacing', '-1px');
  await expect(heading).toHaveCSS('line-height', '48px');
  await expectDateBesideBody(page);

  // Just over 32rem, where the column first appears.
  await resizeAndSettle(page, { width: 600, height: 900 });
  await expectDateBesideBody(page);
});

test('the settings reach a featured title, which has a size of its own', async ({ page }) => {
  await open(page, 1280);
  await expect(title(page, 'featured')).not.toHaveCSS('font-size', '37px');
  await open(page, 1280, 'sized');
  const heading = title(page, 'featured');
  await expect(heading).toHaveCSS('font-size', '37px');
  await expect(heading).toHaveCSS('font-weight', '300');
  await expect(heading).toHaveCSS('letter-spacing', '-1px');
  await expect(heading).toHaveCSS('line-height', '48px');
});

test('a long title at the set size causes no sideways scroll at 320px', async ({ page }) => {
  await open(page, 320, 'sized');
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
  expect(
    await title(page, 'undated').evaluate((element) => element.scrollWidth - element.clientWidth),
  ).toBeLessThanOrEqual(0);
});
