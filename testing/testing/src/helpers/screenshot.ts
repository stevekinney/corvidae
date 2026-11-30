import { type Locator, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { dirname, resolve as resolvePath } from 'node:path';
import { environmentConfiguration } from '../environment-configuration.ts';
import type { MaskRule } from '../visual-fixtures.ts';
import { screenshotPath, type ArtifactKey } from './artifact-path.ts';
import { parseComponentFilter, parseComponentScopeValue } from './component-filter.ts';
import { loadManifest } from './manifest.ts';

// ---------------------------------------------------------------------------
// Visual diff mode
// ---------------------------------------------------------------------------

/** The operating modes for fixture screenshots. */
export type VisualDiffMode = 'off' | 'capture';

const VALID_MODES: ReadonlySet<VisualDiffMode> = new Set<VisualDiffMode>([
  'off',
  'capture',
]);

/** Type guard narrowing an arbitrary string to a {@link VisualDiffMode}. */
function isVisualDiffMode(value: string): value is VisualDiffMode {
  return (VALID_MODES as ReadonlySet<string>).has(value);
}

/**
 * Reads `CINDER_VISUAL_DIFF` from the environment and returns the resolved mode.
 * Invalid or unset values fall back to `'off'` with a one-time console warning.
 */
export function resolveVisualDiffMode(): VisualDiffMode {
  const raw = environmentConfiguration().cinderVisualDiff;

  if (raw === undefined || raw === '') {
    return 'off';
  }

  if (isVisualDiffMode(raw)) {
    return raw;
  }

  process.emitWarning(
    `[cinder/testing] CINDER_VISUAL_DIFF="${raw}" is not a valid mode (off | capture). Falling back to 'off'.`,
  );
  return 'off';
}

// ---------------------------------------------------------------------------
// Screenshot capture options
// ---------------------------------------------------------------------------

/** Options for {@link captureScreenshot}. */
export type CaptureScreenshotOptions = {
  /** Mask rules from the fixture file for capture and pixel comparison. */
  masks?: MaskRule[];
};

// ---------------------------------------------------------------------------
// Animation suppression
// ---------------------------------------------------------------------------

const ANIMATION_KILL_CSS = `
  *, *::before, *::after {
    animation: none !important;
    transition: none !important;
    caret-color: transparent !important;
  }
`;

async function waitForStableLayout(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
  });
}

/** Returns whether a screenshot path belongs to the requested component scope. */
export function isScreenshotInComponentScope(
  slug: string,
  rawComponentScope = environmentConfiguration().cinderTestComponents,
  knownSlugs?: ReadonlySet<string>,
): boolean {
  if (parseComponentScopeValue(rawComponentScope).length === 0) return true;

  const manifestSlugs = knownSlugs ?? manifestSlugSet();
  const scope = parseComponentFilter(rawComponentScope, manifestSlugs);
  return scope === null || scope.has(slug);
}

let cachedManifestSlugSet: ReadonlySet<string> | undefined;

function manifestSlugSet(): ReadonlySet<string> {
  cachedManifestSlugSet ??= new Set(loadManifest().map((component) => component.slug));
  return cachedManifestSlugSet;
}

// ---------------------------------------------------------------------------
// Mask helper
// ---------------------------------------------------------------------------

/** Converts a list of MaskRule entries to Playwright Locators for the given page. */
function masksToLocators(page: Page, masks: MaskRule[]): Locator[] {
  // page.getByTestId() is safe against CSS selector injection — never interpolate
  // testId values directly into a CSS selector string.
  return masks.map((rule) => page.getByTestId(rule.testId));
}

function screenshotName(key: ArtifactKey): [string, string] {
  return [key.slug, `${key.theme}-${key.viewport}-${key.fixture}.png`];
}

function captureOptions(
  page: Page,
  options: CaptureScreenshotOptions | undefined,
): Parameters<Page['screenshot']>[0] {
  const capture: Parameters<Page['screenshot']>[0] = {
    fullPage: false,
    scale: 'css',
    animations: 'disabled',
    caret: 'hide',
  };

  if (options?.masks !== undefined && options.masks.length > 0) {
    capture.mask = masksToLocators(page, options.masks);
  }

  return capture;
}

// ---------------------------------------------------------------------------
// Main export
// ---------------------------------------------------------------------------

/**
 * Captures a screenshot of the current page state, choosing the appropriate
 * strategy based on the `CINDER_VISUAL_DIFF` environment variable.
 *
 * - `'off'` (default): writes a PNG to `screenshots/<slug>/` for manual review.
 *   No pixel comparison is performed.
 * - `'capture'`: writes a PNG under `CINDER_VISUAL_CAPTURE_DIRECTORY` using the
 *   capture's relative filename. No baseline lookup or comparison is performed.
 *
 * The ANIMATION_KILL_CSS preamble and `document.fonts.ready` wait are applied
 * in all modes to ensure deterministic rendering before capture.
 */
export async function captureScreenshot(
  page: Page,
  key: ArtifactKey,
  options?: CaptureScreenshotOptions,
): Promise<void> {
  if (!isScreenshotInComponentScope(key.slug)) {
    return;
  }

  await page.addStyleTag({ content: ANIMATION_KILL_CSS });
  // Use string form to avoid a TypeScript dom-lib dependency; runs in browser context.
  await page.evaluate('document.fonts.ready');
  // The fixture has already waited for `#app > *`, but components using
  // ResizeObserver (such as virtualized DataGrid) settle their measured layout
  // on a subsequent animation frame. Two frames let observer-driven writes
  // commit before the screenshot without introducing an arbitrary timeout.
  await waitForStableLayout(page);

  const mode = resolveVisualDiffMode();

  if (mode === 'capture') {
    const directory = environmentConfiguration().cinderVisualCaptureDirectory;
    if (directory === undefined || directory === '') {
      throw new Error(
        'CINDER_VISUAL_CAPTURE_DIRECTORY is required when CINDER_VISUAL_DIFF=capture.',
      );
    }

    const path = resolvePath(directory, ...screenshotName(key));
    await mkdir(dirname(path), { recursive: true });
    await page.screenshot({ ...captureOptions(page, options), path });
    return;
  }

  await captureOffMode(page, key);
}

// ---------------------------------------------------------------------------
// Mode implementations
// ---------------------------------------------------------------------------

async function captureOffMode(page: Page, key: ArtifactKey): Promise<void> {
  const path = screenshotPath(key);
  await mkdir(dirname(path), { recursive: true });
  await page.screenshot({
    path,
    fullPage: false,
    animations: 'disabled',
    caret: 'hide',
  });
}
