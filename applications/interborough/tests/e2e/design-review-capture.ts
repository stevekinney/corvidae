/**
 * Screenshots for the design review (`.agents/skills/design-review`). The responsive specification
 * and the view-states specification already open every route, on every tab, and every view in every
 * state, and wait until each page holds its content; when `INTERBOROUGH_DESIGN_REVIEW_CAPTURE` names
 * a directory (`scripts/design-review-capture.ts` sets it), they call `captureForDesignReview` at
 * that moment, before their own assertions, so a page that fails a check is still captured. In an
 * ordinary run the directory is unset and the call does nothing.
 *
 * Each capture writes the viewport as the person first sees it and, when the shell's outlet scrolls,
 * the whole page with the viewport stretched to the outlet's height. Each appends one line to
 * `manifest.jsonl` in the directory, and writes what the page measures (`design-review-geometry-probe.ts`)
 * to `geometry/<slug>.json` for the geometry audit. The suite runs one worker (`playwright.config.ts`), so the
 * appends never interleave.
 *
 * A phone has a finger, not a mouse, and Cinder sizes controls by pointer (`@media (pointer: coarse)`),
 * so a capture at a phone width turns touch emulation on for its screenshots and measurements and
 * off again before the specification's own assertions run. It also captures the page a second time
 * at 320 by 640, the smallest phone the application supports, where fixed chrome crowds the content
 * and overlays cover it first; no specification opens that size itself.
 */
import { expect, type Page } from '@playwright/test';
import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { GEOMETRY_THRESHOLDS } from '@lostgradient/testing/design-review-geometry';
import { measureGeometry } from '@lostgradient/testing/design-review-geometry-probe';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import {
  designReviewCaptureDirectory,
  designReviewColorScheme,
  viewportWitnessesJson,
} from '~/scripts/environment-configuration.ts';
import {
  E2E_FIRST_RUN_PORT,
  E2E_PLUGIN_PAGES_PORT,
  E2E_PORT,
  E2E_SHOWCASE_PORT,
} from './e2e-constants.ts';
import { test } from './fixtures.ts';

/** At or below this width a capture is of a phone, and is taken with a coarse pointer. */
const PHONE_WIDTH_MAXIMUM = GEOMETRY_THRESHOLDS.phoneWidthMaximum;

/**
 * Waits until the browser has laid out and painted a frame. It listens with a `ResizeObserver`,
 * whose first callback for an element comes in the next frame's rendering steps, after layout, and
 * never with `requestAnimationFrame`: a specification that stops the page's clock
 * (`page.clock.pauseAt`) stops its animation frames too, because the fake clock owns
 * `requestAnimationFrame`, so a wait on it never ended. Home's loading capture at 1280 timed out
 * that way once the activity bands made the page taller than its viewport and the capture took the
 * whole-page path (COR-2227). Two observations in turn, so the frame the first lands in has been
 * painted when the second lands; each is its own evaluation, so the second is never made inside
 * the first's callback, where the browser would skip it and report a ResizeObserver loop error.
 */
export async function nextFrame(page: Page): Promise<void> {
  for (let frame = 0; frame < 2; frame += 1) {
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          const observer = new ResizeObserver(() => {
            observer.disconnect();
            resolve();
          });
          observer.observe(document.documentElement);
        }),
    );
  }
}

/**
 * Temporarily enables Chromium's touch emulation for a non-touch page. Keep the existing pointer
 * mode when the test already uses touch. The override lives as long as its CDP session.
 */
async function emulateTouch(page: Page): Promise<() => Promise<void>> {
  if (await page.evaluate(() => matchMedia('(pointer: coarse)').matches)) {
    return () => Promise.resolve();
  }
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await nextFrame(page);
  return async () => {
    await session.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await session.detach();
    await nextFrame(page);
  };
}

/** Runs capture work while preserving both the capture and pointer-cleanup failures. */
export async function withPointerCleanup<T>(
  operation: () => Promise<T>,
  restorePointer: () => Promise<void>,
): Promise<T> {
  let result: T | undefined;
  let operationError: unknown;
  try {
    result = await operation();
  } catch (error) {
    operationError = error;
  }
  try {
    await restorePointer();
  } catch (cleanupError) {
    if (operationError !== undefined) {
      const aggregateError = new AggregateError(
        [operationError, cleanupError],
        'Capture and pointer cleanup failed',
        { cause: operationError },
      );
      throw aggregateError;
    }
    throw cleanupError;
  }
  if (operationError !== undefined) throw operationError;
  return result as T;
}

/** The smallest phone the application supports, which every phone-width capture is repeated at. */
const SMALL_PHONE = { width: 320, height: 640 } as const;

/**
 * The wide desktop every 1280-pixel capture is repeated at, because the owner reads the application
 * on a screen this wide and a layout that holds at 1280 can still be wrong here: a column that
 * stretches, an action stranded at the far edge, a measure that runs past ninety characters. No
 * specification has to open this size itself, as none opens 320.
 */
const WIDE_DESKTOP = { width: 1920, height: 1080 } as const;

/** The width a capture is repeated at {@link WIDE_DESKTOP} from. */
const DESKTOP_WIDTH = 1280;

/** The tallest the viewport is stretched to for a whole-page capture, so a runaway list stays readable. */
const MAXIMUM_FULL_HEIGHT = 8000;

/** What a capture shows: the route, the state its frame is in, and the tab that is open, if any. */
export interface DesignReviewCapture {
  /** The route pattern from `src/application/routes.ts`, or a variant name such as `/runs (start picker)`. */
  readonly route: string;
  /** The frame's state: `ready`, `loading`, `empty`, `error`, `forbidden`, or a named case. */
  readonly state: string;
  /** The tab open in the outlet, when the capture is of one tab of the page. */
  readonly tab?: string;
  /** The specification the capture came from, so a reader can find the seed behind it. */
  readonly source: string;
  /** Condition to re-prove after every helper viewport/remount change and immediately before pixels. */
  readonly ready?: ((page: Page) => Promise<void>) | undefined;
  /**
   * Set when the specification holds a request unanswered on purpose, so Cinder skeletons stay on
   * screen for as long as the page is open and the capture must not wait them out. A state whose
   * name says loading, pending or busy needs no flag; one named for what the page waits on does.
   */
  readonly holdsPlaceholders?: boolean | undefined;
}

/** One line of `manifest.jsonl`. */
export interface DesignReviewManifestEntry extends DesignReviewCapture {
  readonly address: string;
  /** The content the page showed: `sample-world`, `stress`, `first-run`, `plugin-pages` or `e2e-host`. */
  readonly world: string;
  readonly width: number;
  readonly height: number;
  readonly colorScheme: 'light' | 'dark';
  /** The viewport capture, relative to the capture directory. */
  readonly viewport: string;
  /** The whole-page capture, relative to the capture directory, when the outlet scrolls. */
  readonly full?: string;
  /** What the page measures, relative to the capture directory, for `scripts/design-review-geometry.ts`. */
  readonly geometry?: string;
  /** Why the page could not be measured, when the probe threw; the screenshots are still there. */
  readonly geometryError?: string;
  /** Named narrow-viewport profiles proved in this physical frame. */
  readonly witnesses?: readonly string[];
}

interface ViewportWitness {
  readonly row: string;
  readonly specification: string;
  readonly title: string;
  readonly route: string;
  readonly state: string;
  readonly world: string;
  readonly name: string;
  readonly width: number;
  readonly theme: 'light' | 'dark';
  readonly targets: readonly string[];
  readonly scrolling: 'none' | 'outlet';
}

function viewportWitnesses(): readonly ViewportWitness[] {
  // `design-review-capture.ts` writes this list from a plan `parseCaptureManifest` validated.
  return viewportWitnessesJson() as ViewportWitness[];
}

/**
 * Holds every witness that shares one frame to that frame, as the screenshot will take it. Every
 * scroll happens first, one per outlet witness, to its first target; only then is every target of
 * every witness measured. Checking each witness as it scrolled would let a later scroll push an
 * earlier, already-checked target out of the one screenshot that records them all (COR-2574).
 */
export async function proveWitnessFrame<Target>(
  witnesses: readonly {
    readonly witness: { readonly name: string; readonly scrolling: 'none' | 'outlet' };
    readonly targets: readonly { readonly target: string; readonly locator: Target }[];
  }[],
  viewportSize: { readonly width: number; readonly height: number },
  page: {
    readonly scroll: (locator: Target) => Promise<void>;
    readonly measure: (
      locator: Target,
    ) => Promise<{ x: number; y: number; width: number; height: number } | null>;
  },
): Promise<void> {
  for (const { witness, targets } of witnesses)
    if (witness.scrolling === 'outlet' && targets[0] !== undefined)
      await page.scroll(targets[0].locator);
  for (const { witness, targets } of witnesses) {
    for (const { target, locator } of targets) {
      const box = await page.measure(locator);
      if (
        box === null ||
        box.x < 0 ||
        box.y < 0 ||
        box.x + box.width > viewportSize.width ||
        box.y + box.height > viewportSize.height
      )
        throw new Error(
          `Viewport witness ${witness.name} target ${target} is outside the viewport.`,
        );
    }
  }
}

/** Playwright prefixes its grep title with the project, which TestInfo stores separately. */
export function physicalWitnessTitle(): string {
  const { project, titlePath } = test.info();
  return [project.name, ...titlePath].filter(Boolean).join(' ');
}

/**
 * Which content a page shows, from the host that served it: the sample world (the showcase host,
 * the boards' believable data), a fresh installation (the first-run host), the plugin-pages host,
 * or the main end-to-end host, which the responsive specification fills with the stress seed's
 * 300-character words and every other specification reads as it stands. A name that says only
 * `ready` never said which of them it showed.
 */
export function designReviewWorld(address: string, source: string): string {
  const port = Number(new URL(address).port);
  if (port === E2E_SHOWCASE_PORT) return 'sample-world';
  if (port === E2E_FIRST_RUN_PORT) return 'first-run';
  if (port === E2E_PLUGIN_PAGES_PORT) return 'plugin-pages';
  return port === E2E_PORT && source.startsWith('responsive') ? 'stress' : 'e2e-host';
}

/**
 * A file-name-safe slug of a capture's specification, world, route, tab, state, width and scheme.
 * The specification and the world lead, so two specifications that capture the same route in the
 * same state, or one route in two worlds, never write the same file.
 */
export function designReviewSlug(
  capture: DesignReviewCapture,
  width: number,
  colorScheme: 'light' | 'dark',
  world: string,
): string {
  const parts = [
    capture.source.replace(/\.spec\.ts$/, ''),
    world,
    capture.route,
    capture.tab ?? '',
    capture.state,
    `${width}`,
    colorScheme,
  ];
  return parts
    .filter((part) => part !== '')
    .map((part) =>
      part
        .toLowerCase()
        .replaceAll(/[^a-z0-9]+/g, '-')
        .replaceAll(/^-|-$/g, ''),
    )
    .map((part) => (part === '' ? 'root' : part))
    .join('--');
}

/**
 * Waits until every visible rendered Markdown table and code block has painted its text. Long
 * capture runs twice produced whole-page shots whose table and code frames were empty, a false
 * witness on exactly the screens a Markdown change touches. Each node is scrolled into view, so a
 * browser that defers offscreen paint renders it, given two frames, and then held to visible cell
 * text or settled, non-empty code. The outlet's scroll position is put back afterwards
 * ({@link markdownScrollBoxes}). A page with no Markdown node returns at once.
 *
 * A transcript where an approval waits (`[data-chat-arrival]`) is never scrolled: once the arrival
 * has settled, Chat takes a scroll that no placement made for the person taking the transcript,
 * and stops placing the card for good, so a screen captured after it (the same state at 320) loses
 * the card. Putting the position back afterwards cannot undo that, because the scroll is heard in
 * the frame the node is held in view for, and nor is the transcript put back. Its nodes are held to
 * the same text where they stand in the transcript's box, which the browser paints as it is on
 * screen, and the ones outside it are skipped: a transcript clips them out of every shot, and a
 * full-page shot calls this again after the page is stretched.
 */
export async function waitForMarkdownPaint(page: Page): Promise<void> {
  const nodes = page.locator('[data-cinder-markdown-node]:visible');
  const count = await nodes.count();
  if (count === 0) return;
  // No root: in the page it reads the page's own document.
  const positions = await page.evaluateHandle(markdownScrollBoxes, undefined);
  for (let index = 0; index < count; index += 1) {
    const node = nodes.nth(index);
    const place = await node.evaluate((element) => {
      const transcript = element.closest('[data-chat-arrival]');
      if (transcript === null) return 'free';
      const box = element.getBoundingClientRect();
      const view = transcript.getBoundingClientRect();
      return box.bottom > view.top && box.top < view.bottom ? 'in view' : 'clipped';
    });
    if (place === 'clipped') continue;
    if (place === 'free') await node.scrollIntoViewIfNeeded();
    await nextFrame(page);
    const kind = await node.getAttribute('data-cinder-markdown-node');
    if (kind === 'table') {
      await expect(node.locator('td').filter({ hasText: /\S/ }).first()).toBeVisible();
    } else if (kind === 'code-block') {
      const block = node.locator('.cinder-code-block');
      await expect(block).not.toHaveAttribute('data-cinder-highlight-state', 'pending');
      await expect(block.locator('pre code').first()).toHaveText(/\S/);
      await expect(block.locator('pre code').first()).toBeVisible();
    }
  }
  await positions.evaluate(restoreScrollBoxes);
  await positions.dispose();
  await nextFrame(page);
}

/** Where a box stood: its `scrollTop`. */
export interface ScrollBoxPosition {
  readonly top: number;
}

/**
 * The boxes {@link waitForMarkdownPaint} puts back, with where they stand now: the shell's outlet
 * (`main.weft-shell-outlet`), and nothing else. Every other box a node was scrolled into view in,
 * a transcript among them, stays where the wait left it, so a transcript rests on the last Markdown
 * node it showed, as the screens on `main` were captured; putting it back where the app left it
 * moved a finished run's transcript off its last reply, under the composer. A transcript where an
 * approval waits (`[data-chat-arrival]`) is never recorded, and the wait never scrolls it. Runs in
 * the page, so it names nothing outside it.
 */
export function markdownScrollBoxes(root: ParentNode = document): Map<Element, ScrollBoxPosition> {
  const boxes = new Map<Element, ScrollBoxPosition>();
  const outlet = root.querySelector('main.weft-shell-outlet');
  if (outlet !== null && outlet.closest('[data-chat-arrival]') === null) {
    boxes.set(outlet, { top: outlet.scrollTop });
  }
  return boxes;
}

/**
 * Puts every box {@link markdownScrollBoxes} recorded back where it stood. A box that has come to
 * be, or to sit inside, a transcript where an approval waits since is left alone: an older position
 * written back would be a scroll no placement made, which Chat takes for the person taking the
 * transcript. Runs in the page.
 */
export function restoreScrollBoxes(boxes: ReadonlyMap<Element, ScrollBoxPosition>): void {
  for (const [box, { top }] of boxes) {
    if (box.closest('[data-chat-arrival]') !== null) continue;
    box.scrollTop = top;
  }
}

/**
 * Whether a case that sets its own theme (`localStorage` `weft-ui-theme`, `emulateMedia`) owns its
 * design-review screens in this capture pass. A both-scheme comparison runs every specification
 * once per scheme, so a loop over `['light', 'dark']` would publish each explicitly themed screen
 * in both passes and the merge would find two producers for one file (COR-2943). The case whose
 * theme is the pass's scheme captures; the other still runs its behavioral checks. Name the state
 * without the theme: the file name already carries the scheme the page draws.
 */
export function ownsCapturePass(theme: 'light' | 'dark'): boolean {
  return theme === (designReviewColorScheme() ?? 'light');
}

/** A state that names itself a loading one holds its placeholders on purpose, so a capture of it never waits them out. */
const LOADING_STATE = /load|skelet|pending|busy/i;

/** How many frames in a row the page must lay out identically before it counts as settled. */
const SETTLED_FRAMES = 3;

/** What one look at the page found; {@link settleForCapture} compares looks frame to frame. */
interface PageLook {
  /** A hash of every element's laid-out box and scroll offsets, which transforms never move. */
  readonly layout?: number;
  /** Cinder skeleton placeholders on screen: the data a page is still waiting for. */
  readonly skeletons?: number;
  readonly fontsLoaded?: boolean;
  readonly imagesPending?: number;
}

/**
 * Waits until the page a capture is about to photograph has stopped changing. A capture used to
 * photograph the page the moment its specification's own assertions held, and an assertion that
 * the page's frame is up says nothing of the data inside it: the same revision, captured twice,
 * came out with a placeholder where the second had its table, a split pane a few pixels narrower
 * while a resize was still being laid out, and a list scrolled to a different row (COR-2952).
 * Settled means, all at once and with no clock involved: web fonts and images loaded, no Cinder
 * skeleton on screen unless the state is a loading one, and every element's box and scroll offset
 * unchanged for {@link SETTLED_FRAMES} frames in a row. The wait has no limit of its own, as no
 * wait in a specification has: a page that never settles ends at the test's deadline.
 */
export async function settleForCapture(page: Page, capture: DesignReviewCapture): Promise<void> {
  const waitsOutPlaceholders =
    capture.holdsPlaceholders !== true &&
    !LOADING_STATE.test(`${capture.state} ${capture.tab ?? ''}`);
  let previous: string | undefined;
  let steady = 0;
  for (;;) {
    const look = (await page.evaluate((): PageLook => {
      let layout = 2166136261;
      const mix = (value: number): void => {
        layout = Math.imul(layout ^ (Math.round(value) | 0), 16777619) >>> 0;
      };
      for (const element of document.body.querySelectorAll('*')) {
        if (!(element instanceof HTMLElement)) continue;
        mix(element.offsetLeft);
        mix(element.offsetTop);
        mix(element.offsetWidth);
        mix(element.offsetHeight);
        mix(element.scrollTop);
        mix(element.scrollLeft);
      }
      mix(window.scrollY);
      return {
        layout,
        skeletons: [
          ...document.querySelectorAll('.cinder-skeleton, .cinder-skeleton-group'),
        ].filter((element) => element instanceof HTMLElement && element.offsetParent !== null)
          .length,
        fontsLoaded: document.fonts.status === 'loaded',
        imagesPending: [...document.images].filter((image) => !image.complete).length,
      };
    })) as PageLook | undefined;
    const waiting =
      look?.fontsLoaded === false ||
      (look?.imagesPending ?? 0) > 0 ||
      (waitsOutPlaceholders && (look?.skeletons ?? 0) > 0);
    const signature = JSON.stringify(look);
    steady = !waiting && signature === previous ? steady + 1 : 0;
    previous = signature;
    if (steady >= SETTLED_FRAMES - 1) return;
    await nextFrame(page);
  }
}

/** Screenshots the page for the design review when a capture directory is set; otherwise nothing. */
export async function captureForDesignReview(
  page: Page,
  capture: DesignReviewCapture,
): Promise<void> {
  const directory = designReviewCaptureDirectory();
  if (directory === undefined) return;
  const viewportSize = page.viewportSize();
  if (viewportSize === null) throw new Error('A design-review capture needs a fixed viewport.');
  if (viewportSize.width > PHONE_WIDTH_MAXIMUM) {
    await capture.ready?.(page);
    await captureViewport(page, capture, directory, viewportSize, 'asked');
    if (viewportSize.width === DESKTOP_WIDTH) {
      await resizeAndSettle(page, WIDE_DESKTOP);
      await nextFrame(page);
      await capture.ready?.(page);
      await captureViewport(page, capture, directory, WIDE_DESKTOP, 'repeated');
      await resizeAndSettle(page, viewportSize);
      await nextFrame(page);
      await capture.ready?.(page);
    }
    return;
  }
  const restorePointer = await emulateTouch(page);
  await withPointerCleanup(async () => {
    await capture.ready?.(page);
    await captureViewport(page, capture, directory, viewportSize, 'asked');
    if (viewportSize.width !== SMALL_PHONE.width) {
      await resizeAndSettle(page, SMALL_PHONE);
      await nextFrame(page);
      await capture.ready?.(page);
      await captureViewport(page, capture, directory, SMALL_PHONE, 'repeated');
      await resizeAndSettle(page, viewportSize);
      await nextFrame(page);
      await capture.ready?.(page);
    }
  }, restorePointer);
}

/** The phone a state held only at a desktop width is captured at as well, with 320 by 640 after it. */
export const DESIGN_REVIEW_PHONE = { width: 375, height: 812 } as const;

/** The review widths for a state whose responsive menu treatment needs an explicit witness. */
const MENU_CAPTURE_VIEWPORTS = [
  { width: 1280, height: 900 },
  { width: 768, height: 900 },
  DESIGN_REVIEW_PHONE,
] as const;

/**
 * Captures one already-open menu at the standard desktop, tablet and phone widths. The ordinary
 * suite keeps its one interaction; only a design-review capture changes the viewport, while
 * {@link captureForDesignReview} derives 1920 from 1280 and 320 from the phone width.
 */
export async function captureOpenMenuForDesignReview(
  page: Page,
  capture: DesignReviewCapture,
): Promise<void> {
  if (designReviewCaptureDirectory() === undefined) return;
  const original = page.viewportSize();
  if (original === null) throw new Error('A design-review capture needs a fixed viewport.');
  try {
    for (const viewport of MENU_CAPTURE_VIEWPORTS) {
      await resizeAndSettle(page, viewport);
      await nextFrame(page);
      await captureForDesignReview(page, capture);
    }
  } finally {
    await resizeAndSettle(page, original);
    await nextFrame(page);
    await capture.ready?.(page);
  }
}

/**
 * Captures a state at the width the page is at and then at a phone (375, and so 320 as well), for a
 * state a specification holds only at a desktop width (COR-2489: Home's loading, still-loading,
 * one-card-fails, nothing-waiting and something-needs-you states were recorded only at 1280). The
 * viewport is put back after, so the specification's own assertions run at the width they expect.
 * In an ordinary run it does nothing and leaves the viewport alone.
 */
export async function captureForDesignReviewWithPhone(
  page: Page,
  capture: DesignReviewCapture,
): Promise<void> {
  if (designReviewCaptureDirectory() === undefined) return;
  await captureForDesignReview(page, capture);
  const viewportSize = page.viewportSize();
  if (viewportSize === null || viewportSize.width <= PHONE_WIDTH_MAXIMUM) return;
  await resizeAndSettle(page, DESIGN_REVIEW_PHONE);
  await nextFrame(page);
  try {
    await captureForDesignReview(page, capture);
  } finally {
    await resizeAndSettle(page, viewportSize);
    await nextFrame(page);
    await capture.ready?.(page);
  }
}

/**
 * The scheme a page draws: the application's own choice on `<html data-theme>` when it has made
 * one, else the system's. `fallback` (the run's scheme) answers when nothing could be read.
 */
export function drawnColorScheme(
  read: { readonly dataTheme: string | null; readonly prefersDark: boolean } | undefined,
  fallback: 'light' | 'dark',
): 'light' | 'dark' {
  if (read === undefined) return fallback;
  if (read.dataTheme === 'light' || read.dataTheme === 'dark') return read.dataTheme;
  return read.prefersDark ? 'dark' : 'light';
}

/**
 * The files this process has written, by directory and slug, and whether the specification asked
 * for the size or the helper repeated it (320 and 1920). A repeat of a screen the specification
 * took itself, or the specification taking a screen the helper repeated, is the same screen and
 * writes nothing twice; two screens the specification asked for under one name are an error,
 * because the second would overwrite the first and the review would read one of them as both.
 */
const written = new Map<string, 'asked' | 'repeated'>();

/** Screenshots and measures the page at the size it is at, and appends its line to the manifest. */
async function captureViewport(
  page: Page,
  capture: DesignReviewCapture,
  directory: string,
  viewportSize: { readonly width: number; readonly height: number },
  origin: 'asked' | 'repeated',
): Promise<void> {
  // What the page draws, so a specification that sets its own scheme names its screens by it.
  const colorScheme = drawnColorScheme(
    await page
      .evaluate(() => ({
        dataTheme: document.documentElement.getAttribute('data-theme'),
        prefersDark: matchMedia('(prefers-color-scheme: dark)').matches,
      }))
      .catch(() => undefined),
    designReviewColorScheme() ?? 'light',
  );
  const world = designReviewWorld(page.url(), capture.source);
  const slug = designReviewSlug(capture, viewportSize.width, colorScheme, world);
  const key = `${directory}\0${slug}`;
  const earlier = written.get(key);
  if (earlier !== undefined) {
    if (earlier === 'repeated' || origin === 'repeated') return;
    throw new Error(
      `Two design-review captures resolve to ${slug}: give the second a state or a tab of its own.`,
    );
  }
  written.set(key, origin);
  await mkdir(join(directory, 'screens'), { recursive: true });

  await capture.ready?.(page);
  await waitForMarkdownPaint(page);
  await settleForCapture(page, capture);

  const configuredWitnesses = viewportWitnesses();
  const title = configuredWitnesses.length === 0 ? undefined : physicalWitnessTitle();
  const file = configuredWitnesses.length === 0 ? undefined : test.info().file;
  const matchingWitnesses = configuredWitnesses.filter(
    (witness) =>
      file?.endsWith(witness.specification) &&
      witness.specification.endsWith(`/${capture.source}`) &&
      witness.title === title &&
      witness.route === capture.route &&
      witness.state === capture.state &&
      witness.world === world &&
      witness.width === viewportSize.width &&
      witness.theme === colorScheme,
  );
  const witnessTargets = matchingWitnesses.map((witness) => ({
    witness,
    targets: witness.targets.map((target) => {
      // The row names a role and its exact accessible name as text; neither is ever evaluated.
      const role = /^role:(?<kind>[a-z-]+):(?<name>.+)$/.exec(target)?.groups;
      const locator =
        role?.['kind'] === undefined || role['name'] === undefined
          ? page.getByTestId(target)
          : page.getByRole(role['kind'] as Parameters<Page['getByRole']>[0], {
              name: role['name'],
              exact: true,
            });
      return { target, locator };
    }),
  }));
  await proveWitnessFrame(witnessTargets, viewportSize, {
    scroll: (locator) => locator.scrollIntoViewIfNeeded(),
    measure: async (locator) => {
      await expect(locator).toHaveCount(1);
      return locator.boundingBox();
    },
  });

  const viewport = `screens/${slug}.png`;
  await page.screenshot({
    path: join(directory, viewport),
    animations: 'disabled',
    caret: 'hide',
  });

  // Measured after the screenshot, so a probe that throws costs the measurement and not the capture.
  let geometry: string | undefined;
  let geometryError: string | undefined;
  try {
    const facts = await measureGeometry(page);
    await mkdir(join(directory, 'geometry'), { recursive: true });
    geometry = `geometry/${slug}.json`;
    await writeFile(join(directory, geometry), `${JSON.stringify(facts)}\n`);
  } catch (error) {
    geometry = undefined;
    geometryError = error instanceof Error ? error.message : String(error);
  }

  // The shell clips the document, so the outlet is what scrolls: stretch the viewport to hold it.
  const overflow = await page
    .locator('main.weft-shell-outlet')
    .evaluate((outlet) => outlet.scrollHeight - outlet.clientHeight);
  let full: string | undefined;
  if (overflow > 0) {
    full = `screens/${slug}.full.png`;
    const height = Math.min(viewportSize.height + overflow, MAXIMUM_FULL_HEIGHT);
    await resizeAndSettle(page, { width: viewportSize.width, height });
    await capture.ready?.(page);
    await waitForMarkdownPaint(page);
    await settleForCapture(page, capture);
    await page.screenshot({ path: join(directory, full), animations: 'disabled', caret: 'hide' });
    await resizeAndSettle(page, viewportSize);
    await nextFrame(page);
    await capture.ready?.(page);
  }

  const { holdsPlaceholders: _holdsPlaceholders, ...recorded } = capture;
  const entry: DesignReviewManifestEntry = {
    ...recorded,
    address: new URL(page.url()).pathname + new URL(page.url()).search,
    world,
    width: viewportSize.width,
    height: viewportSize.height,
    colorScheme,
    viewport,
    ...(matchingWitnesses.length === 0
      ? {}
      : { witnesses: matchingWitnesses.map(({ row, name }) => `${row}:${name}`) }),
    ...(full === undefined ? {} : { full }),
    ...(geometry === undefined ? {} : { geometry }),
    ...(geometryError === undefined ? {} : { geometryError }),
  };
  await appendFile(join(directory, 'manifest.jsonl'), `${JSON.stringify(entry)}\n`);
  // Which case took this frame, kept out of the manifest, whose fields a comparison holds equal
  // between two revisions. A resumed capture reuses a finished case's frames (COR-3015).
  const running = runningCaseId();
  if (running !== undefined)
    await appendFile(
      join(directory, 'case-captures.jsonl'),
      `${JSON.stringify({ id: running, scheme: colorScheme, viewport })}\n`,
    );
}

/** The identity of the case taking a frame, or none when no Playwright test is running. */
function runningCaseId(): string | undefined {
  try {
    const id = test.info().testId;
    return id.trim() === '' ? undefined : id;
  } catch {
    return undefined;
  }
}
