/// <reference lib="dom" />
/**
 * COR-3618: a linked KeyFacts value in the facts of an accent or night hero. It is at least 4.5:1
 * against the lightest and the darkest colour of the band, and against every pixel behind it,
 * at rest, hovered, pressed and focused. The band is a gradient, which axe reports as incomplete.
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Locator, type Page } from '@playwright/test';

const TONES = ['accent', 'night'] as const;
const WIDTHS = [390, 1280] as const;
const THEMES = ['light', 'dark'] as const;
/** WCAG 1.4.3 for text of this size. */
const TEXT_CONTRAST = 4.5;
const LINK = '.cinder-key-facts a';

async function open(page: Page, width: number, theme: 'light' | 'dark') {
  await page.addInitScript((value) => localStorage.setItem('browser-fixture-theme', value), theme);
  await page.emulateMedia({ colorScheme: theme });
  await resizeAndSettle(page, { width, height: 900 });
  await page.goto(`${fixtureRoute('page-header')}&hero-facts=1`);
  await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; }' });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await expect(page.getByTestId('facts-accent')).toBeVisible();
}

/**
 * The lowest contrast of the link's colour against the ends of the band (the accent gradient's two
 * stops; the night base, and its glow painted at full strength over that base) and against every
 * pixel captured behind the link with its text hidden.
 */
async function contrast(page: Page, link: Locator, tone: string): Promise<number> {
  await link.scrollIntoViewIfNeeded();
  const { color, stops } = await link.evaluate((element, band) => {
    const header = element.closest<HTMLElement>('.cinder-page-header')!;
    const token = (name: string) => getComputedStyle(header).getPropertyValue(name).trim();
    return {
      color: getComputedStyle(element).color,
      stops:
        band === 'accent'
          ? [[token('--_cinder-hero-from')], [token('--_cinder-hero-to')]]
          : [
              [token('--_cinder-hero-night')],
              [token('--_cinder-hero-night'), token('--_cinder-hero-glow')],
            ],
    };
  }, tone);
  // The underline is drawn in the text's colour, so it is hidden with the text.
  const hidden = await page.addStyleTag({
    content: `${LINK} { color: transparent !important; text-decoration-color: transparent !important; box-shadow: none !important; }`,
  });
  const png = await link.screenshot();
  await hidden.evaluate((node) => (node as Element).remove());
  return page.evaluate(
    async ({ base64, foreground, layers }) => {
      const image = new Image();
      image.src = `data:image/png;base64,${base64}`;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext('2d', { willReadFrequently: true })!;
      context.drawImage(image, 0, 0);
      const pixels = context.getImageData(0, 0, image.width, image.height).data;
      const behind: string[][] = [...layers];
      for (let index = 0; index < pixels.length; index += 4) {
        behind.push([`rgb(${pixels[index]} ${pixels[index + 1]} ${pixels[index + 2]})`]);
      }
      const luminance = () => {
        const [red = 0, green = 0, blue = 0] = context.getImageData(0, 0, 1, 1).data;
        const linear = (channel: number) => {
          const value = channel / 255;
          return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
        };
        return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);
      };
      const paint = (color: string) => {
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
      };
      return Math.min(
        ...behind.map((stack) => {
          context.clearRect(0, 0, 1, 1);
          for (const layer of stack) paint(layer);
          const back = luminance();
          paint(foreground);
          const front = luminance();
          return (Math.max(front, back) + 0.05) / (Math.min(front, back) + 0.05);
        }),
      );
    },
    { base64: png.toString('base64'), foreground: color, layers: stops },
  );
}

for (const theme of THEMES) {
  for (const width of WIDTHS) {
    for (const tone of TONES) {
      test(`a linked fact on the ${tone} hero is readable at ${width}px in ${theme}`, async ({
        page,
      }) => {
        await open(page, width, theme);
        const link = page.getByTestId(`facts-${tone}`).locator(LINK);
        const readings: Record<string, number> = {};
        readings['rest'] = await contrast(page, link, tone);
        await link.hover();
        readings['hover'] = await contrast(page, link, tone);
        await link.hover();
        await page.mouse.down();
        readings['pressed'] = await contrast(page, link, tone);
        // Released away from the link, so nothing is followed.
        await page.mouse.move(0, 0);
        await page.mouse.up();
        await page.keyboard.press('Tab');
        await link.focus();
        await expect(link).toBeFocused();
        readings['focus'] = await contrast(page, link, tone);
        console.log(`facts ${tone} ${width} ${theme} ${JSON.stringify(readings)}`);
        expect(Object.entries(readings).filter(([, ratio]) => ratio < TEXT_CONTRAST)).toStrictEqual(
          [],
        );
        // Told apart from a fact that is not a link by more than colour.
        await expect(link).toHaveCSS('text-decoration-line', 'underline');
      });
    }
  }
}

test('a linked fact on a band shows its hover without colour', async ({ page }) => {
  await open(page, 1280, 'light');
  const link = page.getByTestId('facts-accent').locator(LINK);
  const resting = await link.evaluate(
    (element) => getComputedStyle(element).textDecorationThickness,
  );
  await link.hover();
  await expect(link).not.toHaveCSS('text-decoration-thickness', resting);
});

for (const theme of THEMES) {
  test(`links off the accent and night bands keep their colours in ${theme}`, async ({ page }) => {
    await open(page, 1280, theme);
    const plain = page.getByTestId('facts-off-band').locator('p a');
    const color = (locator: Locator) =>
      locator.evaluate((element) => getComputedStyle(element).color);
    for (const testId of ['facts-off-band', 'facts-tint']) {
      const link = page.getByTestId(testId).locator(LINK);
      await page.mouse.move(0, 0);
      expect(await color(link)).toBe(await color(plain));
      await plain.hover();
      const hovered = await color(plain);
      await link.hover();
      expect(await color(link)).toBe(hovered);
      await expect(link).toHaveCSS('text-decoration-thickness', 'auto');
    }
  });
}
