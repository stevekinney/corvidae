/// <reference lib="dom" />
/**
 * COR-3498: `Hero` and `ArticleHeader` titles can be set at display sizes through custom
 * properties. Each component is rendered with the real server runtime and served with JavaScript
 * off (`scripts/server-rendered-page.ts`), with the properties set in `style`, so what is measured
 * is what Cinder's CSS decides on a first paint.
 */

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  openServerRenderedPage,
  renderServerPage,
  type ServerRenderedPage,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';

const TITLE = 'A long display title about extraordinarily uncharacteristic things';
const DESCRIPTION = 'A description long enough to fill its widest line. '.repeat(6).trim();
const SHORT_DESCRIPTION = 'Short words.';
const LONG_WORD = `See https://example.com/${'verylongpath'.repeat(12)}`;
const DISPLAY_SIZE = 'clamp(2.125rem, calc(-0.244rem + 9.714cqi), 8.5rem)';

const COMPONENTS = [
  {
    name: 'Hero',
    directory: 'hero/src/components/hero/hero',
    root: '.cinder-hero',
    title: '.cinder-hero__title',
    prefix: '--cinder-hero-title',
  },
  {
    name: 'ArticleHeader',
    directory: 'article-header/src/components/article-header/article-header',
    root: '.cinder-article-header',
    title: '.cinder-article-header__title',
    prefix: '--cinder-article-header-title',
  },
] as const;

type Component = (typeof COMPONENTS)[number];
const VARIANTS = [
  'unset',
  'sized',
  'styled',
  'larger-text',
  'larger-text-wide',
  'long-word',
  'short',
  'lone',
  'lone-wide',
] as const;
type Variant = (typeof VARIANTS)[number];

const rendered = new Map<string, ServerRenderedPage>();

function styleFor(component: Component, variant: Variant): string {
  const { prefix } = component;
  if (variant === 'sized') {
    return `${prefix}-font-size: ${DISPLAY_SIZE}; ${prefix}-max-inline-size: 100%;`;
  }
  if (variant === 'styled') {
    return [
      `${prefix}-font-family: 'Courier New', monospace`,
      `${prefix}-font-weight: 300`,
      `${prefix}-letter-spacing: 5px`,
      `${prefix}-line-height: 111px`,
    ].join('; ');
  }
  if (variant === 'larger-text') return 'font-size: 20px;';
  if (variant === 'larger-text-wide') return `font-size: 20px; ${prefix}-max-inline-size: 100%;`;
  if (variant === 'lone-wide') return `${prefix}-max-inline-size: 100%;`;
  // The foundation styles let a paragraph break a long word; only the component's sheet loads here.
  if (variant === 'long-word') return 'font-size: 20px; overflow-wrap: break-word;';
  return '';
}

/** Enough to fill more than the reading width, so their cap is what sets the row's width. */
const TAGS = Array.from({ length: 40 }, (_, index) => ({
  id: `topic-${index + 1}`,
  label: `Topic ${index + 1}`,
}));

function descriptionFor(variant: Variant): string | undefined {
  if (variant === 'lone' || variant === 'lone-wide') return undefined;
  if (variant === 'long-word') return LONG_WORD;
  return variant === 'short' ? SHORT_DESCRIPTION : DESCRIPTION;
}

async function renderVariant(component: Component, variant: Variant): Promise<void> {
  const source = new URL(`../../../${component.directory}.svelte`, import.meta.url).pathname;
  const page = await renderServerPage(source, {
    // Alone, a title's cap is measured in its own large type, so it takes a long one to reach it.
    title: variant.startsWith('lone') ? `${TITLE} `.repeat(4).trim() : TITLE,
    description: descriptionFor(variant),
    ...(component.name === 'ArticleHeader' && { tags: TAGS }),
    style: styleFor(component, variant),
  });
  // The server render returns the body only, so the component's stylesheet joins the served head.
  const css = await Bun.file(
    new URL(`../../../${component.directory}.css`, import.meta.url),
  ).text();
  rendered.set(`${component.name}-${variant}`, {
    ...page,
    document: (theme) =>
      page.document(theme).replace('</head>', () => `<style>${css}</style></head>`),
  });
}

test.beforeAll(async () => {
  await Promise.all(
    COMPONENTS.flatMap((component) => VARIANTS.map((variant) => renderVariant(component, variant))),
  );
});

test.use({ javaScriptEnabled: false });

async function open(
  page: Page,
  component: Component,
  variant: Variant,
  width: number,
): Promise<Locator> {
  await resizeAndSettle(page, { width, height: 900 });
  const served = rendered.get(`${component.name}-${variant}`);
  if (served === undefined) throw new Error(`Nothing rendered for ${component.name}`);
  await openServerRenderedPage(page, served, {
    path: `/server-rendered/display-titles/${component.name}-${variant}`,
  });
  // The host page pads its body, which would make the component narrower than the viewport.
  await page.evaluate(() => {
    document.body.style.padding = '0';
    document.body.style.margin = '0';
  });
  const root = page.locator(component.root);
  await expect(root).toBeVisible();
  const bounds = await root.boundingBox();
  expect(bounds?.width).toBeCloseTo(width, 0);
  return page.locator(component.title);
}

async function computed(title: Locator) {
  return title.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      fontFamily: style.fontFamily,
      fontSize: Number.parseFloat(style.fontSize),
      fontWeight: style.fontWeight,
      letterSpacing: style.letterSpacing,
      lineHeight: style.lineHeight,
    };
  });
}

for (const component of COMPONENTS) {
  test.describe(component.name, () => {
    for (const { width, size } of [
      { width: 390, size: 34 },
      { width: 1440, size: 136 },
    ]) {
      test(`a display size is ${size}px in a ${width}px component`, async ({ page }) => {
        const title = await open(page, component, 'sized', width);
        const { fontSize } = await computed(title);
        expect(fontSize).toBeGreaterThanOrEqual(size - 0.5);
        expect(fontSize).toBeLessThanOrEqual(size + 0.5);
      });
    }

    test('a long display title causes no sideways scroll at 390px', async ({ page }) => {
      const title = await open(page, component, 'sized', 390);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
      // The component clips, so the title must also fit its own box.
      expect(
        await title.evaluate((element) => element.scrollWidth - element.clientWidth),
      ).toBeLessThanOrEqual(0);
      const bounds = await title.boundingBox();
      expect(bounds?.width).toBeLessThanOrEqual(390);
    });

    test('the font, weight, letter spacing and line height properties reach the title', async ({
      page,
    }) => {
      const before = await computed(await open(page, component, 'unset', 1440));
      const after = await computed(await open(page, component, 'styled', 1440));

      expect(after.fontFamily).toContain('Courier New');
      expect(after.fontWeight).toBe('300');
      expect(after.letterSpacing).toBe('5px');
      expect(after.lineHeight).toBe('111px');
      for (const property of ['fontFamily', 'fontWeight', 'letterSpacing', 'lineHeight'] as const) {
        expect(after[property]).not.toBe(before[property]);
      }
    });
  });
}

test('ArticleHeader: the description fills the reading width until the title block is widened', async ({
  page,
}) => {
  const component = COMPONENTS[1];
  const widths = async (variant: Variant) => {
    await open(page, component, variant, 1440);
    const group = await page.locator('.cinder-article-header__hgroup').boundingBox();
    const description = await page.locator('.cinder-article-header__description').boundingBox();
    return { group: group!.width, description: description!.width };
  };
  // The page's text is larger than the description's, so the same `ch` is two different widths.
  const unset = await widths('larger-text');
  expect(unset.description).toBeCloseTo(unset.group, 0);
  const widened = await widths('larger-text-wide');
  expect(widened.group).toBeGreaterThan(unset.group + 100);
  expect(widened.description).toBeCloseTo(unset.description, 0);
});

test('ArticleHeader: a short centred description is as wide as a long one', async ({ page }) => {
  const width = async (variant: Variant) => {
    await open(page, COMPONENTS[1], variant, 1440);
    const description = await page.locator('.cinder-article-header__description').boundingBox();
    return description!.width;
  };
  expect(await width('short')).toBeCloseTo(await width('unset'), 0);
});

test('ArticleHeader: a title with no description widens too, and the tags do not', async ({
  page,
}) => {
  const widths = async (variant: Variant) => {
    await open(page, COMPONENTS[1], variant, 1920);
    await expect(page.locator('.cinder-article-header__hgroup')).toHaveCount(0);
    const title = await page.locator('.cinder-article-header__title').boundingBox();
    const tags = await page.locator('.cinder-article-header__tags').boundingBox();
    return { title: title!.width, tags: tags!.width };
  };
  const unset = await widths('lone');
  const widened = await widths('lone-wide');
  expect(widened.title).toBeGreaterThan(unset.title + 100);
  expect(widened.tags).toBeCloseTo(unset.tags, 0);
  expect(widened.tags).toBeLessThan(widened.title - 100);
});

test('Hero: widening the title leaves the description at the reading width', async ({ page }) => {
  const widths = async (variant: Variant) => {
    await open(page, COMPONENTS[0], variant, 1440);
    const title = await page.locator('.cinder-hero__title').boundingBox();
    const description = await page.locator('.cinder-hero__description').boundingBox();
    return { title: title!.width, description: description!.width };
  };
  const unset = await widths('larger-text');
  const widened = await widths('larger-text-wide');
  expect(widened.title).toBeGreaterThan(unset.title + 100);
  expect(widened.description).toBeCloseTo(unset.description, 0);
});

test('ArticleHeader: a long word in the description stays inside a header narrower than the reading width', async ({
  page,
}) => {
  await open(page, COMPONENTS[1], 'long-word', 560);
  const description = await page.locator('.cinder-article-header__description').boundingBox();
  expect(description!.x).toBeGreaterThanOrEqual(0);
  expect(description!.x + description!.width).toBeLessThanOrEqual(560);
});
