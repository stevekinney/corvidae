/// <reference lib="dom" />
/**
 * COR-3500: `FeatureList`'s linked titles, item links and title settings, on server HTML with
 * JavaScript off (`scripts/server-rendered-page.ts`), so the links are real anchors and the layout
 * is what Cinder's CSS alone decides.
 */

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  openServerRenderedPage,
  renderServerPage,
  type ServerRenderedPage,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';

const SOURCE = new URL('./server-rendered/feature-list-links.svelte', import.meta.url).pathname;
// The server render returns the body only, so the stylesheets join the served head, each after the
// ones it is built from.
const STYLESHEETS = [
  '../../../link/src/components/link/link.css',
  '../../../feature-list/src/components/feature-list/feature-list.css',
];
const VARIANTS = {
  unset: '',
  font: "--cinder-feature-list-title-font-family: 'Courier New', monospace;",
  sized: [
    '--cinder-feature-list-title-font-size: clamp(2.125rem, 4cqi, 2.5625rem)',
    '--cinder-feature-list-title-font-weight: 300',
    '--cinder-feature-list-title-letter-spacing: -1px',
    '--cinder-feature-list-title-line-height: 52px',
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
    path: `/server-rendered/feature-list-links/${variant}`,
  });
  await expect(page.locator('.cinder-feature-list')).toHaveCount(3);
}

/** The linked and the plain title of one presentation. */
function titles(page: Page, presentation: 'grid' | 'list'): { linked: Locator; plain: Locator } {
  const all = page.getByTestId(presentation).locator('.cinder-feature-list__title');
  return { linked: all.nth(0), plain: all.nth(1) };
}

async function type(title: Locator) {
  return title.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      fontFamily: style.fontFamily,
      fontSize: style.fontSize,
      fontWeight: style.fontWeight,
      letterSpacing: style.letterSpacing,
      lineHeight: style.lineHeight,
    };
  });
}

for (const presentation of ['grid', 'list'] as const) {
  test(`${presentation}: the title link and each entry are anchors with their addresses`, async ({
    page,
  }) => {
    await open(page, 1280);
    const root = page.getByTestId(presentation);
    await expect(titles(page, presentation).linked.locator('a')).toHaveAttribute('href', '#cinder');
    const entries = root.locator('.cinder-feature-list__links > li > a');
    expect(
      await entries.evaluateAll((links) => links.map((link) => link.getAttribute('href'))),
    ).toEqual(['#github', '#npm', '#writing', '#documentation', '#changelog', '#examples']);
    await expect(entries.nth(0)).toHaveAccessibleName('GitHub about Cinder');
  });

  test(`${presentation}: the links sit in a row, a space-4 apart`, async ({ page }) => {
    await open(page, 1280);
    const items = page.getByTestId(presentation).locator('.cinder-feature-list__links > li');
    const first = await items.nth(0).boundingBox();
    const second = await items.nth(1).boundingBox();
    expect(second!.y).toBeCloseTo(first!.y, 0);
    expect(second!.x - (first!.x + first!.width)).toBeCloseTo(16, 0);
  });

  test(`${presentation}: six links cause no sideways scroll at 320px`, async ({ page }) => {
    await open(page, 320);
    const list = page.getByTestId(presentation).locator('.cinder-feature-list__links');
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(0);
    expect(
      await list.evaluate((element) => element.scrollWidth - element.clientWidth),
    ).toBeLessThanOrEqual(0);
    // They wrap: the last link sits below the first.
    const first = await list.locator('a').first().boundingBox();
    const last = await list.locator('a').last().boundingBox();
    expect(last!.y).toBeGreaterThan(first!.y);
  });
}

test('in the list presentation the period follows the title link', async ({ page }) => {
  await open(page, 1280);
  const { linked } = titles(page, 'list');
  expect(await linked.evaluate((element) => getComputedStyle(element, '::after').content)).toBe(
    '"."',
  );
  expect(
    await linked.locator('a').evaluate((element) => getComputedStyle(element, '::after').content),
  ).toBe('none');
  await expect(linked.locator('a')).toHaveText('Cinder');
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
  for (const presentation of ['grid', 'list'] as const) {
    const { linked, plain } = titles(page, presentation);
    for (const heading of [linked, plain]) {
      expect(await spacingRatio(heading)).toBeCloseTo(base, 4);
    }
  }
});

test('the font property sets plain and linked titles and not the description', async ({ page }) => {
  await open(page, 1280, 'font');
  for (const presentation of ['grid', 'list'] as const) {
    const { linked, plain } = titles(page, presentation);
    for (const title of [linked.locator('a'), plain]) {
      await expect(title).toHaveCSS('font-family', /Courier New/u);
    }
    await expect(
      page.getByTestId(presentation).locator('.cinder-feature-list__description').first(),
    ).not.toHaveCSS('font-family', /Courier New/u);
  }
});

test('the size, weight, letter spacing and line height reach grid titles', async ({ page }) => {
  await open(page, 1280, 'sized');
  const { linked, plain } = titles(page, 'grid');
  for (const title of [plain, linked, linked.locator('a')]) {
    // 4cqi of the wide list is past the clamp's 41px.
    await expect(title).toHaveCSS('font-size', '41px');
    await expect(title).toHaveCSS('font-weight', '300');
    await expect(title).toHaveCSS('letter-spacing', '-1px');
    await expect(title).toHaveCSS('line-height', '52px');
  }
});

test('a list title keeps its size and line height', async ({ page }) => {
  await open(page, 1280);
  const before = await type(titles(page, 'list').plain);
  await open(page, 1280, 'sized');
  const after = await type(titles(page, 'list').plain);
  expect(after.fontSize).toBe(before.fontSize);
  expect(after.lineHeight).toBe(before.lineHeight);
  expect(after.fontWeight).toBe('300');
  expect(after.letterSpacing).toBe('-1px');
});

test('a word wider than its column wraps in a title with an inline icon', async ({ page }) => {
  await open(page, 320);
  const title = page.getByTestId('inline').locator('.cinder-feature-list__title');
  await expect(title.locator('svg')).toBeVisible();
  expect(
    await title.evaluate((element) => element.scrollWidth - element.clientWidth),
  ).toBeLessThanOrEqual(0);
});

test('a long title at the set size causes no sideways scroll at 320px', async ({ page }) => {
  await open(page, 320, 'sized');
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
  const { plain } = titles(page, 'grid');
  expect(
    await plain.evaluate((element) => element.scrollWidth - element.clientWidth),
  ).toBeLessThanOrEqual(0);
});
