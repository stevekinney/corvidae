/**
 * The chat composer as a rich text Markdown editor in a real browser (COR-3205): typing Markdown
 * formats it, a shortcut formats the words typed next, Enter sends the Markdown, and a draft the
 * host kept comes back formatted after a reload.
 */
import { fixtureRoute } from '@lostgradient/testing/playwright/editor-fixture';
import { expect, test, type Page } from '@playwright/test';

/** The fixture as a host that stores each edit and puts the stored draft back on load. */
const DRAFT_HOST = `${fixtureRoute('chat-composer')}&drafts=1`;

function composerOf(page: Page) {
  return page.locator('.chat-input-editor[data-ready] .ProseMirror');
}

test.describe('the rich text composer', () => {
  test('types and formats Markdown, sends it, and restores a kept draft', async ({ page }) => {
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text());
    });

    await page.goto(DRAFT_HOST, { waitUntil: 'load' });
    const composer = composerOf(page);
    await expect(composer).toBeVisible();
    await expect(composer).toHaveRole('textbox');
    await expect(composer).toHaveAttribute('aria-multiline', 'true');

    // Typed Markdown is drawn formatted, and a shortcut formats what is typed after it.
    await composer.click();
    await page.keyboard.type('Refund *order* ');
    await expect(composer.locator('em')).toHaveText('order');
    await page.keyboard.press('ControlOrMeta+b');
    await page.keyboard.type('today');
    await page.keyboard.press('ControlOrMeta+b');
    await page.keyboard.type(' at snake_case_name');
    await expect(composer.locator('strong')).toHaveText('today');

    // Enter sends the Markdown exactly, with no stray escape, and clears the box.
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('chat-composer-submitted')).toHaveText(
      'Refund *order* **today** at snake_case_name',
    );
    await expect(composer).toHaveText('');

    // A draft the host kept comes back, formatted, after a reload.
    await composer.click();
    await page.keyboard.type('Keep **this** for later');
    await expect(composer.locator('strong')).toHaveText('this');
    await page.reload({ waitUntil: 'load' });
    const restored = composerOf(page);
    await expect(restored).toHaveText('Keep this for later');
    await expect(restored.locator('strong')).toHaveText('this');
    await restored.click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('chat-composer-submitted')).toHaveText('Keep **this** for later');

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  // The editor hears of a caret the browser moved only from `selectionchange`, and for 200 ms after
  // a focus takes a caret at the start for the browser's own reset (COR-3751).
  for (const [key, typed] of [
    ['Home', 'XXRing the plumber'],
    ['End', 'Ring the plumberXX'],
    ['ArrowLeft', 'Ring the plumbeXXr'],
  ] as const) {
    test(`${key}, pressed right after the page focused it, keeps the caret`, async ({ page }) => {
      await page.goto(DRAFT_HOST, { waitUntil: 'load' });
      await composerOf(page).click();
      await page.keyboard.type('Ring the plumber');
      await expect(composerOf(page)).toHaveText('Ring the plumber');
      await page.goto(`${DRAFT_HOST}&focus=1`, { waitUntil: 'load' });
      await expect(composerOf(page)).toBeFocused();
      await page.keyboard.press(key);
      await page.waitForTimeout(300);
      await page.keyboard.type('XX');
      await expect(composerOf(page)).toHaveText(typed);
    });
  }

  for (const pointer of ['a click', 'a tap'] as const) {
    test.describe(() => {
      test.use({ hasTouch: pointer === 'a tap' });
      test(`${pointer} on a busy page keeps the caret where it lands`, async ({ page }) => {
        await page.goto(DRAFT_HOST, { waitUntil: 'load' });
        await composerOf(page).click();
        await page.keyboard.type('Ring the plumber');
        await expect(composerOf(page)).toHaveText('Ring the plumber');
        await page.reload({ waitUntil: 'load' });
        await expect(composerOf(page)).toHaveText('Ring the plumber');
        await expect(composerOf(page)).not.toBeFocused();
        await page.evaluate(() =>
          document.addEventListener(
            'focusin',
            () => {
              const end = performance.now() + 80;
              while (performance.now() < end);
            },
            { capture: true },
          ),
        );
        const line = (await composerOf(page).locator('p').boundingBox())!;
        // At the start, because a composer opens with its caret at the end.
        const at = [line.x + 1, line.y + line.height / 2] as const;
        if (pointer === 'a tap') await page.touchscreen.tap(...at);
        else await page.mouse.click(...at);
        await page.waitForTimeout(300);
        await page.keyboard.type('XX');
        await expect(composerOf(page)).toHaveText('XXRing the plumber');
      });
    });
  }

  test('Enter right after Arrow Up into a list adds an item on a busy page, and sends nothing', async ({
    page,
  }) => {
    await page.goto(fixtureRoute('chat-composer'), { waitUntil: 'load' });
    const composer = composerOf(page);
    await composer.click();
    await page.keyboard.type('- milk');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Thanks');
    await expect(composer.locator('li')).toHaveText(['milk']);
    await expect(composer.locator(':scope > p')).toHaveText('Thanks');
    // Busy every time: the browser's report never comes before the next key.
    await page.evaluate(() =>
      window.addEventListener('selectionchange', (event) => event.stopImmediatePropagation(), true),
    );
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Enter');
    await expect(composer.locator('li')).toHaveCount(2);
    await expect(page.getByTestId('chat-composer-submitted')).toHaveCount(0);
  });

  // A fill arrives in one piece, as Interborough's new-chat spec enters it: its Markdown is read
  // whole, so the bold it holds is drawn bold, heavier than the words around it, and sent as filled.
  test('draws the bold in a filled message and sends it as filled', async ({ page }) => {
    const filled =
      'Please refund order 4471, it arrived damaged. The carrier flagged it. **Check the photo** first.';
    await page.goto(fixtureRoute('chat-composer'), { waitUntil: 'load' });
    const composer = composerOf(page);
    await composer.fill(filled);

    const strong = composer.locator('strong');
    await expect(strong).toHaveText('Check the photo');
    const weights = await strong.evaluate((element) => ({
      bold: Number(getComputedStyle(element).fontWeight),
      line: Number(getComputedStyle(element.parentElement!).fontWeight),
    }));
    expect(weights.bold).toBeGreaterThan(weights.line);

    await page.keyboard.press('Enter');
    await expect(page.getByTestId('chat-composer-submitted')).toHaveText(filled);
  });

  // A host that fills the composer and asks for its focus does so before the editor has loaded. The
  // formatting row opens with that focus, so it opens when focus is asked for and not when the
  // editor lands: a composer centered in its surface moves by half the row's height when the row
  // opens, which put the "Starting from Workflows" chip under the composer's top edge for a moment
  // (COR-3205).
  test('is one box from the focus request to the editor mounting', async ({ page }) => {
    await page.addInitScript(() => {
      const samples: Array<{ ready: boolean; asked: boolean; height: number }> = [];
      Object.assign(window, { composerSamples: samples });
      const sample = (): void => {
        const form = document.querySelector('form.chat-input');
        if (form !== null) {
          samples.push({
            ready: document.querySelector('.chat-input-editor[data-ready]') !== null,
            asked: document.querySelector('[data-focus-asked]') !== null,
            height: form.getBoundingClientRect().height,
          });
        }
        requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    });
    const url = new URL(fixtureRoute('chat-composer'), 'http://fixture.invalid');
    url.searchParams.set('focus', '1');
    await page.goto(`${url.pathname}${url.search}`, { waitUntil: 'load' });
    await expect(composerOf(page)).toBeFocused();
    await expect(page.locator('form.chat-input')).toHaveAttribute('data-formatting-open');
    // Let the last frame after the editor mounted be drawn.
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));

    const heights = await page.evaluate(() =>
      (
        window as unknown as { composerSamples: Array<{ asked: boolean; height: number }> }
      ).composerSamples
        .filter((entry) => entry.asked)
        .map((entry) => entry.height),
    );
    expect(heights.length).toBeGreaterThan(0);
    expect(new Set(heights.map((height) => Math.round(height * 10))).size).toBe(1);
  });

  // The attachment chips stand as far under the composer's top edge as they stand in from its side
  // when nothing is above them (the formatting row is in the page but hidden while closed), and
  // add no inset of their own under a row the host put above them.
  test('insets the attachment chips evenly, and adds no inset under a header row', async ({
    page,
  }) => {
    function attachmentRoute(header: boolean): string {
      const url = new URL(fixtureRoute('chat-composer'), 'http://fixture.invalid');
      url.searchParams.set('fixture', 'attachment');
      if (header) url.searchParams.set('header', '1');
      return `${url.pathname}${url.search}`;
    }
    const chip = page.locator('.chat-input-attachment-wrapper').first();
    const strip = page.locator('.chat-input-attachment-strip');

    await page.goto(attachmentRoute(false), { waitUntil: 'load' });
    await expect(chip).toBeVisible();
    const box = await page.locator('form.chat-input').boundingBox();
    const chipBox = await chip.boundingBox();
    expect(box).not.toBeNull();
    expect(chipBox).not.toBeNull();
    const topInset = chipBox!.y - box!.y;
    const sideInset = chipBox!.x - box!.x;
    expect(Math.abs(topInset - sideInset)).toBeLessThanOrEqual(1);

    await page.goto(attachmentRoute(true), { waitUntil: 'load' });
    await expect(chip).toBeVisible();
    await expect(page.getByTestId('chat-composer-header')).toBeVisible();
    expect(await strip.evaluate((element) => getComputedStyle(element).paddingBlockStart)).toBe(
      '0px',
    );
  });

  test('keeps a long disabled draft in a keyboard-scrollable bounded region', async ({ page }) => {
    const url = new URL(fixtureRoute('chat-composer'), 'http://fixture.invalid');
    url.searchParams.set('fixture', 'disabled');
    url.searchParams.set('long', '1');
    await page.goto(`${url.pathname}${url.search}`, { waitUntil: 'load' });
    const editor = page.locator('#composer-fixture-editor');
    const region = page.getByRole('region', { name: 'Message' });
    await expect(editor).toHaveAttribute('aria-disabled', 'true');
    await expect(editor).not.toHaveAttribute('tabindex');
    await expect(region).toHaveAttribute('tabindex', '0');
    const dimensions = await region.evaluate((element) => ({
      clientHeight: element.clientHeight,
      scrollHeight: element.scrollHeight,
    }));
    expect(dimensions.scrollHeight).toBeGreaterThan(dimensions.clientHeight);
    await region.focus();
    await page.keyboard.press('End');
    await expect.poll(() => region.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  });
});

for (const motion of ['no-preference', 'reduce'] as const) {
  const behaviour = motion === 'reduce' ? 'stays still under reduced motion' : 'turns';
  test(`the sending spinner ${behaviour}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: motion });
    // Outside snapshot mode, which stills animations by itself.
    const route = fixtureRoute('chat-composer').replace('snapshot=1&', '');
    await page.goto(`${route}&sending=1`, { waitUntil: 'load' });
    const spinner = page.locator('.chat-input-send .chat-input-spinner');
    await expect(spinner).toBeVisible();
    const running = await spinner.evaluate(
      (element) =>
        element
          .getAnimations({ subtree: true })
          .filter((animation) => animation.playState === 'running').length,
    );

    expect(running).toBe(motion === 'reduce' ? 0 : 1);
  });
}
