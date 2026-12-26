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

// ── COR-3604: a control with more options than it can show ──────────────────

/** Where the fade is, what is under it and where the page is, read from one scroll container. */
function scrollState(control: Locator) {
  return control.evaluate((element) => {
    const container = element.parentElement!;
    const style = getComputedStyle(container);
    const frame = container.getBoundingClientRect();
    // One and a half lines of the scroller, the recipe's fade.
    const fade = 1.5 * Number.parseFloat(style.lineHeight);
    const start = container.hasAttribute('data-cinder-overflows-inline-start');
    const end = container.hasAttribute('data-cinder-overflows-inline-end');
    const rtl = style.direction === 'rtl';
    // The attributes name the inline ends; the clear area is in physical pixels.
    const low = frame.left + ((rtl ? end : start) ? fade : 0);
    const high = frame.right - ((rtl ? start : end) ? fade : 0);
    // The box's padding is the room an option's focus ring takes past the option.
    const ring = Number.parseFloat(style.paddingLeft);
    const under = (option: Element) => {
      const box = option.getBoundingClientRect();
      return box.left - ring < low - 1 || box.right + ring > high + 1;
    };
    const chosen = element.querySelector(
      '[data-cinder-selected], [data-cinder-current], [data-cinder-pressed]',
    )!;
    const focused = element.querySelector(':focus-visible');
    return {
      overflows: container.scrollWidth - container.clientWidth > 1,
      start,
      end,
      mask: style.maskImage,
      chosenUnder: under(chosen),
      focusedUnder: focused === null ? null : under(focused),
      pageScroll: window.scrollY,
    };
  });
}

/** One reading of {@link scrollState}. */
async function stateOf<Key extends keyof Awaited<ReturnType<typeof scrollState>>>(
  control: Locator,
  key: Key,
) {
  const state = await scrollState(control);
  return state[key];
}

/** Scrolls the control's container to one end or the middle of its range. */
async function scrollControl(control: Locator, where: 'start' | 'middle' | 'end') {
  await control.evaluate(async (element, to) => {
    const container = element.parentElement!;
    const range = container.scrollWidth - container.clientWidth;
    const sign = getComputedStyle(container).direction === 'rtl' ? -1 : 1;
    container.scrollLeft = sign * { start: 0, middle: range / 2, end: range }[to];
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, where);
}

/**
 * How far the outermost column of pixels at one side of the control's container differs from the
 * same column with the control hidden. A faded end lets the band through, so the two agree.
 */
async function edgeDifference(page: Page, control: Locator, side: 'left' | 'right') {
  await control.scrollIntoViewIfNeeded();
  const box = (await control.locator('xpath=..').boundingBox())!;
  const clip = {
    x: side === 'left' ? Math.ceil(box.x) : Math.floor(box.x + box.width) - 1,
    y: box.y,
    width: 1,
    height: box.height,
  };
  const shown = await page.screenshot({ clip });
  const hidden = await page.addStyleTag({
    content: `#${await control.getAttribute('id')} { visibility: hidden !important; }`,
  });
  const behind = await page.screenshot({ clip });
  await hidden.evaluate((node) => (node as Element).remove());
  return page.evaluate(
    async ([first, second]) => {
      const pixels = async (base64: string) => {
        const image = new Image();
        image.src = `data:image/png;base64,${base64}`;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        const context = canvas.getContext('2d')!;
        context.drawImage(image, 0, 0);
        return context.getImageData(0, 0, image.width, image.height).data;
      };
      const [a, b] = [await pixels(first!), await pixels(second!)];
      let most = 0;
      for (let index = 0; index < a.length; index += 1) {
        most = Math.max(most, Math.abs(a[index]! - b[index]!));
      }
      return most;
    },
    [shown.toString('base64'), behind.toString('base64')],
  );
}

async function openOverflow(page: Page, width: number, direction: 'ltr' | 'rtl') {
  await resizeAndSettle(page, { width, height: 700 });
  await page.goto(`${fixtureRoute('page-header')}&segmented-overflow=1&direction=${direction}`);
  await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; }' });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await expect(page.locator('#overflow-days')).toBeVisible();
}

const OVERFLOWING = ['overflow-days', 'overflow-nights'] as const;

for (const width of [320, 390]) {
  for (const direction of ['ltr', 'rtl'] as const) {
    for (const forcedColors of ['none', 'active'] as const) {
      const name = `${width}px ${direction}, forced colors ${forcedColors}`;

      test(`an overflowing control fades only where options are hidden, ${name}`, async ({
        page,
      }) => {
        await page.emulateMedia({ forcedColors });
        await openOverflow(page, width, direction);
        const [startSide, endSide] =
          direction === 'ltr' ? (['left', 'right'] as const) : (['right', 'left'] as const);
        for (const id of OVERFLOWING) {
          const control = page.locator(`#${id}`);
          for (const [where, start, end] of [
            ['start', false, true],
            ['middle', true, true],
            ['end', true, false],
          ] as const) {
            await scrollControl(control, where);
            await expect
              .poll(async () => {
                const state = await scrollState(control);
                return { start: state.start, end: state.end };
              })
              .toStrictEqual({ start, end });
            expect(await stateOf(control, 'mask')).toContain('linear-gradient');
            if (start) expect(await edgeDifference(page, control, startSide)).toBeLessThan(16);
            if (end) expect(await edgeDifference(page, control, endSide)).toBeLessThan(16);
          }
        }
        const fits = await scrollState(page.locator('#overflow-fits'));
        expect(fits).toMatchObject({ overflows: false, start: false, end: false, mask: 'none' });
      });

      test(`the chosen and focused options stay clear of the fade, ${name}`, async ({ page }) => {
        await page.emulateMedia({ forcedColors });
        await openOverflow(page, width, direction);
        // On first render, with the page where it was.
        for (const id of OVERFLOWING) {
          const control = page.locator(`#${id}`);
          await expect.poll(() => stateOf(control, 'chosenUnder'), { message: id }).toBe(false);
          expect(await stateOf(control, 'pageScroll')).toBe(0);
        }
        // After the choice changes from outside the control, to the other end.
        await page
          .getByRole('button', { name: 'First night' })
          .evaluate((button) => (button as HTMLButtonElement).click());
        const nights = page.locator('#overflow-nights');
        await expect(nights.locator('[data-cinder-selected]')).toHaveText('Monday');
        await expect.poll(() => stateOf(nights, 'chosenUnder')).toBe(false);
        expect(await stateOf(nights, 'pageScroll')).toBe(0);
        // Every option reached from the keyboard, forwards and back.
        const days = page.locator('#overflow-days');
        const links = days.getByRole('link');
        const count = await links.count();
        await links.first().focus();
        await page.keyboard.press('Shift+Tab');
        for (let index = 0; index < count; index += 1) {
          await page.keyboard.press('Tab');
          await expect(links.nth(index)).toBeFocused();
          await expect.poll(() => stateOf(days, 'focusedUnder')).toBe(false);
        }
        for (let index = count - 2; index >= 0; index -= 1) {
          await page.keyboard.press('Shift+Tab');
          await expect.poll(() => stateOf(days, 'focusedUnder')).toBe(false);
        }
        await nights.locator('[data-cinder-selected]').focus();
        for (let index = 0; index < 7; index += 1) {
          await page.keyboard.press(direction === 'ltr' ? 'ArrowRight' : 'ArrowLeft');
          await expect.poll(() => stateOf(nights, 'focusedUnder')).toBe(false);
          await expect.poll(() => stateOf(nights, 'chosenUnder')).toBe(false);
        }
      });
    }
  }
}

// ── COR-3605: the bands' text, dots, pills and radios ───────────────────────

/** A computed colour as sRGB channels and alpha, so two colour spaces compare equal. */
function channels(locator: Locator, property: 'color' | 'backgroundColor' | 'borderTopColor') {
  return locator.evaluate((element, name) => {
    const context = document
      .createElement('canvas')
      .getContext('2d', { willReadFrequently: true })!;
    context.fillStyle = getComputedStyle(element)[name];
    context.fillRect(0, 0, 1, 1);
    return Array.from(context.getImageData(0, 0, 1, 1).data);
  }, property);
}

/** The WCAG contrast of two CSS colours, the first painted over the second. */
function contrastOver(page: Page, foreground: string, backdrop: string): Promise<number> {
  return page.evaluate(
    ([over, under]) => {
      const context = document.createElement('canvas').getContext('2d', {
        willReadFrequently: true,
      })!;
      const luminance = () => {
        const [red = 0, green = 0, blue = 0] = context.getImageData(0, 0, 1, 1).data;
        const linear = (channel: number) => {
          const value = channel / 255;
          return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
        };
        return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);
      };
      context.fillStyle = under!;
      context.fillRect(0, 0, 1, 1);
      const behind = luminance();
      context.fillStyle = over!;
      context.fillRect(0, 0, 1, 1);
      const front = luminance();
      return (Math.max(front, behind) + 0.05) / (Math.min(front, behind) + 0.05);
    },
    [foreground, backdrop],
  );
}

/** The two ends of the accent band's gradient. */
function bandStops(header: Locator) {
  return header.evaluate((element) => {
    const style = getComputedStyle(element);
    return ['--_cinder-hero-from', '--_cinder-hero-to'].map((name) => style.getPropertyValue(name));
  });
}

for (const width of WIDTHS) {
  test(`the accent band's eyebrow and description are a translucent white at ${width}px`, async ({
    page,
  }) => {
    await open(page, width);
    const header = page.getByTestId('segmented-accent').locator('.cinder-page-header');
    const stops = await bandStops(header);
    for (const part of ['eyebrow', 'description']) {
      const text = header.locator(`.cinder-page-header__${part}`);
      const [red, green, blue, alpha] = await channels(text, 'color');
      expect({ part, white: Math.min(red!, green!, blue!) }).toStrictEqual({ part, white: 255 });
      expect(alpha).toBeLessThan(255);
      expect(alpha).toBeGreaterThan(0.77 * 255);
      const color = await text.evaluate((element) => getComputedStyle(element).color);
      for (const stop of stops) {
        expect(await contrastOver(page, color, stop)).toBeGreaterThanOrEqual(TEXT_CONTRAST);
      }
    }
  });

  for (const direction of ['ltr', 'rtl'] as const) {
    test(`no dot is drawn in a control of the actions row, ${width}px ${direction}`, async ({
      page,
    }) => {
      await open(page, width);
      await page.evaluate((value) => {
        document.documentElement.dir = value;
      }, direction);
      for (const tone of TONES) {
        const header = page.getByTestId(`segmented-${tone}`).locator('.cinder-page-header');
        await header.scrollIntoViewIfNeeded();
        const controls = header.locator('.cinder-page-header__hero-actions > *');
        const shoot = async (target: Locator) => {
          await target.scrollIntoViewIfNeeded();
          const png = await target.screenshot();
          return png.toString('base64');
        };
        const withDots: string[] = [];
        for (const control of await controls.all()) withDots.push(await shoot(control));
        const band = header.locator('.cinder-page-header__hero');
        const whole = await shoot(band);
        const hidden = await page.addStyleTag({
          content: '.cinder-page-header__pattern { visibility: hidden !important; }',
        });
        const found = await controls.all();
        for (const [index, control] of found.entries()) {
          expect(await shoot(control), `${tone} control ${index}`).toBe(withDots[index]!);
        }
        // Dots elsewhere on the band stay: with the pattern hidden, the band as a whole changes.
        expect(await shoot(band)).not.toBe(whole);
        await hidden.evaluate((node) => (node as Element).remove());
      }
    });
  }
}

for (const tone of TONES) {
  test(`no pill on the ${tone} hero has a drop shadow`, async ({ page }) => {
    await open(page, 1280);
    const hero = page.getByTestId(`segmented-${tone}`);
    // Read inside each band, because a dark band is a theme of its own with its own shadow.
    const smallShadow = (within: Locator) =>
      within.locator('.cinder-page-header__hero').evaluate((element) => {
        const probe = element.appendChild(document.createElement('span'));
        probe.style.boxShadow = 'var(--cinder-shadow-sm)';
        const value = getComputedStyle(probe).boxShadow;
        probe.remove();
        return value;
      });
    const small = await smallShadow(hero);
    expect(small).not.toBe('none');
    for (const control of ['days', 'radio', 'pressed', 'detached']) {
      const pill = hero.locator(`#segmented-${tone}-${control}`).locator(CHOSEN);
      const { shadow } = await paint(pill);
      expect(shadow, control).not.toContain(small);
    }
    // The tint band keeps the control it had.
    const tint = await paint(page.locator('#segmented-tint-detached').locator(CHOSEN));
    expect(tint.shadow).toContain(await smallShadow(page.getByTestId('segmented-tint')));
    // Asked for more contrast, the pill still has its 1px inset edge.
    await page.emulateMedia({ contrast: 'more' });
    const detached = hero.locator(`#segmented-${tone}-detached`).locator(CHOSEN);
    await expect(detached).toHaveCSS('box-shadow', /0px 0px 0px 1px inset/u);
  });

  test(`a radio on the ${tone} hero is translucent when empty and reads at 3:1`, async ({
    page,
  }) => {
    await open(page, 320);
    const hero = page.getByTestId(`segmented-${tone}`).locator('.cinder-page-header');
    const stacked = page.locator(`#segmented-${tone}-radio`);
    await stack(stacked);
    const backdrops =
      tone === 'accent'
        ? await bandStops(hero)
        : [
            await hero.evaluate((element) =>
              getComputedStyle(element).getPropertyValue('--_cinder-hero-night'),
            ),
          ];
    for (const radios of [stacked, page.getByTestId(`segmented-${tone}`)]) {
      const empty = radios.locator('.cinder-radio:not(:checked, [data-cinder-checked])').last();
      const chosen = radios.locator('.cinder-radio:is(:checked, [data-cinder-checked])').last();
      const [, , , alpha] = await channels(empty, 'backgroundColor');
      expect(alpha).toBeLessThan(255);
      const read = (locator: Locator, property: 'backgroundColor' | 'borderTopColor') =>
        locator.evaluate((element, name) => getComputedStyle(element)[name], property);
      const dot = await chosen.evaluate(
        (element) => getComputedStyle(element.nextElementSibling!).backgroundColor,
      );
      const edge = await read(empty, 'borderTopColor');
      const fill = await read(chosen, 'backgroundColor');
      for (const backdrop of backdrops) {
        expect(await contrastOver(page, edge, backdrop)).toBeGreaterThanOrEqual(3);
        expect(await contrastOver(page, fill, backdrop)).toBeGreaterThanOrEqual(3);
      }
      expect(await contrastOver(page, dot, fill)).toBeGreaterThanOrEqual(3);
    }
  });
}

test('a radio off the dark bands and in forced colors is drawn as before', async ({ page }) => {
  await open(page, 1280);
  const radio = page.locator('#segmented-tint-kind-wine');
  const [, , , alpha] = await channels(radio, 'backgroundColor');
  expect(alpha).toBe(255);
  await page.emulateMedia({ forcedColors: 'active' });
  const band = page.locator('#segmented-accent-kind-wine');
  expect(await channels(band, 'backgroundColor')).toStrictEqual(
    await channels(radio, 'backgroundColor'),
  );
  expect(await channels(band, 'borderTopColor')).toStrictEqual(
    await channels(radio, 'borderTopColor'),
  );
});

// ── COR-3624: a disabled option in forced colors ────────────────────────────

test('every disabled label on a hero is GrayText in forced colors', async ({ page }) => {
  await open(page, 1280);
  await page.emulateMedia({ forcedColors: 'active' });
  const gray = await page.evaluate(() => {
    const probe = document.body.appendChild(document.createElement('span'));
    probe.style.color = 'GrayText';
    const value = getComputedStyle(probe).color;
    probe.remove();
    return value;
  });
  const disabled = page.locator(`${OPTION}:is(:disabled, [aria-disabled='true'])`);
  expect(await disabled.count()).toBeGreaterThan(8);
  for (const option of await disabled.all()) await expect(option).toHaveCSS('color', gray);
});

test('narrowing a wide control brings the chosen option into view', async ({ page }) => {
  await openOverflow(page, 1280, 'ltr');
  await resizeAndSettle(page, { width: 390, height: 700 });
  const nights = page.locator('#overflow-nights');
  await expect.poll(() => stateOf(nights, 'overflows')).toBe(true);
  await expect.poll(() => stateOf(nights, 'chosenUnder')).toBe(false);
});
