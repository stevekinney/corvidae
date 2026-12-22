import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Locator, type Page, type Route } from '@playwright/test';

import {
  openBuilder,
  previewFrame,
  showInPreview,
  waitForPreviewApplied,
} from './support/theme-builder.ts';

/**
 * Loading the theme builder: the page has its final shape from the first paint, and the preview
 * appears once, whole and in the theme's colors. Before, the app bar grew its controls when the
 * page started, the token list jumped to the brand color a frame later, the preview showed
 * Cinder's own colors before the theme's, and its examples arrived one at a time. And no box in
 * the preview scrolls on an axis it has nothing to show, which drew stray scrollbars.
 */

const DESKTOP = { width: 1280, height: 900 };
const PREVIEW_PATH = '/theme-builder/preview';

/** Hold the theme evaluation worker's script until `release` is called. */
async function holdThemeWorker(page: Page): Promise<() => void> {
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.context().route('**/theme-runtime-worker.js', async (route: Route) => {
    await released;
    await route.continue();
  });
  return release;
}

async function boxOf(locator: Locator): Promise<{ x: number; y: number; width: number }> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error(`${String(locator)} has no box`);
  return { x: box.x, y: box.y, width: box.width };
}

test.describe('loading the theme builder', () => {
  /** The places a reader looks first: the app bar's controls, the brand color, the preview. */
  const landmarksOf = (page: Page) => ({
    theme: page.getByRole('button', { name: /^Theme: / }),
    undo: page.getByRole('button', { name: 'Undo', exact: true }),
    import: page.getByTestId('open-import'),
    export: page.getByTestId('open-export'),
    // The brand color the builder opens on, in the token list.
    start: page.locator('[data-token-path="accent.solid"]'),
    preview: page.locator('iframe[title="Theme preview"]'),
  });

  test('the server draws the page in its final shape, so nothing moves when it starts', async ({
    browser,
    page,
  }) => {
    // What the first paint shows: the server's page, before any script runs.
    const served = await browser.newContext({ javaScriptEnabled: false, viewport: DESKTOP });
    const first = await served.newPage();
    const previewRequests: string[] = [];
    first.on('request', (request) => {
      if (new URL(request.url()).pathname === PREVIEW_PATH) previewRequests.push(request.url());
    });
    await first.goto('/theme-builder');
    expect(previewRequests).toEqual([]);
    await expect(first.getByText('Loading the preview', { exact: true })).toBeVisible();
    const before: Record<string, { x: number; y: number; width: number }> = {};
    for (const [name, locator] of Object.entries(landmarksOf(first))) {
      await expect(locator, `${name} is in the server's page`).toBeVisible();
      before[name] = await boxOf(locator);
    }
    // The static controls cannot accept edits yet. Keep native navigation available.
    await expect(landmarksOf(first).start).toBeDisabled();
    await expect(first.getByLabel('Search tokens')).toBeDisabled();
    await expect(first.getByTestId('back-to-components')).toHaveAttribute('href', '/');
    await served.close();

    await resizeAndSettle(page, DESKTOP);
    await page.goto('/theme-builder');
    await expect(page.getByTestId('draft-ready')).toBeAttached({ timeout: 30_000 });
    await waitForPreviewApplied(page);
    for (const [name, locator] of Object.entries(landmarksOf(page))) {
      const after = await boxOf(locator);
      expect(after.x, `${name} moved sideways`).toBeCloseTo(before[name]!.x, 0);
      expect(after.y, `${name} moved down`).toBeCloseTo(before[name]!.y, 0);
      expect(after.width, `${name} changed width`).toBeCloseTo(before[name]!.width, 0);
    }
    // The list opens on the brand color's own section at the top: it has nothing to scroll to.
    await expect(page.locator('.tokens__list')).toHaveJSProperty('scrollTop', 0);
    await expect(page.getByLabel('Search tokens')).toBeEnabled();
    const other = page.locator('[data-token-path="accent.text"]');
    await other.click();
    await expect(other).toHaveAttribute('aria-current', 'true');
  });

  test('a new scene is only applied once its examples are usable', async ({ page }) => {
    await openBuilder(page, DESKTOP);
    const frame = await previewFrame(page);
    const release = Promise.withResolvers<void>();
    await page.route('**/*.js', async (route) => {
      if (route.request().frame() === frame) await release.promise;
      await route.continue();
    });
    const changing = showInPreview(page, 'Button variants');
    try {
      await expect(frame.getByText('Loading the examples', { exact: true })).toBeAttached();
      await expect(frame.getByTestId('preview-cover')).toBeVisible();
      await expect(page.getByTestId('preview-pane')).toHaveAttribute(
        'data-preview-applied',
        'false',
      );
    } finally {
      release.resolve();
      await changing;
    }
    await expect(frame.getByTestId('preview-cover')).toBeHidden();
    await expect(frame.locator('[data-example="button/sizes"] button').first()).toBeEnabled();
  });

  test('the preview waits for the theme instead of showing Cinder’s colors first', async ({
    page,
  }) => {
    await resizeAndSettle(page, DESKTOP);
    const release = await holdThemeWorker(page);
    await page.goto('/theme-builder');
    await expect(page.getByTestId('theme-workbench')).toBeVisible();
    const frame = await previewFrame(page);
    // The frame has started and its examples have had time to load: only the theme is missing.
    await expect(frame.locator('main.stage')).toBeAttached();
    await expect(page.getByTestId('draft-ready')).not.toBeAttached();
    await expect(frame.getByTestId('preview-cover')).toBeVisible();

    release();
    await expect(page.getByTestId('draft-ready')).toBeAttached({ timeout: 30_000 });
    await waitForPreviewApplied(page);
    await expect(frame.getByTestId('preview-cover')).toBeHidden();
    await expect(frame.getByTestId('everything')).toBeVisible();
  });

  test('shows every example at once when the preview appears', async ({ page }) => {
    // Record the page at the moment the cover goes, before any later frame could fill it in.
    await page.addInitScript(() => {
      if (!location.pathname.endsWith('/theme-builder/preview')) return;
      const record = window as unknown as { __atReveal?: unknown[]; chatRolesAtReveal?: string[] };
      const observer = new MutationObserver(() => {
        if (document.querySelector('[data-testid="preview-cover"]') !== null) return;
        if (document.querySelector('main.stage') === null) return;
        observer.disconnect();
        const examples = [...document.querySelectorAll<HTMLElement>('.example')];
        record.chatRolesAtReveal = [
          ...document.querySelectorAll<HTMLElement>(
            '.cinder-chat .chat-message-wrapper[data-role]',
          ),
        ].map((message) => message.dataset['role']!);
        record.__atReveal = examples.map((example) => ({
          id: example.dataset['example'],
          drawn: example.childElementCount > 0,
        }));
      });
      document.addEventListener('DOMContentLoaded', () =>
        observer.observe(document.body, { childList: true, subtree: true }),
      );
    });
    await resizeAndSettle(page, DESKTOP);
    await page.goto(PREVIEW_PATH);
    await expect(page.getByTestId('everything')).toBeVisible();
    await expect(page.getByTestId('preview-cover')).toBeHidden();

    const atReveal = await page.evaluate(
      () => (window as unknown as { __atReveal?: { id: string; drawn: boolean }[] }).__atReveal,
    );
    expect(atReveal, 'the page was recorded when its cover went').toBeDefined();
    const shown = await page.locator('.example').count();
    expect(atReveal!.length).toBe(shown);
    expect(atReveal!.filter((example) => !example.drawn).map((example) => example.id)).toEqual([]);
    expect(
      await page.evaluate(
        () => (window as unknown as { chatRolesAtReveal: string[] }).chatRolesAtReveal,
      ),
    ).toEqual(['user', 'assistant']);
  });

  for (const width of [1280, 375, 320]) {
    test(`no box in the preview scrolls on an axis it has nothing to show at ${width}px`, async ({
      page,
    }) => {
      await resizeAndSettle(page, { width, height: 900 });
      await page.goto(PREVIEW_PATH);
      await expect(page.getByTestId('everything')).toBeVisible();
      await expect(page.getByTestId('preview-cover')).toBeHidden();
      // A scroll box with a little to scroll draws a scrollbar on a mouse, and nudges under a
      // wheel; one only a few pixels tall draws nothing else. Neither is ever wanted here: the
      // only boxes that scroll are wide tables, sideways.
      const strays = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('body *')].flatMap((element) => {
          const style = getComputedStyle(element);
          const scrolls = (value: string) => value === 'auto' || value === 'scroll';
          const box = element.getBoundingClientRect();
          if (box.width === 0 && box.height === 0) return [];
          const name = `${element.tagName.toLowerCase()}.${[...element.classList]
            .filter((token) => !token.startsWith('svelte-'))
            .join('.')}`;
          const found: string[] = [];
          if (scrolls(style.overflowY) && element.scrollHeight > element.clientHeight) {
            found.push(`${name} scrolls ${element.scrollHeight - element.clientHeight}px down`);
          }
          if (
            scrolls(style.overflowX) &&
            element.scrollWidth > element.clientWidth &&
            box.height < 8
          ) {
            found.push(`${name} is a ${Math.round(box.height)}px tall scroll box`);
          }
          return found;
        }),
      );
      expect(strays).toEqual([]);
    });
  }
});
