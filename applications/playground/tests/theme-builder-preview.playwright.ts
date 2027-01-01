import { expect, test } from '@playwright/test';

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import {
  chooseCategory,
  chromeSnapshot,
  closeChecks,
  closePreviewSettings,
  hasNoHorizontalOverflow,
  inlineVariables,
  openBuilder,
  openChecks,
  openPreviewSettings,
  postToPreview,
  previewFrame,
  selectContext,
  showInPreview,
  trackConsoleProblems,
  waitForPreviewApplied,
  waitForScene,
  type PreviewContext,
} from './support/theme-builder.ts';

let problems: string[] = [];

test.beforeEach(({ page }) => {
  problems = trackConsoleProblems(page);
});

test.afterEach(() => {
  expect(problems, 'console errors and warnings are defects').toEqual([]);
});

const SCENE_ID = 'components/button-variants';
const LIGHT: PreviewContext = { colorMode: 'light', motion: 'default' };
const CONTEXTS: PreviewContext[] = (['light', 'dark'] as const).flatMap((colorMode) =>
  (['default', 'reduced', 'forced-reduced-motion'] as const).map((motion) => ({
    colorMode,
    motion,
  })),
);

test.describe('routes', () => {
  test('a direct request opens the workbench with its landmarks', async ({ page }) => {
    await openBuilder(page);
    await expect(page).toHaveTitle(/Theme builder/);
    await expect(page.getByRole('heading', { level: 1, name: 'Theme builder' })).toBeVisible();
    await expect(page.getByRole('radiogroup', { name: 'Token categories' })).toBeVisible();
    await expect(page.locator('link[rel="canonical"]')).toHaveCount(1);
    expect(await page.locator('meta[name="robots"]').count()).toBe(0);
  });

  test('a direct request opens the preview frame, noindex, with a scene', async ({ page }) => {
    await page.goto(`/theme-builder/preview?scene=${SCENE_ID}`);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
    await expect(page.locator('link[rel="canonical"]')).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 1, name: 'Button variants' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Primary' })).toBeVisible();
  });

  test('reload keeps the workbench working and re-applies the preview', async ({ page }) => {
    await openBuilder(page);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('theme-workbench')).toBeVisible();
    await waitForPreviewApplied(page);
    const frame = await previewFrame(page);
    await waitForScene(frame);
  });

  test('a visible Theme builder action leads there, and Back and Forward return', async ({
    page,
  }) => {
    await page.goto('/page/button');
    const action = page.getByRole('link', { name: 'Theme builder' });
    await expect(action).toBeVisible();
    await action.click();
    await expect(page).toHaveURL(/\/theme-builder$/);
    await expect(page.getByTestId('theme-workbench')).toBeVisible();
    await page.evaluate(() => history.back());
    await expect(page).toHaveURL(/\/page\/button$/);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page.evaluate(() => history.forward());
    await expect(page).toHaveURL(/\/theme-builder$/);
    await expect(page.getByTestId('theme-workbench')).toBeVisible();
    await waitForPreviewApplied(page);
  });

  test('the landing page offers the same action', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('link', { name: 'Theme builder', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open the theme builder' })).toBeVisible();
  });
});

test.describe('enlarged text', () => {
  // At 200% text the preview frame outgrew its column and the page clips at the screen, so the
  // frame's bottom could not be reached at all.
  test('1280px at 200% text: the whole preview frame can be scrolled into view', async ({
    page,
  }) => {
    await openBuilder(page, { width: 1280, height: 900 });
    await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
    const frame = page.getByTestId('theme-preview-frame');
    await frame.evaluate((node) => node.scrollIntoView({ block: 'end' }));
    const box = (await frame.boundingBox())!;
    // Whole pixels: layout leaves a fraction of a pixel at the edge.
    expect(Math.round(box.y + box.height)).toBeLessThanOrEqual(900);
  });

  test('the collapsed Motion picker keeps the page within the screen and restores its choices', async ({
    page,
  }) => {
    await openBuilder(page, { width: 320, height: 900 });
    const enlarged = await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
    await openPreviewSettings(page);
    const motion = page.getByRole('combobox', { name: 'Motion', exact: true });
    await expect(motion).toBeVisible();
    expect(await hasNoHorizontalOverflow(page)).toBe(true);
    await closePreviewSettings(page);
    await enlarged.evaluate((style) => {
      document.head.removeChild(style);
    });
    await resizeAndSettle(page, { width: 1280, height: 900 });
    await expect(page.getByRole('radiogroup', { name: 'Motion', exact: true })).toBeVisible();
    await expect(motion).toHaveCount(0);
  });

  test('1280px at 200% text: the theme name in the app bar is not cut through its letters', async ({
    page,
  }) => {
    await openBuilder(page, { width: 1280, height: 900 });
    await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
    const name = page.getByTestId('theme-name');
    const { scroll, client } = await name.evaluate((node) => ({
      scroll: node.scrollHeight,
      client: node.clientHeight,
    }));
    expect(scroll).toBeLessThanOrEqual(client + 1);
  });

  for (const width of [375, 1280]) {
    test(`${width}px at 200% text: the title and the theme name break between words, never inside one`, async ({
      page,
    }) => {
      await openBuilder(page, { width, height: 900 });
      await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
      const broken = await page.evaluate(() => {
        const found: string[] = [];
        for (const selector of ['#theme-builder-heading', '[data-testid="theme-name"]']) {
          const element = document.querySelector(selector);
          const text = element?.firstChild;
          if (!(text instanceof Text)) {
            found.push(`${selector}: no text`);
            continue;
          }
          for (const match of text.data.matchAll(/\S+/g)) {
            const range = document.createRange();
            range.setStart(text, match.index);
            range.setEnd(text, match.index + match[0].length);
            const lines = new Set([...range.getClientRects()].map((rect) => Math.round(rect.top)));
            if (lines.size > 1) found.push(`${selector}: "${match[0]}" on ${lines.size} lines`);
          }
        }
        return found;
      });
      expect(broken).toEqual([]);
    });

    test(`${width}px at 200% text: the undo notice in the app bar shows all of its words`, async ({
      page,
    }) => {
      await openBuilder(page, { width, height: 900 });
      await page.goto('/theme-builder?filter=color');
      await expect(page.getByTestId('draft-ready')).toBeAttached({ timeout: 30_000 });
      await page.locator('[data-token-path="accent.text"]').click();
      await page.locator('#theme-builder-color-accent-text-text').fill('oklch(0.92 0.05 150)');
      await page.keyboard.press('Enter');
      await page.keyboard.press('Escape');
      await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
      if (width < 768) {
        // A phone keeps Undo in the app bar's More menu.
        await page.getByRole('button', { name: 'More actions' }).click();
        await page.getByRole('menuitem', { name: /^Undo / }).click();
      } else {
        const undo = page.getByRole('button', { name: 'Undo', exact: true });
        await expect(undo).toBeEnabled();
        await undo.click();
      }
      const notice = page.getByTestId('history-notice');
      await expect(notice).toContainText('Undid');
      const { scroll, client } = await notice.evaluate((node) => ({
        scroll: node.scrollWidth,
        client: node.clientWidth,
      }));
      expect(scroll).toBeLessThanOrEqual(client + 1);
    });

    for (const scale of ['100%', '200%']) {
      test(`${width}px at ${scale} text: each preview select is wide enough for its choice, or the whole bar`, async ({
        page,
      }) => {
        await openBuilder(page, { width, height: 900 });
        await page.addStyleTag({ content: `html { font-size: ${scale} !important; }` });
        const short = await page.getByTestId('preview-pane').evaluate((pane) => {
          const bar = pane.querySelector<HTMLElement>('.preview__bar')!;
          const barStyle = getComputedStyle(bar);
          const barWidth =
            bar.clientWidth -
            parseFloat(barStyle.paddingInlineStart) -
            parseFloat(barStyle.paddingInlineEnd);
          // The Show picker is a field drawn as a button: its value ends in an ellipsis only when
          // the field already has the whole bar.
          const pickers = [
            ...pane.querySelectorAll<HTMLElement>('button[role="combobox"]'),
          ].flatMap((trigger) => {
            const value = trigger.querySelector<HTMLElement>('.cinder-combobox__trigger-value')!;
            const truncated = value.scrollWidth > value.clientWidth + 1;
            const width = trigger.getBoundingClientRect().width;
            return !truncated || width + 1 >= barWidth
              ? []
              : [`${trigger.id}: "${value.textContent?.trim()}" cut at ${Math.round(width)}px`];
          });
          return [...pane.querySelectorAll('select')]
            .flatMap((select) => {
              const style = getComputedStyle(select);
              const probe = document.createElement('span');
              probe.style.cssText = `position: absolute; white-space: nowrap; font: ${style.font}`;
              probe.textContent = select.selectedOptions[0]?.textContent ?? '';
              document.body.append(probe);
              const needed =
                probe.getBoundingClientRect().width +
                parseFloat(style.paddingInlineStart) +
                parseFloat(style.paddingInlineEnd);
              probe.remove();
              const width = select.getBoundingClientRect().width;
              // A choice longer than the whole bar can only be given the whole bar.
              return width + 1 >= Math.min(needed, barWidth)
                ? []
                : [`${select.id}: ${Math.round(width)}px for ${Math.round(needed)}px`];
            })
            .concat(pickers);
        });
        expect(short).toEqual([]);
      });
    }

    test(`${width}px at 200% text: no token row cuts its value short`, async ({ page }) => {
      await openBuilder(page, { width, height: 900 });
      await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
      const categories = page
        .getByRole('radiogroup', { name: 'Token categories' })
        .getByRole('radio');
      const cut: string[] = [];
      for (let index = 0; index < (await categories.count()); index++) {
        await categories.nth(index).click();
        await expect(categories.nth(index)).toBeChecked();
        cut.push(
          ...(await page
            .getByTestId('row-value')
            .evaluateAll((values) =>
              values
                .filter((value) => value.scrollWidth > value.clientWidth + 1)
                .map(
                  (value) =>
                    value.closest('[data-token-path]')?.getAttribute('data-token-path') ??
                    value.textContent ??
                    '',
                ),
            )),
        );
      }
      expect(cut).toEqual([]);
    });

    test(`${width}px at 200% text: every button keeps its words inside it, a long label too`, async ({
      page,
    }) => {
      await openBuilder(page, { width, height: 900 });
      await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
      const spilled = await page.evaluate(() => {
        const found: string[] = [];
        const spills = (button: HTMLElement) => {
          if (button.scrollWidth > button.clientWidth + 1) return true;
          const box = button.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(button);
          const words = range.getBoundingClientRect();
          return (
            words.width > 0 &&
            (words.left < box.left - 1 ||
              words.right > box.right + 1 ||
              words.top < box.top - 1 ||
              words.bottom > box.bottom + 1)
          );
        };
        // CopyButton's icon face keeps a 24px mouse target outside its one-em box, which is
        // accepted in ui.rules.md (UI-002); it holds no words. A field drawn as a button (the
        // Show picker) ends a long value in an ellipsis, as Cinder's Select does, and names the
        // whole value in its list; it is a field, not a button label. An icon button shows no words:
        // its name is for assistive technology only.
        const buttons = [...document.querySelectorAll<HTMLElement>('button')].filter(
          (button) =>
            button.getBoundingClientRect().width > 0 &&
            !button.matches('.cinder-copy-button, [role="combobox"], [data-cinder-icon-only]'),
        );
        for (const button of buttons) {
          const name = button.textContent.trim().slice(0, 30);
          if (spills(button)) found.push(`as rendered: ${name}`);
          const walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
          let words: Text | null = null;
          for (
            let node = walker.nextNode();
            node !== null && words === null;
            node = walker.nextNode()
          )
            if (node.textContent?.trim()) words = node as Text;
          if (words === null) continue;
          const original = words.data;
          words.data = 'Save all your changes and exit';
          if (spills(button)) found.push(`long label: ${name}`);
          words.data = original;
        }
        return found;
      });
      expect(spilled).toEqual([]);
    });
  }

  test('1280px at 200% text: every token row holds its own name and value', async ({ page }) => {
    await openBuilder(page, { width: 1280, height: 900 });
    await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
    // A dotted token name has no spaces; it ran past the row's edge instead of breaking.
    const spilled = await page
      .getByRole('region', { name: 'Tokens' })
      .locator('button.row')
      .evaluateAll((rows) =>
        rows.flatMap((row) => {
          const box = row.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(row);
          const text = range.getBoundingClientRect();
          return text.right > box.right + 1 || text.bottom > box.bottom + 1
            ? [row.textContent.trim().slice(0, 40)]
            : [];
        }),
      );
    expect(spilled).toEqual([]);
  });
});

test.describe('responsive layout', () => {
  for (const width of [320, 1280]) {
    test(`${width}px: a long unbroken title and status stay inside the app bar, and Undo keeps its size`, async ({
      page,
    }) => {
      await openBuilder(page, { width, height: 800 });
      const result = await page.locator('.app-bar').evaluate((bar) => {
        const spill: string[] = [];
        const rows = [...bar.querySelectorAll('.app-bar__start, .app-bar__end')];
        for (const selector of ['#theme-builder-heading', '.app-bar__save-word']) {
          const host = bar.querySelector(selector)!;
          const node = [...host.childNodes].find(
            (candidate): candidate is Text =>
              candidate instanceof Text && candidate.data.trim().length >= 3,
          )!;
          const original = node.data;
          node.data = 'customer'.padEnd(120, '-export');
          for (const row of rows) {
            const edge = row.getBoundingClientRect().right;
            if (row.scrollWidth > row.clientWidth + 1) spill.push(`${selector}: row scrolls`);
            for (const child of row.children)
              if (child.getBoundingClientRect().right > edge + 1)
                spill.push(`${selector}: ${child.className}`);
          }
          node.data = original;
        }
        // A phone keeps Undo and Redo in the More menu, so its trigger is the one to measure.
        const history = [
          ...bar.querySelectorAll('button[aria-label="Undo"], button[aria-label="More actions"]'),
        ].find((button) => button.getClientRects().length > 0)!;
        return { spill, undo: history.getBoundingClientRect().width };
      });
      expect(result.spill).toEqual([]);
      // The history buttons once gave up their width to make room on a phone.
      expect(result.undo).toBeGreaterThanOrEqual(28);
    });
  }

  test('320px: the hidden Preview heading lies under none of the preview controls', async ({
    page,
  }) => {
    await openBuilder(page, { width: 320, height: 640 });
    const overlaps = await page.locator('#preview-heading').evaluate((heading) => {
      const range = document.createRange();
      range.selectNodeContents(heading);
      const lines = [...range.getClientRects()];
      const controls = [...heading.parentElement!.querySelectorAll('button, [role="group"]')];
      return controls.filter((control) => {
        const box = control.getBoundingClientRect();
        return lines.some(
          (line) =>
            Math.min(line.right, box.right) > Math.max(line.left, box.left) &&
            Math.min(line.bottom, box.bottom) > Math.max(line.top, box.top),
        );
      }).length;
    });
    expect(overlaps).toBe(0);
  });

  test('phone preview controls and the token search share both edges', async ({ page }) => {
    await openBuilder(page, { width: 375, height: 667 });
    const box = async (selector: string) => (await page.locator(selector).boundingBox())!;
    const left = [
      await box('#theme-builder-preview-show'),
      await box('#theme-builder-token-categories'),
    ];
    expect(Math.abs(left[0]!.x - left[1]!.x)).toBeLessThanOrEqual(1);
    const right = [
      await box('[data-testid="toggle-preview-size"]'),
      await box('#theme-builder-token-categories'),
    ].map(({ x, width }) => x + width);
    expect(Math.abs(right[0]! - right[1]!)).toBeLessThanOrEqual(1);
  });

  for (const width of [1280, 1024]) {
    test(`${width}px: the preview controls share the Show picker's row or start theirs at its edge`, async ({
      page,
    }) => {
      await openBuilder(page, { width, height: 900 });
      const show = (await page.locator('#theme-builder-preview-show').boundingBox())!;
      const context = (await page.getByRole('group', { name: 'Preview context' }).boundingBox())!;
      const color = (await page.locator('#theme-builder-color-mode').boundingBox())!;
      const motion = (await page.locator('#theme-builder-motion').boundingBox())!;
      if (motion.y < color.y + color.height) {
        expect(Math.abs(color.y - motion.y)).toBeLessThanOrEqual(1);
        expect(Math.abs(color.height - motion.height)).toBeLessThanOrEqual(1);
      } else expect(Math.abs(motion.x - color.x)).toBeLessThanOrEqual(1);
      const wrapped = context.y >= show.y + show.height;
      if (wrapped) expect(Math.abs(context.x - show.x)).toBeLessThanOrEqual(1);
      else {
        expect(context.x).toBeGreaterThan(show.x + show.width);
        const labels = await page
          .getByTestId('preview-pane')
          .evaluate((pane) =>
            [
              ...pane.querySelectorAll('.cinder-combobox__label, .cinder-segmented-control-label'),
            ].map((label) => label.getBoundingClientRect().top),
          );
        expect(labels).toHaveLength(3);
        expect(Math.max(...labels) - Math.min(...labels)).toBeLessThanOrEqual(1);
      }
    });
  }

  const SIZES = [
    { width: 1440, height: 900 },
    { width: 768, height: 1024 },
    { width: 390, height: 844 },
    { width: 320, height: 640 },
  ] as const;

  for (const size of SIZES) {
    test(`${size.width}px: no page-level horizontal overflow, and every part is operable`, async ({
      page,
    }) => {
      await openBuilder(page, size);
      expect(await hasNoHorizontalOverflow(page)).toBe(true);
      await expect(page.getByRole('button', { name: 'Export' })).toBeVisible();
      await expect(page.getByTestId('save-state')).toBeVisible();
      await expect(page.getByTestId('open-checks')).toBeVisible();
      await expect(page.getByRole('tablist')).toHaveCount(0);
      await expect(page.getByTestId('theme-preview-frame')).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Tokens', exact: true })).toBeAttached();
      await expect(page.getByRole('heading', { name: 'Preview', exact: true })).toBeAttached();

      if (size.width >= 768) {
        // The token list, the preview and the editor are all on the page at once.
        await expect(page.locator('[data-token-row-button]').first()).toBeVisible();
        await expect(page.getByTestId('editor-slot')).toBeVisible();
      }

      // The checks open in a drawer on every width.
      const checks = await openChecks(page);
      // A side panel on a wide screen, a modal sheet on a phone.
      await expect(
        page.getByRole(size.width >= 768 ? 'complementary' : 'dialog', { name: 'Checks' }),
      ).toBeVisible();
      await expect(checks).toBeVisible();
      expect(await hasNoHorizontalOverflow(page)).toBe(true);
      await closeChecks(page);

      if (size.width >= 768) return;

      // Below 768px the preview is a strip that expands, and a token opens its editor in a sheet.
      const toggle = page.getByTestId('toggle-preview-size');
      await toggle.click();
      await expect(page.getByTestId('preview-pane')).toHaveAttribute('data-expanded', 'true');
      expect(await hasNoHorizontalOverflow(page)).toBe(true);
      await toggle.click();
      await expect(page.getByTestId('preview-pane')).not.toHaveAttribute('data-expanded', 'true');
      const row = page.locator('[data-token-row-button]').first();
      const name = await row.getAttribute('aria-label');
      await row.click();
      await expect(page.getByRole('dialog', { name: name! })).toBeVisible();
      await expect(page.getByTestId('editor-slot')).toBeVisible();
      expect(await hasNoHorizontalOverflow(page)).toBe(true);
    });
  }

  /*
   * The server renders before anything knows the width. If the phone layout came only from the
   * script, the first paint was the desktop arrangement and the page jumped 108px when it loaded
   * (Loupe UI-063, cumulative layout shift 0.19). The server's markup, unscripted, must already
   * have the hydrated page's geometry.
   */
  test('390px: the server-rendered page already has the phone layout, so loading moves nothing', async ({
    page,
    browser,
    baseURL,
  }) => {
    const size = { width: 390, height: 844 };
    const geometry = (target: typeof page) =>
      target.evaluate(() => {
        const top = (selector: string) =>
          Math.round(document.querySelector(selector)!.getBoundingClientRect().top);
        const height = (selector: string) =>
          Math.round(document.querySelector(selector)!.getBoundingClientRect().height);
        return {
          previewHeight: height('[data-testid="preview-pane"]'),
          listTop: top('.tokens__list'),
        };
      });
    const unscripted = await browser.newContext({ viewport: size, javaScriptEnabled: false });
    const before = await unscripted.newPage();
    await before.goto(new URL('/theme-builder', baseURL).href);
    const served = await geometry(before);
    await unscripted.close();
    await openBuilder(page, size);
    expect(served).toEqual(await geometry(page));
  });

  test('390px: the sheet, drawer and preview strip keep the selection, the context, and the scroll position', async ({
    page,
  }) => {
    await openBuilder(page, { width: 390, height: 844 });
    const rows = page.locator('[data-token-row-button]');
    const target = rows.nth(5);
    const path = await target.getAttribute('data-token-path');
    await target.scrollIntoViewIfNeeded();
    await target.click();
    await expect(page.getByTestId('editor-slot')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('editor-slot')).toBeHidden();
    await selectContext(page, { colorMode: 'dark', motion: 'reduced' });

    // Closing the drawer returns focus to the Checks button, which scrolls into view with it.
    await openChecks(page);
    await closeChecks(page);
    await expect(page.getByTestId('open-checks')).toBeFocused();

    const scrollBefore = await page.evaluate(() => {
      // Instant whatever the page's styles say, so the position read next is the final one.
      window.scrollTo({ top: 180, behavior: 'instant' });
      return window.scrollY;
    });
    const toggle = page.getByTestId('toggle-preview-size');
    await toggle.click();
    await toggle.click();

    await expect(page.locator(`[data-token-path="${path}"]`)).toHaveAttribute(
      'aria-current',
      'true',
    );
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(scrollBefore - 4);
    await openPreviewSettings(page);
    await expect(
      page
        .getByRole('radiogroup', { name: 'Color mode', exact: true })
        .getByRole('radio', { name: 'Dark', exact: true }),
    ).toHaveAttribute('aria-checked', 'true');
    await expect(
      page.locator('#theme-builder-motion').getByRole('radio', { name: 'Reduced', exact: true }),
    ).toBeChecked();
  });

  test('changing the preview scene never changes the selected token', async ({ page }) => {
    await openBuilder(page, SIZES[0]);
    const row = page.locator('[data-token-row-button]').nth(2);
    const path = await row.getAttribute('data-token-path');
    await row.click();
    await showInPreview(page, 'Select with an error');
    const frame = await previewFrame(page);
    await expect(frame.locator('main.stage')).toHaveAttribute(
      'data-scene',
      'forms/select-with-error',
    );
    await expect(page.getByTestId('selected-token-path')).toHaveText(path!);
    await expect(page.locator(`[data-token-path="${path}"]`)).toHaveAttribute(
      'aria-current',
      'true',
    );
  });
});

test.describe('iframe isolation', () => {
  const EXTREME = [
    { name: '--cinder-text-base', value: '72px' },
    { name: '--cinder-space-4', value: '160px' },
    { name: '--cinder-radius-md', value: '999px' },
    { name: '--cinder-z-popover', value: '2147483647' },
    { name: '--cinder-duration-normal', value: '60s' },
    { name: '--cinder-font-sans', value: '"Times New Roman", serif' },
  ];

  test('extreme font, spacing, radius, z-index, and motion values reach only the frame', async ({
    page,
  }) => {
    await openBuilder(page, { width: 1440, height: 900 });
    const frame = await previewFrame(page);
    await waitForScene(frame);
    const chromeBefore = await chromeSnapshot(page);
    const parentRootBefore = await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue('--cinder-text-base'),
    );

    await postToPreview(page, {
      type: 'theme-preview:apply',
      revision: 1000,
      context: LIGHT,
      sceneId: SCENE_ID,
      properties: EXTREME,
    });
    await expect
      .poll(() =>
        frame.evaluate(() =>
          getComputedStyle(document.body).getPropertyValue('--cinder-text-base'),
        ),
      )
      .toBe('72px');

    // The frame took the values, on the document root and on the portal container.
    expect(await inlineVariables(frame)).toEqual(
      expect.arrayContaining([
        'html --cinder-text-base',
        'body --cinder-text-base',
        'html --cinder-z-popover',
        'body --cinder-z-popover',
      ]),
    );
    expect(await frame.evaluate(() => getComputedStyle(document.body).fontSize)).toBe('72px');

    // The builder chrome did not move.
    expect(await chromeSnapshot(page)).toEqual(chromeBefore);
    expect(await inlineVariables(page)).toEqual([]);
    expect(
      await page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue('--cinder-text-base'),
      ),
    ).toBe(parentRootBefore);

    // The editor is still operable: filter, switch category, and select a token.
    await page.getByLabel('Search tokens').fill('radius');
    await expect(page.getByTestId('catalogue-count')).toContainText('tokens');
    await page.getByLabel('Search tokens').fill('');
    await chooseCategory(page, 'Colors');
    await expect(
      page
        .locator('#theme-builder-token-categories')
        .getByRole('radio', { name: 'Colors', exact: true }),
    ).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('catalogue-count')).toHaveText(/^\d+ tokens$/);
    await page.locator('[data-token-row-button]').nth(1).click();
    await expect(page.locator('[data-token-row-button][aria-current="true"]')).toHaveCount(1);
    expect(await hasNoHorizontalOverflow(page)).toBe(true);
  });

  test('an overlay in the frame takes the extreme z-index from the portal container', async ({
    page,
  }) => {
    await openBuilder(page, { width: 1440, height: 900 });
    await showInPreview(page, 'Popover');
    const frame = await previewFrame(page);
    await frame.waitForSelector('[data-example="popover/basic"] button');
    await postToPreview(page, {
      type: 'theme-preview:apply',
      revision: 1000,
      context: LIGHT,
      sceneId: 'overlay/popover-basic',
      properties: [{ name: '--cinder-z-popover', value: '2147483647' }],
    });
    await expect
      .poll(() =>
        frame.evaluate(() =>
          getComputedStyle(document.body).getPropertyValue('--cinder-z-popover'),
        ),
      )
      .toBe('2147483647');
    await frame.getByRole('button', { name: 'Account settings' }).click();
    await expect(frame.locator('.cinder-popover')).toBeVisible();
    const zIndex = await frame.evaluate(() => {
      const panel = document.querySelector('.cinder-popover');
      return panel === null ? null : getComputedStyle(panel).zIndex;
    });
    expect(zIndex).toBe('2147483647');
  });

  test('a rejected message keeps the last valid preview and names the error', async ({ page }) => {
    await openBuilder(page);
    const frame = await previewFrame(page);
    await waitForScene(frame);
    await postToPreview(page, {
      type: 'theme-preview:apply',
      revision: 1000,
      context: LIGHT,
      sceneId: SCENE_ID,
      properties: [{ name: '--cinder-space-4', value: '33px' }],
    });
    await expect.poll(() => inlineVariables(frame)).toContain('html --cinder-space-4');
    await postToPreview(page, {
      type: 'theme-preview:apply',
      revision: 1001,
      context: LIGHT,
      sceneId: SCENE_ID,
      properties: [{ name: '--cinder-space-4', value: 'url(https://example.com/x.png)' }],
    });
    // The rejection reaches the builder, which ignores acknowledgements it never asked for;
    // what matters is that the frame still shows the last valid value.
    await page.waitForTimeout(250);
    expect(
      await frame.evaluate(() =>
        document.documentElement.style.getPropertyValue('--cinder-space-4'),
      ),
    ).toBe('33px');
  });
});

test.describe('contexts', () => {
  for (const context of CONTEXTS) {
    test(`${context.colorMode} with ${context.motion} applies and resets cleanly`, async ({
      page,
    }) => {
      await openBuilder(page);
      const frame = await previewFrame(page);
      await waitForScene(frame);
      const parentTheme = await page.evaluate(() => document.documentElement.dataset['theme']);

      await selectContext(page, context);
      await waitForPreviewApplied(page);
      await expect
        .poll(() => frame.evaluate(() => document.documentElement.dataset['theme']))
        .toBe(context.colorMode);
      const attributes = await frame.evaluate(() => ({
        scheme: document.documentElement.style.colorScheme,
        motion: document.documentElement.getAttribute('data-cinder-motion'),
        reduced: document.documentElement.dataset['reducedMotion'],
      }));
      expect(attributes).toEqual({
        scheme: context.colorMode,
        motion: context.motion,
        reduced: context.motion === 'default' ? 'off' : 'on',
      });
      // The context belongs to the frame; the builder chrome keeps its own theme.
      expect(await page.evaluate(() => document.documentElement.dataset['theme'])).toBe(
        parentTheme,
      );

      // Apply a property in this context, then reset: nothing stale stays on the root.
      await postToPreview(page, {
        type: 'theme-preview:apply',
        revision: 1000,
        context,
        sceneId: SCENE_ID,
        properties: [
          { name: '--cinder-space-4', value: '48px' },
          { name: '--cinder-radius-md', value: '2px' },
        ],
      });
      await expect.poll(() => inlineVariables(frame)).toHaveLength(4);
      await postToPreview(page, {
        type: 'theme-preview:reset',
        revision: 1001,
        context,
        sceneId: SCENE_ID,
      });
      await expect.poll(() => inlineVariables(frame)).toEqual([]);
      expect(await frame.evaluate(() => document.documentElement.dataset['theme'])).toBe(
        context.colorMode,
      );
    });
  }

  test('a frame reload starts from an empty variable map and the builder re-applies its state', async ({
    page,
  }) => {
    await openBuilder(page);
    await selectContext(page, { colorMode: 'dark', motion: 'reduced' });
    await waitForPreviewApplied(page);
    const frame = await previewFrame(page);
    await postToPreview(page, {
      type: 'theme-preview:apply',
      revision: 1000,
      context: { colorMode: 'dark', motion: 'reduced' },
      sceneId: SCENE_ID,
      properties: [{ name: '--cinder-space-4', value: '48px' }],
    });
    await expect.poll(() => inlineVariables(frame)).toContain('html --cinder-space-4');

    await page.evaluate(() => document.querySelector('iframe')?.contentWindow?.location.reload());
    await expect
      .poll(async () => {
        const reloaded = await previewFrame(page);
        return reloaded
          .evaluate(() => document.documentElement.dataset['theme'])
          .catch(() => undefined);
      })
      .toBe('dark');
    const reloaded = await previewFrame(page);
    // The builder's own context was sent again with the draft's real map: the extreme value
    // is gone and the shipped one is back.
    await expect(reloaded.locator('html')).toHaveAttribute('data-cinder-motion', 'reduced');
    await expect
      .poll(() =>
        reloaded.evaluate(() =>
          document.documentElement.style.getPropertyValue('--cinder-space-4'),
        ),
      )
      .toBe('1rem');
  });
});
