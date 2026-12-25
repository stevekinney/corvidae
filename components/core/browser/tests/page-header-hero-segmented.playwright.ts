/// <reference lib="dom" />
/**
 * COR-3592: a SegmentedControl in the actions of an accent or night hero. Every label is at least
 * 4.5:1 against the lightest and the darkest pixel behind it, measured from the rendered page with
 * the text hidden, because the band is a gradient with a dot pattern and the track is translucent,
 * which computed colours cannot see and axe reports as incomplete.
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Locator, type Page } from '@playwright/test';

const TONES = ['accent', 'night'] as const;
const WIDTHS = [320, 390, 1280] as const;
/** WCAG 1.4.3 for text of this size. */
const TEXT_CONTRAST = 4.5;
const OPTION = '.cinder-segmented-control-option';

async function open(page: Page, width: number, theme: 'light' | 'dark' = 'light') {
  await page.addInitScript((value) => localStorage.setItem('browser-fixture-theme', value), theme);
  await page.emulateMedia({ colorScheme: theme });
  await resizeAndSettle(page, { width, height: 900 });
  await page.goto(`${fixtureRoute('page-header')}&hero-segmented=1`);
  await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; }' });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await expect(page.getByTestId('segmented-accent')).toBeVisible();
}

/**
 * The lowest contrast of the option's own text colour against any pixel behind its text: the text
 * is made transparent, the box of the text is captured, and each captured pixel is compared.
 */
async function labelContrast(page: Page, option: Locator): Promise<number> {
  await option.scrollIntoViewIfNeeded();
  // The label's text alone: a stacked row also holds a radio, which is not behind any text.
  const { color, clip } = await option.evaluate((element) => {
    const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const boxes: DOMRect[] = [];
    for (let node = texts.nextNode(); node !== null; node = texts.nextNode()) {
      if (node.textContent?.trim() === '') continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      boxes.push(range.getBoundingClientRect());
    }
    const x = Math.min(...boxes.map((box) => box.left));
    const y = Math.min(...boxes.map((box) => box.top));
    return {
      color: getComputedStyle(element).color,
      clip: {
        x,
        y,
        width: Math.max(...boxes.map((box) => box.right)) - x,
        height: Math.max(...boxes.map((box) => box.bottom)) - y,
      },
    };
  });
  const hidden = await page.addStyleTag({
    content: `${OPTION}, ${OPTION} * { color: transparent !important; }`,
  });
  const png = await page.screenshot({ clip });
  await hidden.evaluate((node) => (node as Element).remove());
  return page.evaluate(
    async ({ base64, foreground }) => {
      const image = new Image();
      image.src = `data:image/png;base64,${base64}`;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (context === null) throw new Error('No 2D canvas.');
      const luminance = ([red = 0, green = 0, blue = 0]: ArrayLike<number> & number[]) => {
        const linear = (channel: number) => {
          const value = channel / 255;
          return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
        };
        return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);
      };
      context.drawImage(image, 0, 0);
      const pixels = context.getImageData(0, 0, image.width, image.height).data;
      let lowest = Number.POSITIVE_INFINITY;
      for (let index = 0; index < pixels.length; index += 4) {
        const behind = [pixels[index]!, pixels[index + 1]!, pixels[index + 2]!];
        // A translucent label colour is painted over the pixel before it is compared.
        context.fillStyle = `rgb(${behind.join(' ')})`;
        context.fillRect(0, 0, 1, 1);
        context.fillStyle = foreground;
        context.fillRect(0, 0, 1, 1);
        const text = Array.from(context.getImageData(0, 0, 1, 1).data.subarray(0, 3));
        const [light, dark] = [luminance(text), luminance(behind)].toSorted((a, b) => b - a);
        lowest = Math.min(lowest, (light! + 0.05) / (dark! + 0.05));
      }
      return lowest;
    },
    { base64: png.toString('base64'), foreground: color },
  );
}

/** The mean luminance of what an option paints behind its label. */
async function paintedLuminance(page: Page, option: Locator): Promise<number> {
  await option.scrollIntoViewIfNeeded();
  const hidden = await page.addStyleTag({
    content: `${OPTION}, ${OPTION} * { color: transparent !important; }`,
  });
  const png = await option.screenshot();
  await hidden.evaluate((node) => (node as Element).remove());
  return page.evaluate(async (base64) => {
    const image = new Image();
    image.src = `data:image/png;base64,${base64}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, image.width, image.height).data;
    const linear = (channel: number) => {
      const value = channel / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    };
    let total = 0;
    for (let index = 0; index < pixels.length; index += 4) {
      total +=
        0.2126 * linear(pixels[index]!) +
        0.7152 * linear(pixels[index + 1]!) +
        0.0722 * linear(pixels[index + 2]!);
    }
    return total / (pixels.length / 4);
  }, png.toString('base64'));
}

/** The WCAG contrast ratio of two luminances. */
function luminanceRatio(first: number, second: number): number {
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

/** Every option's contrast in one tone, keyed by control and label. */
async function contrasts(page: Page, tone: string): Promise<Record<string, number>> {
  const options = page.getByTestId(`segmented-${tone}`).locator(OPTION);
  const readings: Record<string, number> = {};
  for (const option of await options.all()) {
    const key = await option.evaluate(
      (element) =>
        `${element.closest('.cinder-segmented-control')?.id.split('-').at(-1)} ${element.textContent?.trim()}`,
    );
    readings[key] = Math.round((await labelContrast(page, option)) * 100) / 100;
  }
  return readings;
}

/** Narrower than the options, so a radio control falls back to its stacked radio list. */
async function stack(control: Locator, inlineSize = 'var(--cinder-space-24)') {
  await control.evaluate((element, size) => {
    element.closest<HTMLElement>('.cinder-page-header__hero-actions')!.style.inlineSize = size;
  }, inlineSize);
  await expect(control).toHaveAttribute('data-cinder-orientation', 'vertical');
}

for (const width of WIDTHS) {
  for (const tone of TONES) {
    test(`every label on the ${tone} hero is readable at ${width}px`, async ({
      page,
    }, testInfo) => {
      await open(page, width);
      const readings = await contrasts(page, tone);
      await testInfo.attach('contrast', {
        body: JSON.stringify(readings),
        contentType: 'application/json',
      });
      console.log(`contrast ${tone} ${width} ${JSON.stringify(readings)}`);
      expect(Object.keys(readings)).toHaveLength(20);
      expect(Object.entries(readings).filter(([, ratio]) => ratio < TEXT_CONTRAST)).toStrictEqual(
        [],
      );
    });
  }
}

const CHOSEN = `${OPTION}:is([data-cinder-selected], [data-cinder-current], [data-cinder-pressed])`;

/** What an option or control paints. Fill and label are read back as sRGB, so that the same
 * colour written in two colour spaces compares equal. */
function paint(locator: Locator) {
  return locator.evaluate((element) => {
    const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    if (context === null) throw new Error('No 2D canvas.');
    const srgb = (color: string): string => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      return Array.from(context.getImageData(0, 0, 1, 1).data).join(' ');
    };
    const style = getComputedStyle(element);
    return {
      background: srgb(style.backgroundColor),
      color: srgb(style.color),
      edge: srgb(style.borderTopColor),
      shadow: style.boxShadow,
      separator: getComputedStyle(element, '::before').content,
    };
  });
}

for (const tone of TONES) {
  test(`the ${tone} hero draws a white pill on a track with no edge or separators`, async ({
    page,
  }) => {
    await open(page, 1280);
    const section = page.getByTestId(`segmented-${tone}`);
    const primary = await paint(section.getByRole('button', { name: 'Reserve' }));
    // `current` (navigation), `selected` (radio group, detached) and `pressed` (multiple).
    for (const control of ['days', 'radio', 'pressed', 'detached']) {
      const chosen = section.locator(`#segmented-${tone}-${control}`).locator(CHOSEN);
      await expect(chosen).toHaveCount(1);
      const pill = await paint(chosen);
      expect({ control, background: pill.background, color: pill.color }).toStrictEqual({
        control,
        background: primary.background,
        color: primary.color,
      });
    }
    for (const control of ['days', 'radio', 'pressed', 'detached', 'off']) {
      const root = section.locator(`#segmented-${tone}-${control}`);
      const track = await paint(root);
      expect(track.shadow, `${control} track edge`).toBe('none');
      await expect(root).toHaveCSS('border-top-width', '0px');
      for (const option of await root.locator(OPTION).all()) {
        const { separator } = await paint(option);
        expect(separator, `${control} separator`).toBe('none');
      }
    }
    // A detached option has a border of its own, transparent on the band.
    for (const option of await section.locator(`#segmented-${tone}-detached ${OPTION}`).all()) {
      const { edge } = await paint(option);
      expect(edge.endsWith(' 0'), 'detached edge').toBe(true);
    }
  });

  for (const width of WIDTHS) {
    test(`hover and press read on the ${tone} hero at ${width}px`, async ({ page }) => {
      await open(page, width);
      const days = page.getByTestId(`segmented-${tone}`).locator(`#segmented-${tone}-days`);
      // The last day that can be pressed, at the inline end, and the chosen pill.
      for (const option of [days.getByRole('link', { name: 'Sun' }), days.locator(CHOSEN)]) {
        await option.scrollIntoViewIfNeeded();
        const resting = await paint(option);
        await option.hover();
        const hovered = await paint(option);
        expect(hovered.background).not.toBe(resting.background);
        expect(await labelContrast(page, option)).toBeGreaterThanOrEqual(TEXT_CONTRAST);
        await option.hover();
        await page.mouse.down();
        expect(await labelContrast(page, option)).toBeGreaterThanOrEqual(TEXT_CONTRAST);
        // Released away from the option, so nothing is chosen.
        await page.mouse.move(0, 0);
        await page.mouse.up();
      }
    });
  }

  test(`a press shows at least as much as hover on the ${tone} hero`, async ({
    page,
    browser,
    baseURL,
  }) => {
    await open(page, 1280);
    const touchContext = await browser.newContext({
      ...(baseURL === undefined ? {} : { baseURL }),
      hasTouch: true,
      isMobile: true,
    });
    const touch = await touchContext.newPage();
    await open(touch, 1280);
    expect(await touch.evaluate(() => matchMedia('(hover: hover)').matches)).toBe(false);
    // One option near each end of the band.
    for (const name of ['Mon', 'Sun']) {
      const idle = (target: Page) =>
        target.locator(`#segmented-${tone}-days`).getByRole('link', { name });
      const resting = await paintedLuminance(page, idle(page));
      await idle(page).hover();
      const hover = luminanceRatio(await paintedLuminance(page, idle(page)), resting);
      for (const target of [page, touch]) {
        const rest = target === page ? resting : await paintedLuminance(target, idle(target));
        await idle(target).hover();
        await target.mouse.down();
        const pressed = await paintedLuminance(target, idle(target));
        await target.mouse.move(0, 0);
        await target.mouse.up();
        const press = luminanceRatio(pressed, rest);
        const pointer = target === page ? 'mouse' : 'touch';
        console.log(
          `press ${tone} ${name} ${pointer} ${press.toFixed(3)} hover ${hover.toFixed(3)}`,
        );
        expect(press).toBeGreaterThanOrEqual(hover);
      }
    }
    await touchContext.close();
  });

  test(`a wholly disabled control keeps its track on the ${tone} hero`, async ({ page }) => {
    await open(page, 1280);
    const control = page.locator(`#segmented-${tone}-off`);
    await expect(control).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  });

  test(`stacked disabled radios are dimmed on the ${tone} hero only`, async ({ page }) => {
    await open(page, 320);
    for (const [hero, dimmed] of [
      [tone, true],
      ['tint', false],
    ] as const) {
      const control = page.locator(`#segmented-${hero}-off`);
      await stack(control, 'var(--cinder-space-12)');
      for (const radio of await control.locator('.cinder-radio-row__control').all()) {
        if (dimmed) await expect(radio).not.toHaveCSS('filter', 'none');
        else await expect(radio).toHaveCSS('filter', 'none');
      }
    }
  });

  test(`asking for more contrast keeps the edges on the ${tone} hero`, async ({ page }) => {
    await page.emulateMedia({ contrast: 'more' });
    await open(page, 1280);
    const days = page.locator(`#segmented-${tone}-days`);
    await expect(days).toHaveCSS('box-shadow', /inset/u);
    await expect(days.locator(CHOSEN)).not.toHaveCSS('box-shadow', /rgba\(0, 0, 0, 0\) 0px/u);
  });

  test(`the focus ring reads on the ${tone} hero`, async ({ page }) => {
    await open(page, 1280);
    const days = page.getByTestId(`segmented-${tone}`).locator(`#segmented-${tone}-days`);
    const idle = days.getByRole('link', { name: 'Sun' });
    const chosen = days.locator(CHOSEN);

    // The white ring, on the chosen pill and on an idle option.
    await page.keyboard.press('Tab');
    for (const option of [chosen, idle]) {
      await option.focus();
      await expect(option).toBeFocused();
      const focused = await paint(option);
      expect(focused.shadow).toContain('oklch(1 0 0) 0px 0px 0px 2px');
    }
    // The white ring merges into the white pill, so the chosen option also rings itself inside.
    await chosen.focus();
    const ringed = await paint(chosen);
    expect(ringed.shadow).toContain('oklch(0.42 0.2 272) 0px 0px 0px 2px inset');
  });

  test(`forced colors keep the choice and the options apart on the ${tone} hero`, async ({
    page,
  }) => {
    await open(page, 1280);
    await page.emulateMedia({ forcedColors: 'active' });
    const days = page.getByTestId(`segmented-${tone}`).locator(`#segmented-${tone}-days`);
    const chosen = await paint(days.locator(CHOSEN));
    const idle = days.getByRole('link', { name: 'Mon' });
    const resting = await paint(idle);
    expect(chosen.background).not.toBe(resting.background);
    await expect(idle).toHaveCSS('outline-style', 'solid');
    // The band's colours are not set here, so the control keeps its own forced-colors treatment.
    await expect(days).not.toHaveCSS('box-shadow', /oklch/);
    expect(resting.separator).toBe('""');
  });
}

/**
 * How light the label paints over one dark backdrop, so that an opaque grey and a translucent
 * white can be ranked.
 */
async function labelBrightness(option: Locator): Promise<number> {
  return option.evaluate((element) => {
    const context = document.createElement('canvas').getContext('2d')!;
    context.fillStyle = 'rgb(40 30 150)';
    context.fillRect(0, 0, 1, 1);
    context.fillStyle = getComputedStyle(element).color;
    context.fillRect(0, 0, 1, 1);
    const [red = 0, green = 0, blue = 0] = context.getImageData(0, 0, 1, 1).data;
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  });
}

for (const tone of TONES) {
  test(`a disabled option or tab on the ${tone} hero is quieter than an enabled one`, async ({
    page,
  }) => {
    await open(page, 1280);
    const hero = page.getByTestId(`segmented-${tone}`);
    const pairs = [
      [`#segmented-${tone}-days`, 'Sun', 'Later'],
      [`#segmented-${tone}-radio`, 'Map', 'Saved'],
      [`#segmented-${tone}-tablist`, 'Drink', 'Bar'],
    ] as const;
    for (const [control, enabledName, disabledName] of pairs) {
      const options = hero.locator(control).locator(OPTION);
      const enabled = options.filter({ hasText: enabledName });
      const disabled = options.filter({ hasText: disabledName });
      expect(await labelBrightness(enabled)).toBeGreaterThan(await labelBrightness(disabled));
      await expect(disabled).toHaveCSS('font-weight', '400');
    }
    const tab = hero.locator(`#segmented-${tone}-tablist`).getByRole('tab', { name: 'Drink' });
    await tab.hover();
    expect(await labelContrast(page, tab)).toBeGreaterThanOrEqual(TEXT_CONTRAST);
  });
}

for (const tone of TONES) {
  test(`a disabled choice stacked on the ${tone} hero is readable without a pill`, async ({
    page,
  }) => {
    await open(page, 320);
    const control = page.locator(`#segmented-${tone}-off`);
    // "On" and "Off" still share a row at the wider size.
    await stack(control, 'var(--cinder-space-12)');
    for (const option of await control.locator(OPTION).all()) {
      await expect(option).toBeDisabled();
      expect(await labelContrast(page, option)).toBeGreaterThanOrEqual(TEXT_CONTRAST);
    }
  });
}

test('a stacked, focused choice keeps a readable label on its pill', async ({ page }) => {
  await open(page, 320);
  const radio = page.locator('#segmented-accent-radio');
  await stack(radio);
  const chosen = radio.locator(CHOSEN);
  expect(await labelContrast(page, chosen)).toBeGreaterThanOrEqual(TEXT_CONTRAST);
  await page.keyboard.press('Tab');
  await chosen.focus();
  expect(await labelContrast(page, chosen)).toBeGreaterThanOrEqual(TEXT_CONTRAST);
});

test('the tint hero keeps the control it had', async ({ page }) => {
  await open(page, 1280);
  const days = page.locator('#segmented-tint-days');
  const track = await paint(days);
  expect(track.shadow).toContain('inset');
  const option = await paint(days.getByRole('link', { name: 'Tue' }));
  expect(option.separator).toBe('""');
});
