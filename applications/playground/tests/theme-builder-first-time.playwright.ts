import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page } from '@playwright/test';

import { discoverAll, discoverExamples } from '../src/discover.ts';
import { DRAWS_NOTHING } from '../src/shell-app/theme-preview-draws-nothing.ts';
import {
  closeChecks,
  closePreviewSettings,
  openBuilder,
  openChecks,
  openPreviewSettings,
  previewFrame,
  showInPreview,
  trackConsoleProblems,
  waitForPreviewApplied,
} from './support/theme-builder.ts';
import { offScaleText, typePairs } from './support/type-scale.ts';

/**
 * What a first-time visitor needs from the theme builder: a sentence that says what the page is
 * for, a preview that opens on a broad sample of Cinder, a picker that reaches every component's
 * examples, a visible answer to "what did that change", the Checks drawer leaving Export in
 * reach, and an Export that leads with the file most people came for.
 */

const DESKTOP = { width: 1280, height: 900 };
const PHONE = { width: 375, height: 812 };

test('the first Tab stop skips the toolbar and moves focus to the builder', async ({ page }) => {
  await openBuilder(page, PHONE);
  await page.keyboard.press('Tab');
  const skip = page.getByRole('link', { name: 'Skip to the theme builder' });
  await expect(skip).toBeFocused();
  await skip.press('Enter');
  await expect(page.getByRole('main', { name: 'Theme builder' })).toBeFocused();
});

const colorText = (page: Page) => page.locator('[id="theme-builder-color-accent-solid-text"]');
const apply = (page: Page) => page.getByRole('button', { name: 'Apply', exact: true });

/** Change the brand color the editor opens on, and wait for the frame to take it. */
async function changeBrandColor(page: Page, value: string): Promise<void> {
  await colorText(page).fill(value);
  await apply(page).click();
  await waitForPreviewApplied(page);
}

/** The background of the Everything view's primary call to action, read in the frame. */
async function signUpBackground(page: Page): Promise<string> {
  const frame = await previewFrame(page);
  return frame
    .locator('[data-testid="everything"]')
    .getByRole('button', { name: 'Sign up' })
    .first()
    .evaluate((element) => getComputedStyle(element).backgroundColor);
}

async function expectStyledFirstPaint(page: Page): Promise<void> {
  await page.waitForFunction(
    () => performance.getEntriesByName('first-contentful-paint', 'paint').length > 0,
  );
  const order = await page.evaluate(() => {
    const [paint] = performance.getEntriesByName('first-contentful-paint', 'paint');
    const stylesheet = performance
      .getEntriesByType('resource')
      .find((entry) =>
        new URL(entry.name).pathname.endsWith('/playground-styles/theme-builder.css'),
      ) as PerformanceResourceTiming | undefined;
    return {
      loadedBeforePaint: !!(paint && stylesheet && stylesheet.responseEnd <= paint.startTime),
      token: getComputedStyle(document.documentElement)
        .getPropertyValue('--cinder-font-sans')
        .trim(),
    };
  });
  expect(order.loadedBeforePaint).toBe(true);
  expect(order.token).not.toBe('');
}

test('loads Cinder styles before the first contentful paint of a builder document', async ({
  page,
}) => {
  const problems = trackConsoleProblems(page);
  await page.goto('/theme-builder?filter=color');
  await expect(page.getByTestId('draft-ready')).toBeAttached();
  await expectStyledFirstPaint(page);
  expect(problems).toEqual([]);
});

test('keeps the builder unpainted until its stylesheet arrives after a link click', async ({
  page,
}) => {
  let releaseStyles!: () => void;
  const stylesReleased = new Promise<void>((resolve) => {
    releaseStyles = resolve;
  });
  const problems = trackConsoleProblems(page);
  await page.route('**/playground-styles/theme-builder.css', async (route) => {
    await stylesReleased;
    await route.continue();
  });
  await page.goto('/');
  await expect(page.locator('#svelte-announcer')).toBeAttached();
  const link = page.getByRole('link', { name: 'Edit color tokens', exact: true });
  await expect(link).toHaveAttribute('data-velveteen-reload');
  // Observe the new document from outside its render-blocking stylesheet.
  const session = await page.context().newCDPSession(page);
  await session.send('Page.enable');
  await session.send('Page.setLifecycleEventsEnabled', { enabled: true });
  const painted = new Set<string>();
  session.on('Page.lifecycleEvent', ({ name, loaderId }) => {
    if (name === 'firstContentfulPaint') painted.add(loaderId);
  });
  const stylesheet = page.waitForRequest('**/playground-styles/theme-builder.css');
  const navigation = link.click();
  try {
    await stylesheet;
    const {
      frameTree: { frame },
    } = await session.send('Page.getFrameTree');
    expect(new URL(frame.url).pathname).toBe('/theme-builder');
    expect(painted.has(frame.loaderId)).toBe(false);
  } finally {
    releaseStyles();
  }
  await navigation;
  await expect(page).toHaveURL(/\/theme-builder\?filter=color$/);
  await expect(page.getByTestId('draft-ready')).toBeAttached();
  await expectStyledFirstPaint(page);
  await session.detach();
  expect(problems).toEqual([]);
});

test.describe('a first visit', () => {
  test('opens the editor on the brand color', async ({ page }) => {
    await openBuilder(page, DESKTOP);
    await expect(page.getByTestId('selected-token-path')).toHaveText('accent.solid');
    await expect(page.getByTestId('start-here')).toBeVisible();
    await expect(apply(page)).toBeDisabled();
    // A disabled Apply needs no sentence about why before anything has changed.
    await expect(apply(page)).toHaveAccessibleDescription('');
    // The editor says where to start on a wide screen, so the list's phone cue stays hidden.
    await expect(page.getByTestId('start-brand-color')).toBeHidden();
    // The developer facts fold away in the editor's one Advanced section, last, until asked for
    // (UX audit B4): there is no second "Details" disclosure in the header.
    const advanced = page.getByTestId('token-advanced');
    await expect(advanced).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Details', exact: true })).toHaveCount(0);
    await expect(page.locator('summary').filter({ hasText: /^\s*Details\s*$/ })).toHaveCount(0);
    await expect(advanced.getByText('CSS property')).toHaveCount(0);
    await advanced.locator('summary').filter({ hasText: 'Advanced' }).click();
    await expect(advanced.getByText('CSS property')).toBeVisible();
  });

  test('opens the preview on Everything, a broad sample of Cinder', async ({ page }) => {
    await openBuilder(page, DESKTOP);
    await expect(page.locator('#theme-builder-preview-show')).toContainText('Everything');
    const frame = await previewFrame(page);
    await expect(frame.locator('main.stage')).toHaveAttribute('data-scene', 'everything');
    await expect(frame.getByTestId('preview-cover')).toHaveCount(0);
    const everything = frame.locator('[data-testid="everything"]');
    await expect(everything).toBeVisible();
    // Controls, forms, feedback, data, navigation, writing and overlays, all at once.
    for (const id of [
      'button/variants',
      'radio-group/basic',
      'callout/variants',
      'data-table/roster',
    ]) {
      await expect(everything.locator(`[data-example="${id}"]`)).toBeVisible();
    }
    await expect(everything.locator('[data-example="navigation/basic"]')).toBeVisible();
    // Overlays are drawn open and inert, so they take no focus and no role; their content shows.
    const overlays = everything.getByTestId('everything-overlays');
    await expect(overlays).toBeVisible();
    await expect(overlays).toContainText('Rename workspace');
    await expect(overlays).toHaveAttribute('inert', '');
    // A link in running text is marked as one without colour alone (UI-027).
    await expect(everything.getByRole('link', { name: 'the activity log' })).toHaveCSS(
      'text-decoration-line',
      'underline',
    );
    const code = everything
      .getByRole('region', { name: 'Writing' })
      .locator('.cinder-code-block')
      .first();
    await expect(code).toBeVisible();
    const edge = await code.evaluate((block) => getComputedStyle(block, '::after').boxShadow);
    expect(edge).toContain('inset');
    expect(edge).not.toContain('rgba(0, 0, 0, 0)');
    expect(await offScaleText(everything)).toEqual([]);
    // The preview is a page of its own: UI-024 allows it 11 size and weight pairs.
    const pairs = await typePairs(frame.locator('body'));
    expect(pairs.length, pairs.join('\n')).toBeLessThanOrEqual(11);
  });

  test('fits every Everything example to a phone without scrolling it sideways', async ({
    page,
  }) => {
    for (const width of [320, PHONE.width]) {
      await resizeAndSettle(page, { width, height: PHONE.height });
      await page.goto('/theme-builder/preview');
      const everything = page.getByTestId('everything');
      await expect(everything.locator('[data-example="data-table/roster"]')).toBeVisible();
      const grade = everything
        .locator('[data-example="data-table/roster"]')
        .getByText('98', { exact: true });
      await expect(grade).toBeVisible();
      const roster = everything.locator('[data-example="data-table/roster"]');
      await expect(roster).toContainText('1–4 of 8');
      await roster.getByRole('button', { name: 'Go to next page' }).click();
      await expect(roster).toContainText('5–8 of 8');
      await expect(grade).toHaveCount(0);
      await expect(roster).toContainText('Katherine Johnson');
      await roster.getByRole('button', { name: 'Go to previous page' }).click();
      await expect(grade).toBeVisible();
      const email = everything
        .locator('[data-example="form-section/account-settings"]')
        .getByLabel('Email address');
      await email.fill('ada@example.org');
      await expect(email).toHaveAccessibleDescription('Use an address like jane@example.com.');
      // Cinder controls reach a focus ring's width past their box (Breadcrumbs,
      // SegmentedControl); the example wrapper and the page keep that reach inside their padding,
      // so neither an example nor the stage is wider than its own box.
      const wide = await page
        .locator(
          'main.stage, [data-testid="everything"], [data-example], [data-example="data-table/roster"] .cinder-table-scroll',
        )
        .evaluateAll((nodes) =>
          nodes
            .filter((node) => node.scrollWidth > node.clientWidth + 1)
            .map(
              (node) =>
                `${node.getAttribute('data-example') ?? node.className}: ${node.scrollWidth}/${node.clientWidth}`,
            ),
        );
      expect(wide, `at ${width}px`).toEqual([]);
    }
  });

  test('a short landscape window keeps the color field and Apply reachable below the preview', async ({
    page,
  }) => {
    await openBuilder(page, { width: 844, height: 390 });
    await expect(page.getByTestId('theme-preview-frame')).toBeInViewport();
    const field = colorText(page);
    // The whole field: the input inside it is clipped by a pixel all round.
    const whole = page.locator('.cinder-input-group').filter({ has: field });
    await whole.scrollIntoViewIfNeeded();
    await expect(whole).toBeInViewport({ ratio: 1 });
    await field.click();
    await expect(field).toBeFocused();
    await changeBrandColor(page, 'oklch(0.6 0.2 30)');
    await expect(apply(page)).toBeDisabled();
    await expect(apply(page)).toBeInViewport({ ratio: 1 });
  });

  test('a brand color edit visibly changes Everything and says how many places changed', async ({
    page,
  }) => {
    await openBuilder(page, DESKTOP);
    const frame = await previewFrame(page);
    const signUp = frame.getByTestId('everything').getByRole('button', { name: 'Sign up' }).first();
    await signUp.evaluate((element) => {
      element.style.transition = 'background-color 30s';
    });
    const before = await signUpBackground(page);
    await changeBrandColor(page, 'oklch(0.6 0.2 30)');
    await expect.poll(() => signUpBackground(page)).not.toBe(before);
    expect(
      await signUp.evaluate((element) =>
        element.getAnimations().some((animation) => animation instanceof CSSTransition),
      ),
    ).toBe(false);
    const report = page.getByTestId('change-report');
    await expect(report).toBeVisible();
    await expect(report).toContainText(/Changed \d+ places in the preview/);
    expect(Number(await report.getAttribute('data-places'))).toBeGreaterThan(0);
    // Apply disabled itself; focus stays in the editor instead of falling to the page.
    await expect(colorText(page)).toBeFocused();
    expect(await offScaleText(page.getByTestId('theme-workbench'))).toEqual([]);
    const pairs = await typePairs(page.locator('body'));
    expect(pairs.length, pairs.join('\n')).toBeLessThanOrEqual(11);
    expect(await frame.locator('[data-theme-preview-marks] > *').count()).toBeGreaterThan(0);
  });

  // Every box has a computed text color, so a new one outlined the boxes around the text and the
  // chart's dots, which had not changed.
  test('a text color edit outlines the text, not every box around it', async ({ page }) => {
    await openBuilder(page, DESKTOP);
    await page.locator('[data-token-path="text.default"]').click();
    await page.locator('#theme-builder-color-text-default-text').fill('oklch(0.45 0.1 20)');
    await apply(page).click();
    await waitForPreviewApplied(page);
    const frame = await previewFrame(page);
    await expect(frame.locator('[data-theme-preview-marks]')).toBeAttached();
    const outlined = await frame.evaluate(() => {
      const marks = [...document.querySelectorAll('[data-theme-preview-marks] > *')].map((mark) =>
        mark.getBoundingClientRect(),
      );
      const isMarked = (element: Element | null | undefined) => {
        const box = element?.getBoundingClientRect();
        return marks.some(
          (mark) =>
            box !== undefined &&
            Math.abs(mark.left + 2 - box.left) < 1 &&
            Math.abs(mark.top + 2 - box.top) < 1 &&
            Math.abs(mark.width - 4 - box.width) < 1,
        );
      };
      const heading = [...document.querySelectorAll('h1, h2')].find((element) =>
        element.textContent?.includes('Workspace overview'),
      );
      return {
        heading: isMarked(heading),
        page: isMarked(document.querySelector('main.stage')),
        dots: [...document.querySelectorAll('svg circle')].filter(isMarked).length,
      };
    });
    expect(outlined).toEqual({ heading: true, page: false, dots: 0 });
  });

  test('a value previewed before Apply still reports what it changed', async ({ page }) => {
    await openBuilder(page, DESKTOP);
    await colorText(page).fill('oklch(0.6 0.2 30)');
    // A pause previews the typed value; Apply then sends the same values again.
    await expect(page.getByText('Previewing your value')).toBeVisible();
    await waitForPreviewApplied(page);
    // The outlines drawn while typing fade before a person reaches Apply.
    const frame = await previewFrame(page);
    const marks = frame.locator('[data-theme-preview-marks] > *');
    await expect.poll(() => marks.count()).toBe(0);
    await apply(page).click();
    await waitForPreviewApplied(page);
    const report = page.getByTestId('change-report');
    await expect(report).toContainText(/Changed \d+ places in the preview, outlined/);
    expect(Number(await report.getAttribute('data-places'))).toBeGreaterThan(0);
    expect(await marks.count()).toBeGreaterThan(0);
  });

  test('the Show picker lists every component whose examples draw something, and shows the one chosen', async ({
    page,
  }) => {
    const discovered = await discoverAll();
    const shown = discovered.filter(
      (entry) => entry.exampleCount > 0 && !DRAWS_NOTHING.has(entry.name),
    );
    await openBuilder(page, DESKTOP);
    await page.locator('#theme-builder-preview-show').click();
    const components = page.getByRole('group', { name: 'Components', exact: true });
    await expect(components.getByRole('option')).toHaveCount(shown.length);
    await expect(components.getByRole('option', { name: 'Click Away Listener' })).toHaveCount(0);
    await expect(components.getByRole('option', { name: 'Access Gate' })).toHaveCount(1);
    await page.keyboard.press('Escape');

    await showInPreview(page, 'Line Chart', 'Components');
    const frame = await previewFrame(page);
    await expect(frame.locator('main.stage')).toHaveAttribute('data-scene', 'component:line-chart');
    const scenarios = await discoverExamples('line-chart');
    await expect(frame.locator('main.stage [data-example^="line-chart/"]')).toHaveCount(
      scenarios.length,
    );
    await expect(frame.locator('[data-testid="everything"]')).toHaveCount(0);
  });

  test('Export leads with the CSS file and folds the other formats away', async ({ page }) => {
    await openBuilder(page, DESKTOP);
    await page.getByTestId('open-export').click();
    const dialog = page.getByTestId('export-dialog');
    const formats = dialog.getByRole('list', { name: 'Export formats', exact: true });
    await expect(formats.locator(':scope > li').first()).toHaveAttribute(
      'data-testid',
      'export-css',
    );
    // The CSS card's own button is the dialog's primary action, named for what it gives.
    const downloadCss = dialog
      .getByTestId('export-css')
      .getByRole('button', { name: /^Download CSS, .*\.css$/ });
    await expect(downloadCss).toBeVisible();
    await expect(downloadCss).toHaveText('Download CSS');
    await expect(dialog.getByTestId('export-portable')).toHaveCount(0);
    await dialog.locator('summary').filter({ hasText: 'Other formats' }).click();
    await expect(dialog.getByTestId('export-portable')).toBeVisible();
    expect(await offScaleText(dialog)).toEqual([]);
  });
});

/** Whether something else is on top of the element's centre. */
const isCovered = (element: Element): boolean => {
  const box = element.getBoundingClientRect();
  const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
  return top === null || !element.contains(top);
};

test(`${DESKTOP.width}px: the Checks drawer opens below the app bar, so Export stays in reach`, async ({
  page,
}) => {
  await openBuilder(page, DESKTOP);
  await openChecks(page);
  const bar = (await page.locator('header.app-bar').boundingBox())!;
  const drawer = (await page
    .getByRole('complementary', { name: 'Checks' })
    .locator('.cinder-drawer__panel')
    .boundingBox())!;
  expect(drawer.y).toBeGreaterThanOrEqual(bar.y + bar.height - 1);
  const exportButton = page.getByTestId('open-export');
  await expect(exportButton).toBeVisible();
  // Nothing covers it: the topmost element at its centre is the button itself.
  expect(await exportButton.evaluate(isCovered)).toBe(false);
});

test(`${PHONE.width}px: Checks is a modal sheet with one close button, and closing it returns Export`, async ({
  page,
}) => {
  await openBuilder(page, PHONE);
  await openChecks(page);
  const sheet = page.getByRole('dialog', { name: 'Checks' });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole('button', { name: /close/i })).toHaveCount(1);
  const exportButton = page.getByTestId('open-export');
  expect(await exportButton.evaluate(isCovered)).toBe(true);
  await closeChecks(page);
  await expect(exportButton).toBeVisible();
  expect(await exportButton.evaluate(isCovered)).toBe(false);
});

test('375px: the token list says where to start, and opens the editor on the brand color', async ({
  page,
}) => {
  await openBuilder(page, PHONE);
  const start = page.getByTestId('start-brand-color');
  await expect(start).toBeVisible();
  // Somewhere else first, so the button has to bring the brand color back.
  await page
    .locator('#theme-builder-token-categories')
    .getByRole('radio', { name: 'Foundations', exact: true })
    .click();
  await start.getByRole('button', { name: 'Edit the brand color' }).click();
  await expect(page.getByTestId('selected-token-path')).toHaveText('accent.solid');
  await expect(page.getByTestId('start-here')).toBeVisible();
  // The button opened the sheet to edit, so the keyboard lands in it, not behind it.
  const sheet = page.locator('.cinder-drawer').filter({ has: page.getByTestId('start-here') });
  await expect
    .poll(() => sheet.evaluate((element) => element.contains(document.activeElement)))
    .toBe(true);
  await changeBrandColor(page, 'oklch(0.6 0.2 30)');
  await expect(start).toHaveCount(0);
});

test('375px: the app bar keeps one row, with Undo, Redo and Import in More', async ({ page }) => {
  await openBuilder(page, PHONE);
  const bar = page.locator('header.app-bar');
  const tops = await bar.evaluate((header) =>
    [...header.querySelectorAll<HTMLElement>('button, a')]
      .filter((element) => element.getClientRects().length > 0)
      .map((element) => Math.round(element.getBoundingClientRect().top)),
  );
  expect(tops.length).toBeGreaterThan(0);
  expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(4);

  await bar.getByRole('button', { name: 'More actions' }).click();
  await expect(page.getByRole('menuitem', { name: /^Undo/ })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /^Redo/ })).toBeVisible();
  await page.getByRole('menuitem', { name: 'Import a theme' }).click();
  await expect(page.getByRole('dialog', { name: /Import/ })).toBeVisible();
});

test.describe('on a touch phone', () => {
  test.use({ viewport: PHONE, hasTouch: true, isMobile: true });

  test('opening the builder outlines nothing and leaves the preview strip at the top', async ({
    page,
  }) => {
    await openBuilder(page);
    const frame = await previewFrame(page);
    // The whole draft arriving is not an edit: on a coarse pointer it replaces the touch sizes,
    // which was outlined as a change and scrolled the strip to a form field on load.
    expect(await frame.locator('[data-theme-preview-marks]').count()).toBe(0);
    await frame.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    expect(await frame.evaluate(() => window.scrollY)).toBe(0);
  });
  test('tapping Apply leaves the on-screen keyboard closed and focus in the editor', async ({
    page,
  }) => {
    await openBuilder(page);
    await page.getByRole('button', { name: 'Edit the brand color' }).tap();
    await colorText(page).fill('#d6336c');
    await colorText(page).blur();
    await apply(page).tap();
    // From the top of the page the half-height sheet covers the line under the strip, so the
    // report sits in the sheet, under Apply.
    const report = page.locator('.cinder-drawer').getByTestId('change-report');
    await expect(report).toContainText(/Changed \d+ places/);
    await expect(report).toBeInViewport({ ratio: 1 });
    // Focus in a text field would open the keyboard over the strip and its change report.
    // Focus goes to the editor's heading, so a screen reader keeps its place.
    await expect(page.locator('#editor-heading')).toBeFocused();
  });
});

test('the preview stays at reading size and variant rows keep space between controls', async ({
  page,
}) => {
  await openBuilder(page, PHONE);
  await openPreviewSettings(page);
  const context = page.getByRole('group', { name: 'Preview context' });
  await expect(context.getByText('Motion', { exact: true })).toBeVisible();
  await expect(context.getByText('Color mode', { exact: true })).toBeVisible();
  await closePreviewSettings(page);
  const preview = page.getByTestId('theme-preview-frame');
  expect(
    await preview.evaluate(
      (element: HTMLIFrameElement) => element.getBoundingClientRect().width / element.offsetWidth,
    ),
  ).toBeCloseTo(1);
  for (const width of [320, 375, 1280]) {
    await resizeAndSettle(page, { width, height: 900 });
    await page.goto('/theme-builder/preview');
    await expect(page.locator('html')).toHaveCSS('scrollbar-gutter', 'stable');
    const actions = page.getByRole('region', { name: 'Actions' });
    await expect(actions.getByRole('button', { name: 'Primary' })).toBeVisible();
    for (const component of ['chip', 'badge', 'button']) {
      const row = actions.locator(`[data-example="${component}/variants"] .example-preview-row`);
      const { collisions, rowSizes } = await row.evaluate((element) => {
        const boxes = [...element.children].map((node) => node.getBoundingClientRect());
        const rows = new Map<number, number>();
        for (const { top } of boxes) {
          const y = Math.round(top);
          rows.set(y, (rows.get(y) ?? 0) + 1);
        }
        const collisions = boxes.flatMap((box, index) =>
          boxes
            .slice(index + 1)
            .filter(
              (next) =>
                Math.max(
                  next.left - box.right,
                  box.left - next.right,
                  next.top - box.bottom,
                  box.top - next.bottom,
                ) < 4,
            ),
        );
        return { collisions, rowSizes: [...rows.values()] };
      });
      expect(collisions, `${component} at ${width}px`).toEqual([]);
      expect(rowSizes, `${component} at ${width}px`).not.toContain(1);
    }
    const status = await actions.locator('[data-example="segmented-control/counts"]').boundingBox();
    const group = await actions.locator('[data-example="button-group/basic"]').boundingBox();
    expect(status!.y).toBeGreaterThanOrEqual(group!.y + group!.height);
    if (width <= 375) {
      const banner = page.locator('[data-example="banner/basic"] .cinder-banner');
      for (const size of ['100%', '200%']) {
        await page.evaluate((value) => (document.documentElement.style.fontSize = value), size);
        if (size === '200%') {
          for (const component of ['chip', 'badge', 'button']) {
            const variants = actions.locator(
              `[data-example="${component}/variants"] .example-preview-row`,
            );
            const edges = await variants.evaluate((element) =>
              [...element.children].map((node) => Math.round(node.getBoundingClientRect().left)),
            );
            expect(new Set(edges).size, `${component} at ${width}px and ${size}`).toBe(1);
          }
        }
        const signup = page.getByRole('button', { name: 'Sign up', exact: true });
        const archive = actions.getByRole('button', { name: 'Archive', exact: true });
        const roster = page.locator('[data-example="data-table/roster"]');
        const subject = roster.getByText('Mathematics', { exact: true });
        const pager = roster.locator('.cinder-pagination__step').last();
        for (const [name, control] of Object.entries({ signup, archive, subject, pager })) {
          await expect(control).toBeVisible();
          const fits = await control.evaluate((element) => {
            const bounds = element.getBoundingClientRect();
            const frame = element.closest('[data-example]')!.getBoundingClientRect();
            return (
              bounds.left >= frame.left - 1 &&
              bounds.right <= frame.right + 1 &&
              element.scrollWidth <= element.clientWidth + 1
            );
          });
          expect(fits, `${name} at ${width}px and ${size}`).toBe(true);
        }
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
        ).toBeLessThanOrEqual(0);
        const message = banner.locator('.cinder-banner__content');
        const lines = await message.evaluate((element) => {
          const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const time = /\d+:\d+\s+[AP]M/.exec(node.textContent ?? '');
            if (!time) continue;
            const range = new Range();
            range.setStart(node, time.index);
            range.setEnd(node, time.index + time[0].length);
            return range.getClientRects().length;
          }
          throw new Error('The maintenance time is missing.');
        });
        expect(lines, `maintenance time at ${size}`).toBe(1);
        expect(
          await message.evaluate((element) => element.scrollWidth - element.clientWidth),
        ).toBeLessThanOrEqual(1);
      }
    }
  }
});
