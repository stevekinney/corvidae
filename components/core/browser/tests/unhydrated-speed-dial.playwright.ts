/// <reference lib="dom" />
/**
 * COR-3686: `SpeedDial` serves its actions in a native popover its trigger opens.
 * `server-rendered/unhydrated-speed-dial.svelte` is served with every script removed, once with
 * JavaScript off and once with it on, so nothing that only works with scripting disabled can pass.
 * The other half hydrates that same page, after a person has already acted on it.
 */

import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

import { buildBrowser } from '@lostgradient/testing';
import { FIXTURE_ORIGIN } from '@lostgradient/testing/browser/fixture-port';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  openServerRenderedPage,
  renderServerPage,
  type ServerRenderedPage,
  type ServerRenderedTheme,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';
import { allComponentStyles } from '../../../examples/browser/fixture-support/scripts/unhydrated-contract.ts';

const SOURCE = new URL('./server-rendered/unhydrated-speed-dial.svelte', import.meta.url).pathname;
const PATH = '/server-rendered/unhydrated-speed-dial';
const IMAGES =
  'components/examples/browser/fixture-support/test-results/fixture-screenshots/unhydrated-speed-dial';
const PHONE_WIDTH = 320;
const DESKTOP_WIDTH = 1280;

const DIRECTIONS = ['up', 'down', 'left', 'right'] as const;
type Direction = (typeof DIRECTIONS)[number];
const SCENARIOS = ['directions', 'corners', 'open', 'long', 'five'] as const;
type Scenario = (typeof SCENARIOS)[number];

const renderedBy = new Map<Scenario, ServerRenderedPage>();
let styles: string;
/** The client build of `hydrate-unhydrated-speed-dial.ts`. */
let scripts: { path: string; body: Buffer }[] = [];

async function buildHydration() {
  const directory = await mkdtemp(join(tmpdir(), 'cinder-hydrate-speed-dial-'));
  try {
    const entry = new URL('./server-rendered/hydrate-unhydrated-speed-dial.ts', import.meta.url)
      .pathname;
    const result = await buildBrowser({
      entrypoints: [entry],
      outdir: directory,
      development: true,
    });
    return await Promise.all(
      result.outputs
        .filter((output) => output.path.endsWith('.js'))
        .map(async (output) => ({
          path: output.path,
          body: Buffer.from(await output.arrayBuffer()),
        })),
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test.beforeAll(async () => {
  [styles, scripts] = await Promise.all([allComponentStyles(), buildHydration()]);
  for (const scenario of SCENARIOS) {
    renderedBy.set(scenario, await renderServerPage(SOURCE, { scenario }));
  }
});

/** `textSize` is the root's, in the served page: nothing can be added to a page with no script. */
type OpenOptions = { theme?: ServerRenderedTheme; scenario?: Scenario; textSize?: string };

async function open(page: Page, options: OpenOptions = {}): Promise<void> {
  // The boxes of the actions are only comparable once they have arrived.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const served = renderedBy.get(options.scenario ?? 'directions')!;
  await openServerRenderedPage(
    page,
    {
      ...served,
      document: (theme) =>
        served
          .document(theme)
          .replace(
            '</head>',
            () =>
              `<style>${styles}${options.textSize ? `html { font-size: ${options.textSize} }` : ''}</style></head>`,
          ),
    },
    { path: PATH, ...(options.theme ? { theme: options.theme } : {}) },
  );
}

const dial = (page: Page, name: string) => page.getByRole('group', { name, exact: true });
const trigger = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const actions = (page: Page, name: string) =>
  dial(page, name).locator('.cinder-speed-dial__actions');
const action = (page: Page, name: string, label: string) =>
  actions(page, name).getByRole('button', { name: label, exact: true });
const isShowing = (element: Locator) => element.evaluate((node) => node.matches(':popover-open'));

type Box = { x: number; y: number; width: number; height: number };

async function box(locator: Locator): Promise<Box> {
  const bounds = await locator.boundingBox();
  if (!bounds) throw new Error('Expected a drawn box');
  return bounds;
}

/** The smallest box around every circle and label of an open dial: its own box takes no press. */
async function drawnBox(page: Page, name: string): Promise<Box> {
  return actions(page, name).evaluate((panel) => {
    const parts = [...panel.querySelectorAll('.cinder-speed-dial-action > *')].map((part) =>
      part.getBoundingClientRect(),
    );
    const x = Math.min(...parts.map((part) => part.left));
    const y = Math.min(...parts.map((part) => part.top));
    return {
      x,
      y,
      width: Math.max(...parts.map((part) => part.right)) - x,
      height: Math.max(...parts.map((part) => part.bottom)) - y,
    };
  });
}

/** How far the two boxes are apart on each axis; 0 on both means they overlap. */
function apart(first: Box, second: Box): [number, number] {
  return [
    Math.max(0, first.x - (second.x + second.width), second.x - (first.x + first.width)),
    Math.max(0, first.y - (second.y + second.height), second.y - (first.y + first.height)),
  ];
}

/**
 * How far a corner's column may stand from its trigger: shifted to stay on screen, it keeps its
 * empty label column beside the trigger. The scripted one stands this far in the same corners.
 */
const CORNER_REACH = 33;

/** The open actions sit next to the trigger, off it, and inside the viewport. */
async function expectBeside(page: Page, name: string, reach = 24): Promise<void> {
  const viewport = page.viewportSize()!;
  const button = await box(trigger(page, name));
  const drawn = await drawnBox(page, name);
  const [across, down] = apart(drawn, button);
  expect(across + down, `${name} covers its trigger`).toBeGreaterThan(0);
  expect(Math.max(across, down), `${name} is away from its trigger`).toBeLessThanOrEqual(reach);
  expect(drawn.x, `${name} left`).toBeGreaterThanOrEqual(-0.5);
  expect(drawn.y, `${name} top`).toBeGreaterThanOrEqual(-0.5);
  expect(drawn.x + drawn.width, `${name} right`).toBeLessThanOrEqual(viewport.width + 0.5);
  expect(drawn.y + drawn.height, `${name} bottom`).toBeLessThanOrEqual(viewport.height + 0.5);
}

/** How far a circle sticks out of the list that clips it, read once. */
async function cutOff(button: Locator): Promise<number> {
  return button.evaluate((element) => {
    const circle = element.getBoundingClientRect();
    const list = element.closest('[popover]')!.getBoundingClientRect();
    return Math.max(list.top - circle.top, circle.bottom - list.bottom);
  });
}

/** Puts a dial in the middle of the screen, so its requested side has what room the width gives. */
async function center(page: Page, name: string): Promise<void> {
  await trigger(page, name).evaluate((button) => button.scrollIntoView({ block: 'center' }));
}

for (const javaScriptEnabled of [false, true]) {
  test.describe(`unhydrated, JavaScript ${javaScriptEnabled ? 'on' : 'off'}`, () => {
    test.use({ javaScriptEnabled });

    for (const direction of DIRECTIONS) {
      for (const gesture of ['pointer', 'Enter', 'Space'] as const) {
        test(`${direction} opens by ${gesture}, neither inert nor transparent`, async ({
          page,
        }) => {
          await open(page);
          await expect(actions(page, direction)).toBeHidden();
          if (gesture === 'pointer') await trigger(page, direction).click();
          else {
            await trigger(page, direction).focus();
            await page.keyboard.press(gesture);
          }
          await expect(actions(page, direction)).toBeVisible();
          await expect(actions(page, direction)).not.toHaveAttribute('inert');
          await expect(actions(page, direction)).not.toHaveAttribute('aria-hidden');
          await expect(action(page, direction, 'Create')).toBeVisible();
          for (const part of await actions(page, direction)
            .locator('.cinder-speed-dial-action')
            .all()) {
            await expect(part).toHaveCSS('opacity', '1');
          }
        });
      }

      test(`${direction} reaches every enabled action with Tab and closes with Escape`, async ({
        page,
      }) => {
        await open(page);
        await trigger(page, direction).focus();
        await page.keyboard.press('Enter');
        for (const label of ['Create', 'Share']) {
          await page.keyboard.press('Tab');
          await expect(action(page, direction, label)).toBeFocused();
        }
        await page.keyboard.press('Escape');
        await expect(actions(page, direction)).toBeHidden();
        await expect(trigger(page, direction)).toBeFocused();
      });

      test(`${direction} closes on its trigger and on a click outside`, async ({ page }) => {
        await open(page);
        await trigger(page, direction).click();
        await expect(actions(page, direction)).toBeVisible();
        await trigger(page, direction).click();
        await expect(actions(page, direction)).toBeHidden();
        await trigger(page, direction).click();
        await expect(actions(page, direction)).toBeVisible();
        await page.mouse.click(2, 2);
        await expect(actions(page, direction)).toBeHidden();
      });
    }

    test('a served trigger says nothing about whether its actions are open', async ({ page }) => {
      await open(page);
      for (const direction of DIRECTIONS) {
        await expect(trigger(page, direction)).not.toHaveAttribute('aria-expanded');
        await expect(trigger(page, direction)).toHaveAttribute(
          'popovertarget',
          (await actions(page, direction).getAttribute('id'))!,
        );
      }
    });

    test('one that starts open is served closed, and its trigger opens it', async ({ page }) => {
      await open(page, { scenario: 'open' });
      await expect(actions(page, 'Started open')).toBeHidden();
      await trigger(page, 'Started open').click();
      await expect(action(page, 'Started open', 'Create')).toBeVisible();
    });

    test('where anchor positioning is missing, the actions open on screen', async ({ page }) => {
      // Every stylesheet's anchor query is answered as a browser without it would answer.
      const withoutAnchoring = (css: string) =>
        css.replaceAll(/anchor-name:\s*--x/gu, 'cinder-no-anchor:--x');
      await page.route('**/*.css', async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, body: withoutAnchoring(await response.text()) });
      });
      const served = renderedBy.get('directions')!;
      await openServerRenderedPage(
        page,
        {
          ...served,
          document: () =>
            served
              .document()
              .replace('</head>', () => `<style>${withoutAnchoring(styles)}</style></head>`),
        },
        { path: PATH },
      );
      const viewport = page.viewportSize()!;
      for (const direction of DIRECTIONS) {
        await trigger(page, direction).click();
        const panel = await box(actions(page, direction));
        expect(Math.abs(panel.x + panel.width / 2 - viewport.width / 2)).toBeLessThanOrEqual(2);
        expect(Math.abs(panel.y + panel.height / 2 - viewport.height / 2)).toBeLessThanOrEqual(2);
        await page.keyboard.press('Escape');
        await expect(actions(page, direction)).toBeHidden();
      }
    });

    test('a press on the glyph in the trigger, then Tab, reaches each action', async ({ page }) => {
      await open(page);
      for (const direction of DIRECTIONS) {
        await center(page, direction);
        const glyph = await box(trigger(page, direction).getByText('+'));
        await page.mouse.click(glyph.x + glyph.width / 2, glyph.y + glyph.height / 2);
        await expect(actions(page, direction)).toBeVisible();
        for (const label of ['Create', 'Share']) {
          await page.keyboard.press('Tab');
          await expect(action(page, direction, label)).toBeFocused();
        }
        await page.keyboard.press('Escape');
        await expect(actions(page, direction)).toBeHidden();
      }
    });

    test('a press reaches each circle and label of an open dial', async ({ page }) => {
      await open(page);
      await center(page, 'up');
      await trigger(page, 'up').click();
      for (const part of await actions(page, 'up').locator('.cinder-speed-dial-action > *').all()) {
        const taken = await part.evaluate((element) => {
          const bounds = element.getBoundingClientRect();
          const hit = document.elementFromPoint(
            bounds.x + bounds.width / 2,
            bounds.y + bounds.height / 2,
          );
          return element.contains(hit);
        });
        expect(taken).toBe(true);
      }
    });

    for (const width of [PHONE_WIDTH, 390]) {
      test.describe(`a sideways dial at ${width}px`, () => {
        test.use({ viewport: { width, height: 800 } });

        test('is a column next to its trigger', async ({ page }) => {
          await open(page);
          for (const direction of ['left', 'right'] as const) {
            await center(page, direction);
            await trigger(page, direction).click();
            const circles = [];
            for (const label of ['Create', 'Archive', 'Share']) {
              circles.push(await box(action(page, direction, label)));
            }
            expect(new Set(circles.map((circle) => Math.round(circle.x))).size).toBe(1);
            await expectBeside(page, direction);
            await page.keyboard.press('Escape');
            await expect(actions(page, direction)).toBeHidden();
          }
        });
      });
    }

    test.describe('a long dial on a short phone', () => {
      test.use({ viewport: { width: PHONE_WIDTH, height: 568 } });

      for (const direction of ['down', 'left', 'right'] as const) {
        test(`${direction} shows each action Tabbed to whole`, async ({ page }) => {
          const name = `long-${direction}`;
          await open(page, { scenario: 'long' });
          await trigger(page, name).focus();
          await page.keyboard.press('Enter');
          for (const label of ['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight']) {
            await page.keyboard.press('Tab');
            await expect(action(page, name, label)).toBeFocused();
            expect(await cutOff(action(page, name, label)), `${label} is cut off`).toBeLessThan(1);
          }
        });
      }
    });

    test.describe('a long dial on a phone on its side', () => {
      test.use({ viewport: { width: 640, height: 360 } });

      for (const direction of ['left', 'right'] as const) {
        test(`${direction} opens at its first action`, async ({ page }) => {
          const name = `long-${direction}`;
          await open(page, { scenario: 'five' });
          await trigger(page, name).click();
          await expect(actions(page, name)).toBeVisible();
          expect(await cutOff(action(page, name, 'One'))).toBeLessThan(1);
        });
      }
    });

    test.describe('a short list on a phone on its side', () => {
      test.use({ viewport: { width: 640, height: 360 } });

      for (const textSize of ['100%', '150%', '200%']) {
        for (const direction of DIRECTIONS) {
          test(`${direction} at ${textSize} text shows each action Tabbed to whole`, async ({
            page,
          }) => {
            const name = `long-${direction}`;
            await open(page, { scenario: 'five', textSize });
            await trigger(page, name).focus();
            await page.keyboard.press('Enter');
            for (const label of ['One', 'Two', 'Three', 'Four', 'Five']) {
              await page.keyboard.press('Tab');
              await expect(action(page, name, label)).toBeFocused();
              expect(await cutOff(action(page, name, label)), `${label} is cut off`).toBeLessThan(
                1,
              );
            }
          });
        }
      }
    });

    test.describe('with text at twice its size, at 320px', () => {
      test.use({ viewport: { width: PHONE_WIDTH, height: 700 } });

      test('every direction shows every action, its label in words', async ({ page }) => {
        await open(page, { textSize: '200%' });
        for (const direction of DIRECTIONS) {
          await center(page, direction);
          await trigger(page, direction).click();
          const hidden = await actions(page, direction).evaluate(
            (panel) => panel.scrollHeight - panel.clientHeight,
          );
          expect(hidden, `${direction} hides an action`).toBeLessThanOrEqual(0);
          const lines = await actions(page, direction)
            .locator('.cinder-speed-dial-action__label')
            .evaluateAll((labels) =>
              labels.map((label) => {
                const range = document.createRange();
                range.selectNodeContents(label);
                return new Set([...range.getClientRects()].map((part) => Math.round(part.top)))
                  .size;
              }),
            );
          expect(lines, `${direction} breaks a word`).toEqual([1, 1, 1]);
          const drawn = await drawnBox(page, direction);
          expect(drawn.x).toBeGreaterThanOrEqual(-0.5);
          expect(drawn.x + drawn.width).toBeLessThanOrEqual(PHONE_WIDTH + 0.5);
          await page.keyboard.press('Escape');
          await expect(actions(page, direction)).toBeHidden();
        }
      });
    });

    test.describe('right to left', () => {
      // A width where a left or right dial is a column.
      test.use({ viewport: { width: 390, height: 800 } });

      test('a sideways dial stays against its trigger', async ({ page }) => {
        await open(page);
        await page.evaluate(() => (document.documentElement.dir = 'rtl'));
        for (const direction of ['left', 'right'] as const) {
          await center(page, direction);
          await trigger(page, direction).click();
          await expect(actions(page, direction)).toBeVisible();
          await expectBeside(page, direction);
          await page.keyboard.press('Escape');
          await expect(actions(page, direction)).toBeHidden();
        }
      });
    });

    for (const width of [PHONE_WIDTH, DESKTOP_WIDTH]) {
      // The viewport is set before the page exists: with JavaScript off, Firefox draws no frame a
      // settling resize could wait for.
      test.describe(`at ${width}px`, () => {
        test.use({ viewport: { width, height: 800 } });

        test('each opens beside its trigger, inside the viewport', async ({ page }) => {
          await open(page);
          for (const direction of DIRECTIONS) {
            await center(page, direction);
            await trigger(page, direction).click();
            await expect(actions(page, direction)).toBeVisible();
            await expectBeside(page, direction);
            if (width === DESKTOP_WIDTH) {
              // With room, the side asked for. A row with too little room there takes the other
              // side, as the script's does, and stays a row.
              const button = await box(trigger(page, direction));
              let side = direction;
              if (direction === 'left' || direction === 'right') {
                const row = await box(actions(page, direction));
                const room = direction === 'left' ? button.x : width - button.x - button.width;
                if (row.width + 8 > room) side = direction === 'left' ? 'right' : 'left';
                expect(row.height, `${direction} is not a row`).toBeLessThan(2 * button.height);
              }
              const drawn = await drawnBox(page, direction);
              const past: Record<Direction, boolean> = {
                up: drawn.y + drawn.height <= button.y,
                down: drawn.y >= button.y + button.height,
                left: drawn.x + drawn.width <= button.x,
                right: drawn.x >= button.x + button.width,
              };
              expect(past[side], `${direction} did not open to the ${side}`).toBe(true);
              if (direction === 'up' || direction === 'down') {
                // The circles stand on the trigger's own axis.
                const circle = await box(action(page, direction, 'Create'));
                const axis = button.x + button.width / 2;
                expect(Math.abs(circle.x + circle.width / 2 - axis)).toBeLessThanOrEqual(2);
              }
            }
            await page.keyboard.press('Escape');
            await expect(actions(page, direction)).toBeHidden();
          }
          expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
        });

        test('from every corner and the middle, inside the viewport', async ({ page }) => {
          await open(page, { scenario: 'corners' });
          const failures: string[] = [];
          for (const position of ['tl', 'tr', 'mm', 'bl', 'br']) {
            for (const direction of DIRECTIONS) {
              const name = `${position}-${direction}`;
              // The four dials of a corner stack; only the last is on top.
              await page
                .locator(`[data-dial="${name}"]`)
                .evaluate((host) => ((host as HTMLElement).style.zIndex = '1'));
              await trigger(page, name).click();
              await expect(actions(page, name)).toBeVisible();
              await expectBeside(page, name, CORNER_REACH).catch((error: Error) =>
                failures.push(error.message.split('\n')[0]!),
              );
              await page.keyboard.press('Escape');
              await expect(actions(page, name)).toBeHidden();
              await page
                .locator(`[data-dial="${name}"]`)
                .evaluate((host) => ((host as HTMLElement).style.zIndex = ''));
            }
          }
          expect(failures).toEqual([]);
        });
      });
    }
  });
}

/** The served page with its hydration script loaded but not yet run. */
async function openForHydration(page: Page, options: OpenOptions = {}) {
  const warnings: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'warning' || message.type() === 'error') warnings.push(message.text());
  });
  page.on('pageerror', (error) => warnings.push(error.message));
  for (const output of scripts) {
    await page.route(new URL(`/${basename(output.path)}`, FIXTURE_ORIGIN).href, (route) =>
      route.fulfill({ status: 200, contentType: 'text/javascript', body: output.body }),
    );
  }
  await open(page, options);
  await page.addScriptTag({ url: '/hydrate-unhydrated-speed-dial.js', type: 'module' });
  await page.waitForFunction(() => window.hydrateSpeedDial !== undefined);
  // A mark that shows the element survived.
  await page.evaluate(() => {
    for (const element of document.querySelectorAll<HTMLElement>('[role="toolbar"]')) {
      element.dataset['served'] = '';
    }
  });

  /** Runs the script, then waits past the frames any queued `toggle` and focus move need. */
  async function hydrate(): Promise<void> {
    await page.evaluate(
      (scenario) => window.hydrateSpeedDial!(scenario),
      options.scenario ?? 'directions',
    );
    await settle(page);
  }

  async function reports(): Promise<string> {
    return page.evaluate(() => (document.body.dataset['reports'] ?? '').trim());
  }

  return { hydrate, reports, warnings };
}

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
}

/** The boxes of every trigger and the size of the page. */
async function layout(page: Page) {
  const boxes = [];
  for (const direction of DIRECTIONS) boxes.push(await box(trigger(page, direction)));
  return {
    boxes,
    page: await page.evaluate(() => ({
      width: document.documentElement.scrollWidth,
      height: document.documentElement.scrollHeight,
    })),
  };
}

test.describe('hydration', () => {
  for (const width of [PHONE_WIDTH, DESKTOP_WIDTH]) {
    test(`changes no box of a closed dial's page at ${width}px`, async ({ page }) => {
      await resizeAndSettle(page, { width, height: 800 });
      const served = await openForHydration(page);
      const before = await layout(page);
      await served.hydrate();
      expect(await layout(page)).toEqual(before);
      for (const direction of DIRECTIONS) {
        // The served element, taken over. `data-served` is the test's own mark, read rather than
        // matched so a missing one can't pass as an empty one.
        expect(await actions(page, direction).getAttribute('data-served')).toBe('');
        await expect(actions(page, direction)).not.toHaveAttribute('data-cinder-served');
        await expect(actions(page, direction)).not.toHaveAttribute('popover');
        await expect(trigger(page, direction)).toHaveAttribute('aria-expanded', 'false');
        await expect(trigger(page, direction)).not.toHaveAttribute('popovertarget');
      }
      expect(await served.reports()).toBe('');
      expect(served.warnings).toEqual([]);
    });

    for (const direction of DIRECTIONS) {
      test(`leaves ${direction}, opened before it, open where it is at ${width}px`, async ({
        page,
      }) => {
        await resizeAndSettle(page, { width, height: 800 });
        const served = await openForHydration(page);
        await center(page, direction);
        await trigger(page, direction).click();
        await expect(actions(page, direction)).toBeVisible();
        const before = { triggers: await layout(page), drawn: await drawnBox(page, direction) };
        await served.hydrate();

        expect(await isShowing(actions(page, direction))).toBe(true);
        // The served element, still the browser's own popover until it closes.
        expect(await actions(page, direction).getAttribute('data-served')).toBe('');
        expect(await actions(page, direction).getAttribute('data-cinder-served')).toBe('');
        await expect(trigger(page, direction)).toHaveAttribute('aria-expanded', 'true');
        expect({ triggers: await layout(page), drawn: await drawnBox(page, direction) }).toEqual(
          before,
        );
        expect(await served.reports()).toBe(`${direction}:true`);

        await page.keyboard.press('Escape');
        await expect(actions(page, direction)).toBeHidden();
        await expect(trigger(page, direction)).toHaveAttribute('aria-expanded', 'false');
        await expect(trigger(page, direction)).toBeFocused();
        await settle(page);
        expect(await served.reports()).toBe(`${direction}:true ${direction}:false`);
        expect(served.warnings).toEqual([]);
      });
    }
  }

  for (const { scenario, width, height } of [
    { scenario: 'five', width: 640, height: 360 },
    { scenario: 'long', width: PHONE_WIDTH, height: 568 },
  ] as const) {
    test(`leaves a list scrolled before it where it was, at ${width}x${height}`, async ({
      page,
    }) => {
      await resizeAndSettle(page, { width, height });
      const served = await openForHydration(page, { scenario });
      await trigger(page, 'long-down').focus();
      await page.keyboard.press('Enter');
      for (const label of ['One', 'Two', 'Three', 'Four', 'Five']) {
        await page.keyboard.press('Tab');
        await expect(action(page, 'long-down', label)).toBeFocused();
      }
      const read = async () => ({
        drawn: await drawnBox(page, 'long-down'),
        scrolled: await actions(page, 'long-down').evaluate((panel) => panel.scrollTop),
      });
      // Served, nothing fades, and a focused action keeps the room a fade would take.
      const clearance = () =>
        actions(page, 'long-down').evaluate((panel) => ({
          room: getComputedStyle(panel).scrollPaddingTop,
          fade: panel.getAttribute('data-cinder-edge-fade'),
        }));
      const unhydrated = await clearance();
      expect(unhydrated.room).toContain('25%');
      const before = await read();
      expect(before.scrolled).toBeGreaterThan(0);
      await served.hydrate();
      expect(await read()).toEqual(before);
      const hydrated = await clearance();
      expect(hydrated.fade).toBeNull();
      expect(served.warnings).toEqual([]);
    });
  }

  test('a served action, not moved, reaches the root once', async ({ page }) => {
    const served = await openForHydration(page);
    await center(page, 'down');
    await trigger(page, 'down').click();
    await served.hydrate();
    await dial(page, 'down').evaluate((root) =>
      root.addEventListener('click', () => {
        root.dataset['presses'] = `${root.dataset['presses'] ?? ''}+`;
      }),
    );
    await action(page, 'down', 'Create').click();
    await expect(dial(page, 'down')).toHaveAttribute('data-presses', '+');
  });

  test('keeps focus on the action a person Tabbed to, then runs as ever', async ({ page }) => {
    const served = await openForHydration(page);
    await trigger(page, 'down').focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    await expect(action(page, 'down', 'Create')).toBeFocused();
    await served.hydrate();
    await expect(action(page, 'down', 'Create')).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(action(page, 'down', 'Share')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(actions(page, 'down')).toBeHidden();
    await expect(trigger(page, 'down')).toBeFocused();
    expect(await served.reports()).toBe('down:true down:false');

    // The next open is the script's own: it moves the toolbar to the body, places it, and takes
    // focus to the first action.
    const toolbar = page.locator(
      `[id="${await trigger(page, 'down').getAttribute('aria-controls')}"]`,
    );
    await trigger(page, 'down').click();
    await expect(toolbar.getByRole('button', { name: 'Create', exact: true })).toBeFocused();
    await expect(toolbar).toHaveCSS('position', 'fixed');
    await expect(toolbar).toHaveAttribute('style', /left:/u);
    expect(served.warnings).toEqual([]);
  });

  for (const dismissal of ['its trigger', 'a click outside'] as const) {
    test(`closes an early-opened dial on ${dismissal}, reported once`, async ({ page }) => {
      const served = await openForHydration(page);
      await trigger(page, 'up').click();
      await served.hydrate();
      if (dismissal === 'its trigger') await trigger(page, 'up').click();
      else await page.mouse.click(2, 2);
      await expect(actions(page, 'up')).toBeHidden();
      await expect(trigger(page, 'up')).toHaveAttribute('aria-expanded', 'false');
      await settle(page);
      expect(await served.reports()).toBe('up:true up:false');
      expect(served.warnings).toEqual([]);
    });
  }

  test('takes up an open made in the same task, its toggle still queued', async ({ page }) => {
    const served = await openForHydration(page);
    await page.evaluate(() => {
      const button = document.querySelector<HTMLButtonElement>('[aria-label="up"][popovertarget]')!;
      button.focus();
      button.click();
      window.hydrateSpeedDial!();
    });
    await settle(page);
    await expect(trigger(page, 'up')).toBeFocused();
    await expect(trigger(page, 'up')).toHaveAttribute('aria-expanded', 'true');
    expect(await isShowing(actions(page, 'up'))).toBe(true);
    expect(await served.reports()).toBe('up:true');
    expect(served.warnings).toEqual([]);
  });

  test('stays closed after a close just before it', async ({ page }) => {
    const served = await openForHydration(page);
    await trigger(page, 'up').click();
    await page.keyboard.press('Escape');
    await served.hydrate();
    await expect(actions(page, 'up')).toBeHidden();
    await expect(trigger(page, 'up')).toHaveAttribute('aria-expanded', 'false');
    expect(await served.reports()).toBe('');
    expect(served.warnings).toEqual([]);
  });

  test('one that starts open opens with the script, unreported', async ({ page }) => {
    const served = await openForHydration(page, { scenario: 'open' });
    await served.hydrate();
    // The script moves the open toolbar to the body.
    await expect(page.getByRole('button', { name: 'Create', exact: true })).toBeVisible();
    await expect(trigger(page, 'Started open')).toHaveAttribute('aria-expanded', 'true');
    expect(await served.reports()).toBe('');
    expect(served.warnings).toEqual([]);
  });
});

test.describe('design review captures', () => {
  test('served and hydrated, open, at 320, 390 and 1280', async ({ browser }) => {
    test.slow();
    const directory = resolve(process.cwd(), '../../', IMAGES);
    await mkdir(directory, { recursive: true });
    for (const javaScriptEnabled of [false, true]) {
      for (const width of [PHONE_WIDTH, 390, DESKTOP_WIDTH]) {
        for (const [theme, textSize] of [
          ['light', '100%'],
          ['dark', '100%'],
          ['light', '200%'],
        ] as const) {
          const context = await browser.newContext({
            javaScriptEnabled,
            viewport: { width, height: 700 },
          });
          const suffix = `${width}-${theme}${textSize === '200%' ? '-large-text' : ''}`;
          const page = await context.newPage();
          if (javaScriptEnabled) {
            for (const direction of DIRECTIONS) {
              // Opened by the script, after hydration.
              const served = await openForHydration(page, { theme, textSize });
              await served.hydrate();
              await center(page, direction);
              await trigger(page, direction).click();
              await expect(page.getByRole('button', { name: 'Create', exact: true })).toBeVisible();
              await page.screenshot({
                path: join(directory, `hydrated-${direction}-${suffix}.png`),
              });
              await page.unrouteAll();
            }
          } else {
            for (const direction of DIRECTIONS) {
              await open(page, { theme, textSize });
              await center(page, direction);
              await trigger(page, direction).click();
              await page.screenshot({ path: join(directory, `served-${direction}-${suffix}.png`) });
              await page.unrouteAll();
            }
          }
          await context.close();
        }
      }
    }
  });
});
