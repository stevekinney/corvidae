import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, type Frame, type Page } from '@playwright/test';

export type PreviewContext = {
  colorMode: 'light' | 'dark';
  motion: 'default' | 'reduced' | 'forced-reduced-motion';
};

const PREVIEW_PATH = '/theme-builder/preview';

/** Console output that must not appear: errors and warnings are defects. */
export function trackConsoleProblems(page: Page): string[] {
  const problems: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') {
      problems.push(`${message.type()}: ${message.text()}`);
    }
  });
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
  return problems;
}

/** The preview frame's document, once the frame has navigated to the preview route. */
export async function previewFrame(page: Page): Promise<Frame> {
  await expect
    .poll(() => page.frames().some((frame) => frame.url().includes(PREVIEW_PATH)))
    .toBe(true);
  return page.frames().find((frame) => frame.url().includes(PREVIEW_PATH))!;
}

/** Open the builder and wait until the preview frame acknowledged the latest revision. */
export async function openBuilder(page: Page, size?: { width: number; height: number }) {
  if (size !== undefined) await resizeAndSettle(page, size);
  await page.goto('/theme-builder');
  await expect(page.getByTestId('theme-workbench')).toBeVisible();
  // The first evaluation of the draft runs the whole validation once, which takes seconds.
  await expect(page.getByTestId('draft-ready')).toBeAttached({ timeout: 30_000 });
  await waitForPreviewApplied(page);
}

/** Wait until the preview frame acknowledged the builder's latest revision. */
export async function waitForPreviewApplied(page: Page): Promise<void> {
  await expect(page.getByTestId('preview-pane')).toHaveAttribute('data-preview-applied', 'true');
}

export type TokenCategory = 'Foundations' | 'Colors' | 'Components' | 'Source';

/** Choose a token category in the token list's segmented control. */
export async function chooseCategory(page: Page, category: TokenCategory): Promise<void> {
  await page
    .locator('#theme-builder-token-categories')
    .getByRole('radio', { name: category, exact: true })
    .click();
}

/** Choose a category, search for one token by path, and select its row. */
export async function selectToken(
  page: Page,
  category: TokenCategory,
  path: string,
): Promise<void> {
  // The search text outlives a selection, so clear the last search before switching category.
  // (Switching category under a search that matches nothing trips a product defect, reported
  // separately: revealSelected reads a list that has unmounted.)
  await page.locator('#theme-builder-token-filter').fill('');
  await chooseCategory(page, category);
  await page.locator('#theme-builder-token-filter').fill(path);
  await page.locator(`[data-token-path="${path}"]`).click();
  await expect(page.getByTestId('selected-token-path')).toHaveText(path);
}

/**
 * Open the selected token's Advanced section: a color's space, channels, authored form and
 * light and dark comparison. It stays open from token to token until closed.
 */
export async function openAdvanced(page: Page): Promise<void> {
  const trigger = page.locator('summary').filter({ hasText: /^\s*Advanced\s*$/ });
  if (!(await trigger.locator('..').evaluate((node) => node.hasAttribute('open'))))
    await trigger.click();
  await expect(trigger.locator('..')).toHaveJSProperty('open', true);
}

/** Open the theme menu in the app bar and choose one of its items. */
export async function chooseThemeMenuItem(page: Page, name: string | RegExp): Promise<void> {
  await page.getByRole('button', { name: /^Theme: / }).click();
  await page.getByRole('menuitem', { name }).click();
}

/** Open the checks drawer and return the checks panel, which mounts only while it is open. */
export async function openChecks(page: Page) {
  const trigger = page.getByTestId('open-checks');
  if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click();
  const panel = page.getByTestId('checks-panel');
  await expect(panel).toBeVisible();
  return panel;
}

/**
 * Close the checks drawer, which would otherwise cover part of the editor. It closes from its own
 * close button because on a phone the drawer covers the app bar and its Checks button.
 */
export async function closeChecks(page: Page): Promise<void> {
  const trigger = page.getByTestId('open-checks');
  if ((await trigger.getAttribute('aria-expanded')) === 'true') {
    // A side panel beside the page on a wide screen, a modal sheet on a phone.
    await page
      .getByRole('complementary', { name: 'Checks' })
      .or(page.getByRole('dialog', { name: 'Checks' }))
      .getByRole('button', { name: 'Close drawer' })
      .click();
  }
  await expect(page.getByTestId('checks-panel')).toHaveCount(0);
}

/**
 * Choose what the preview shows from its Show picker: a scene the checks use, by its title, or
 * a component, by its name. A scene and a component may share a name, so the group decides.
 */
export async function showInPreview(
  page: Page,
  label: string,
  group: 'Scenes' | 'Components' = 'Scenes',
): Promise<void> {
  await page.locator('#theme-builder-preview-show').click();
  await page.locator('#theme-builder-preview-show-search').fill(label);
  await page
    .getByRole('group', { name: group, exact: true })
    .getByRole('option', { name: label, exact: true })
    .click();
  await waitForPreviewApplied(page);
}

/** Wait for the frame's document to render the scene (the `main` stage is mounted). */
export async function waitForScene(frame: Frame): Promise<void> {
  await frame.waitForSelector('main.stage [data-example], main.stage .specimens');
}

export async function selectContext(page: Page, context: PreviewContext): Promise<void> {
  await page
    .getByRole('radiogroup', { name: 'Color mode', exact: true })
    .getByRole('radio', { name: context.colorMode === 'light' ? 'Light' : 'Dark', exact: true })
    .click();
  const motionLabels = {
    default: 'Default',
    reduced: 'Reduced',
    'forced-reduced-motion': 'Forced reduced',
  };
  // Motion is segments where they fit and a select where they do not.
  const motionLabel = motionLabels[context.motion];
  const motionSelect = page.getByRole('combobox', { name: 'Motion', exact: true });
  const motionSegment = page
    .getByRole('radiogroup', { name: 'Motion', exact: true })
    .getByRole('radio', { name: motionLabel, exact: true });
  await expect(motionSelect.or(motionSegment)).toBeVisible();
  if (await motionSelect.isVisible()) {
    await motionSelect.selectOption({ label: motionLabel });
  } else {
    await motionSegment.click();
  }
  // The runtime evaluates off the main thread, so the frame takes the new context a moment
  // after the selection. Wait for the frame itself, never assume the change is synchronous.
  const frame = await previewFrame(page);
  await expect
    .poll(() =>
      frame.evaluate(() => [
        document.documentElement.dataset['theme'],
        document.documentElement.getAttribute('data-cinder-motion'),
      ]),
    )
    .toEqual([context.colorMode, context.motion]);
}

/** A state the builder's own host would never send, posted from the builder window. */
export async function postToPreview(page: Page, message: Record<string, unknown>): Promise<void> {
  await page.evaluate((payload) => {
    const frame = document.querySelector('iframe');
    frame?.contentWindow?.postMessage(
      { protocol: 'cinder-theme-preview', version: 1, ...payload },
      window.location.origin,
    );
  }, message);
}

/** The `--cinder-*` properties set inline on the document root and body of `target`. */
export async function inlineVariables(target: Page | Frame): Promise<string[]> {
  return target.evaluate(() =>
    // A frame that is mid-navigation has no body yet.
    [document.documentElement, document.body]
      .filter((element) => element !== null)
      .flatMap((element) =>
        Array.from(element.style)
          .filter((name) => name.startsWith('--cinder-'))
          .map((name) => `${element.tagName.toLowerCase()} ${name}`),
      ),
  );
}

type ChromeSnapshot = Record<string, Record<string, string>>;

const CHROME_PROPERTIES = [
  'font-size',
  'padding-top',
  'padding-left',
  'border-top-left-radius',
  'z-index',
  'transition-duration',
  'row-gap',
  'height',
];

/** Computed styles of the builder's own chrome, which theme values must never change. */
export async function chromeSnapshot(page: Page): Promise<ChromeSnapshot> {
  return page.evaluate((properties) => {
    const selectors: Record<string, string> = {
      heading: '#theme-builder-heading',
      toolbar: '[aria-label="Theme builder toolbar"]',
      category: '#theme-builder-token-categories [role="radio"]',
      filter: '#theme-builder-token-filter',
      colorMode: '#theme-builder-color-mode',
      previewHeading: '#preview-heading',
      editor: '[data-testid="editor-slot"]',
      root: 'html',
      body: 'body',
    };
    const snapshot: Record<string, Record<string, string>> = {};
    for (const [name, selector] of Object.entries(selectors)) {
      const element = document.querySelector(selector);
      if (element === null) throw new Error(`missing chrome element ${selector}`);
      const style = getComputedStyle(element);
      const values = Object.fromEntries(
        properties.map((property) => [property, style.getPropertyValue(property)]),
      );
      values['--cinder-text-base'] = style.getPropertyValue('--cinder-text-base');
      values['--cinder-space-4'] = style.getPropertyValue('--cinder-space-4');
      snapshot[name] = values;
    }
    return snapshot;
  }, CHROME_PROPERTIES);
}

/** True when the page cannot scroll sideways: the page-level horizontal overflow check. */
export async function hasNoHorizontalOverflow(page: Page): Promise<boolean> {
  return page.evaluate(
    () =>
      document.documentElement.scrollWidth <= document.documentElement.clientWidth &&
      document.body.scrollWidth <= document.documentElement.clientWidth,
  );
}
