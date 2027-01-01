/// <reference lib="dom" />
/**
 * COR-3744: a page asks `MarkdownField` and `MarkdownEditor` for the caret, also before the editor
 * has loaded, and a caret the person places stays where they put it.
 */
import { fixtureEntry } from '@lostgradient/testing/playwright/editor-fixture';
import { expect, test, type Page } from '@playwright/test';

const entry = fixtureEntry('markdown-field-caret');
/** Past the 20 ms after which ProseMirror compares the caret, and the 200 ms it watches a focus. */
const WATCHED_MILLISECONDS = 300;

async function openPage(page: Page): Promise<void> {
  await page.goto(entry.route, { waitUntil: 'load' });
  await expect(page.getByRole('button', { name: 'Open paragraph' })).toBeVisible();
}

const surface = (page: Page) => page.locator('.ProseMirror');
const open = (page: Page, name: string) =>
  page.getByRole('button', { name: `Open ${name}`, exact: true }).click();

/** The editor holds its document and the page has drawn it. */
async function settled(page: Page): Promise<void> {
  await expect(page.locator('.markdown-editor-wrapper[data-ready="true"]')).toHaveCount(1);
}

for (const [name, typed] of [
  ['paragraph', 'Ring the plumber XX'],
  ['empty', ' XX'],
  ['list', 'Buymilkbread XX'],
  ['code', 'Runbun test XX'],
  ['wrapped', 'Ring the plumber XX'],
  ['editor', 'Ring the plumber XX'],
  ['late', 'Ring the plumber XX'],
  ['start', ' XXRing the plumber'],
] as const) {
  test(`the caret asked for while the editor loads is where typing goes: ${name}`, async ({
    page,
  }) => {
    await openPage(page);
    await open(page, name);
    await expect(surface(page)).toBeFocused();
    if (name === 'late') await expect(surface(page)).toHaveText('Ring the plumber');
    await page.keyboard.type(' XX');
    await expect(surface(page)).toHaveText(typed, { useInnerText: false });
  });
}

test.describe('in a field taller than the window', () => {
  test.use({ viewport: { width: 1280, height: 700 } });

  test('the caret asked for is on the screen before a key is pressed', async ({ page }) => {
    await openPage(page);
    await open(page, 'long');
    await expect(surface(page)).toBeFocused();
    const first = surface(page).locator('p').first();
    const last = surface(page).locator('p').last();
    await expect(last, 'asked for while the editor loads').toBeInViewport({ ratio: 1 });
    await expect(first).not.toBeInViewport();

    // Clicked by the page, so that no pointer scrolls it.
    const ask = (name: string) =>
      page
        .getByRole('button', { name: `Caret to the ${name}` })
        .evaluate((button: HTMLElement) => button.click());
    await ask('start');
    await expect(first).toBeInViewport({ ratio: 1 });
    await expect(last).not.toBeInViewport();
    await page.waitForTimeout(WATCHED_MILLISECONDS);
    await page.keyboard.type('XX ');
    await expect(first).toHaveText('XX Paragraph 1');
    await ask('end');
    await expect(last).toBeInViewport({ ratio: 1 });
    await page.waitForTimeout(WATCHED_MILLISECONDS);
    await page.keyboard.type(' XX');
    await expect(last).toHaveText('Paragraph 24 XX');
  });
});

test('in a Modal that opens with it, the field gets the focus, not the dialog', async ({
  page,
}) => {
  await openPage(page);
  await open(page, 'sheet');
  await expect(surface(page)).toBeFocused();
  await page.keyboard.type(' XX');
  await expect(surface(page)).toHaveText('Ring the plumber XX');
});

test('focus that moves elsewhere while the editor loads stays there', async ({ page }) => {
  await openPage(page);
  // Two tasks apart in the page: past the turn that asked, and before the editor can have loaded.
  const loading = await page.getByRole('button', { name: 'Open paragraph' }).evaluate((button) => {
    (button as HTMLElement).click();
    return new Promise<boolean>((resolve) => {
      setTimeout(() =>
        setTimeout(() => {
          document.querySelector<HTMLElement>('#elsewhere')!.focus();
          resolve(document.querySelector('.ProseMirror') === null);
        }),
      );
    });
  });
  expect(loading).toBe(true);
  await settled(page);
  await page.waitForTimeout(WATCHED_MILLISECONDS);
  await expect(page.locator('#elsewhere')).toBeFocused();
});

/** Keeps the page busy while the surface hears an event, so the browser reports the caret late. */
async function busyOn(page: Page, type: 'focusin' | 'keydown', key?: string): Promise<void> {
  await page.evaluate(
    ([type, key]) => {
      document.addEventListener(
        type,
        (event) => {
          if (key !== undefined && (event as KeyboardEvent).key !== key) return;
          if (!(event.target as Element).closest('.ProseMirror')) return;
          const end = performance.now() + 80;
          while (performance.now() < end);
        },
        { capture: true },
      );
    },
    [type, key] as const,
  );
}

async function typeAfterwards(page: Page): Promise<void> {
  await page.waitForTimeout(WATCHED_MILLISECONDS);
  await page.keyboard.type('XX');
}

test.describe('a caret the person places stays', () => {
  test('End, pressed on a busy page as the focus arrives', async ({ page }) => {
    await openPage(page);
    await open(page, 'stored');
    await settled(page);
    await busyOn(page, 'keydown', 'End');
    await page.getByRole('button', { name: 'After' }).focus();
    // One after the other: pressed together, End can reach the button before the focus moves.
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('End');
    await typeAfterwards(page);
    await expect(surface(page)).toHaveText('Ring the plumberXX');
  });

  test('Home, pressed right after the page put the caret at the end', async ({ page }) => {
    await openPage(page);
    await open(page, 'paragraph');
    await expect(surface(page)).toBeFocused();
    await page.keyboard.press('Home');
    await typeAfterwards(page);
    await expect(surface(page)).toHaveText('XXRing the plumber');
  });

  // A key that takes the caret to the start of the document is the one ProseMirror would undo.
  for (const [key, name, typed] of [
    ['Home', 'editor', 'XXRing the plumber'],
    ['ArrowLeft', 'letter', 'XXR'],
    ['ArrowRight', 'start', 'RXXing the plumber'],
    ['End', 'start', 'Ring the plumberXX'],
  ] as const) {
    test(`${key}, pressed right after the page put the caret: ${name}`, async ({ page }) => {
      await openPage(page);
      await open(page, name);
      await expect(surface(page)).toBeFocused();
      await page.keyboard.press(key);
      await typeAfterwards(page);
      await expect(surface(page)).toHaveText(typed);
    });
  }

  for (const pointer of ['a click', 'a tap'] as const) {
    test.describe(() => {
      test.use({ hasTouch: pointer === 'a tap' });
      test(`${pointer} at the end of the text on a busy page`, async ({ page }) => {
        await openPage(page);
        await open(page, 'stored');
        await settled(page);
        await busyOn(page, 'focusin');
        const line = (await surface(page).locator('p').boundingBox())!;
        const x = line.x + Math.min(line.width - 4, 300);
        const y = line.y + line.height / 2;
        if (pointer === 'a tap') await page.touchscreen.tap(x, y);
        else await page.mouse.click(x, y);
        await typeAfterwards(page);
        await expect(surface(page)).toHaveText('Ring the plumberXX');
      });
    });
  }
});
