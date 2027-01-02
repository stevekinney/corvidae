/// <reference lib="dom" />
/**
 * COR-3698: a `Popover` with a `trigger` serves its panel in a native popover the trigger opens.
 * `server-rendered/unhydrated-popover.svelte` is served with every script removed, once with
 * JavaScript off and once with it on, so nothing that only works with scripting disabled can pass.
 * The other half hydrates that same page, after a person has already acted on it.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { buildBrowser, renderSvelteOnServer } from '@lostgradient/testing';
import { FIXTURE_ORIGIN } from '@lostgradient/testing/browser/fixture-port';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  openServerRenderedPage,
  renderServerPage,
  type ServerRenderedPage,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';
import { allComponentStyles } from '../../../examples/browser/fixture-support/scripts/unhydrated-contract.ts';

const SOURCE = new URL('./server-rendered/unhydrated-popover.svelte', import.meta.url).pathname;
const EXAMPLES = new URL('../../../examples/src/components/popover/examples/', import.meta.url);
const PATH = '/server-rendered/unhydrated-popover';
/** Cases no engine answers differently: the Firefox and WebKit projects leave them out. */
const CHROMIUM = '@chromium';
const PHONE_WIDTH = 320;
const DESKTOP_WIDTH = 1280;
const HEIGHT = 800;

const SCENARIOS = [
  'pair',
  'anchored',
  'glyph',
  'long',
  'options',
  'modal',
  'deferred',
  'open',
  'sides',
  'anchors',
  'titled',
  'wordy',
  'grouped',
  'labelled',
] as const;
type Scenario = (typeof SCENARIOS)[number];

const POPOVERS = [
  { name: 'Account', label: 'Account settings', stops: ['Edit profile', 'Sign out'] },
  { name: 'Help', label: 'Help', stops: ['Search', 'Read the guide'] },
] as const;

const renderedBy = new Map<Scenario, ServerRenderedPage>();
let styles: string;
/** The client build of `hydrate-unhydrated-popover.ts`. */
let scripts: { path: string; body: Buffer }[] = [];

async function buildHydration() {
  const directory = await mkdtemp(join(tmpdir(), 'cinder-hydrate-popover-'));
  try {
    const entry = new URL('./server-rendered/hydrate-unhydrated-popover.ts', import.meta.url)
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

type OpenOptions = {
  scenario?: Scenario;
  direction?: 'ltr' | 'rtl';
  /** The root's text size, in the served page: nothing can be added to a page with no script. */
  textSize?: string;
  /** A caller's own stylesheet, in no layer, as theirs would be. */
  callerCss?: string;
  /** Rewrites every style the page loads, to answer for a browser without a feature. */
  restyle?: (css: string) => string;
};

async function open(page: Page, options: OpenOptions = {}): Promise<void> {
  // Boxes are only comparable once a panel has arrived.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const served = renderedBy.get(options.scenario ?? 'pair')!;
  const restyle = options.restyle ?? ((css: string) => css);
  if (options.restyle) {
    await page.route('**/*.css', async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, body: restyle(await response.text()) });
    });
  }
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
              `<style>${restyle(styles)}${options.textSize ? `html { font-size: ${options.textSize} }` : ''}</style><style>${options.callerCss ?? ''}</style></head>`,
          )
          .replace('<html', `<html dir="${options.direction ?? 'ltr'}"`),
    },
    { path: PATH },
  );
}

const trigger = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const panel = (page: Page, label: string) => page.locator(`.cinder-popover[aria-label="${label}"]`);
const inside = (page: Page, label: string, stop: string) =>
  panel(page, label).getByRole(stop === 'Search' ? 'searchbox' : 'button', {
    name: stop,
    exact: true,
  });
const isShowing = (element: Locator) => element.evaluate((node) => node.matches(':popover-open'));

type Box = { x: number; y: number; width: number; height: number };

async function box(locator: Locator): Promise<Box> {
  const bounds = await locator.boundingBox();
  if (!bounds) throw new Error('Expected a drawn box');
  return bounds;
}

/** Docked: across the whole width, at the bottom. */
function expectDocked(drawn: Box, width: number, height = HEIGHT): void {
  expect(Math.round(drawn.x)).toBe(0);
  expect(Math.round(drawn.width)).toBe(width);
  expect(Math.round(drawn.y + drawn.height)).toBe(height);
}

/** Directly under or over its trigger, sharing part of its inline span, inside the viewport. */
function expectBeside(drawn: Box, button: Box, width: number, height = HEIGHT): void {
  const gap = Math.min(
    Math.abs(drawn.y - (button.y + button.height)),
    Math.abs(button.y - (drawn.y + drawn.height)),
  );
  expect(gap, 'gap to its trigger').toBeLessThanOrEqual(9);
  expect(drawn.x, 'overlaps its trigger').toBeLessThan(button.x + button.width);
  expect(drawn.x + drawn.width, 'overlaps its trigger').toBeGreaterThan(button.x);
  expect(drawn.x).toBeGreaterThanOrEqual(-0.5);
  expect(drawn.y).toBeGreaterThanOrEqual(-0.5);
  expect(drawn.x + drawn.width).toBeLessThanOrEqual(width + 0.5);
  expect(drawn.y + drawn.height).toBeLessThanOrEqual(height + 0.5);
}

/** Whether all of a control is inside the panel that scrolls it and inside the screen. */
async function isWhollySeen(control: Locator): Promise<boolean> {
  return control.evaluate((element) => {
    const own = element.getBoundingClientRect();
    const list = element.closest('[popover]')!.getBoundingClientRect();
    return (
      own.top >= Math.max(0, list.top) - 0.5 &&
      own.bottom <= Math.min(window.innerHeight, list.bottom) + 0.5
    );
  });
}

test.describe('unhydrated, JavaScript off', () => {
  test.use({ javaScriptEnabled: false, viewport: { width: DESKTOP_WIDTH, height: HEIGHT } });

  for (const { name, label, stops } of POPOVERS) {
    for (const gesture of ['pointer', 'Enter', 'Space'] as const) {
      test(`${name} opens by ${gesture}`, async ({ page }) => {
        await open(page);
        await expect(panel(page, label)).toBeHidden();
        if (gesture === 'pointer') await trigger(page, name).click();
        else {
          await trigger(page, name).focus();
          await page.keyboard.press(gesture);
        }
        await expect(panel(page, label)).toBeVisible();
        await expect(panel(page, label)).not.toHaveAttribute('aria-hidden');
        // The sheet's title and Close button are for a docked one.
        await expect(panel(page, label).locator('.cinder-popover__sheet-close')).toBeHidden();
        await expect(panel(page, label).locator('.cinder-popover__sheet-title')).toBeHidden();
      });
    }

    test(`${name} reaches its controls with Tab and closes with Escape`, async ({ page }) => {
      await open(page);
      await trigger(page, name).focus();
      await page.keyboard.press('Enter');
      for (const stop of stops) {
        await page.keyboard.press('Tab');
        await expect(inside(page, label, stop)).toBeFocused();
      }
      await page.keyboard.press('Escape');
      await expect(panel(page, label)).toBeHidden();
      await expect(trigger(page, name)).toBeFocused();
    });

    test(`${name} closes on its trigger and on a press outside`, async ({ page }) => {
      await open(page);
      await trigger(page, name).click();
      await trigger(page, name).click();
      await expect(panel(page, label)).toBeHidden();
      await trigger(page, name).click();
      await expect(panel(page, label)).toBeVisible();
      await page.getByRole('heading', { name: 'Project' }).click();
      await expect(panel(page, label)).toBeHidden();
    });
  }

  for (const part of ['svg', 'span', 'edge'] as const) {
    test(`a press on the ${part} of a trigger, then Tab, reaches the panel`, async ({ page }) => {
      await open(page, { scenario: 'glyph' });
      const button = trigger(page, 'Filters');
      const spot =
        part === 'edge'
          ? { ...(await box(button)), width: 6 }
          : await box(button.locator(part).last());
      await page.mouse.click(spot.x + spot.width / 2, spot.y + spot.height / 2);
      await expect(panel(page, 'Filters')).toBeVisible();
      await page.keyboard.press('Tab');
      await expect(inside(page, 'Filters', 'Newest first')).toBeFocused();
    });
  }

  for (const scenario of ['pair', 'anchored'] as const) {
    for (const width of [PHONE_WIDTH, DESKTOP_WIDTH]) {
      for (const direction of ['ltr', 'rtl'] as const) {
        // The viewport is set before the page exists: with JavaScript off, Firefox draws no
        // frame a settling resize could wait for.
        test.describe(`${scenario} at ${width}px, ${direction}`, () => {
          test.use({ viewport: { width, height: HEIGHT } });

          test('each panel opens where it belongs', async ({ page }) => {
            await open(page, { scenario, direction });
            for (const { name, label } of POPOVERS) {
              await trigger(page, name).click();
              await expect(panel(page, label)).toBeVisible();
              const drawn = await box(panel(page, label));
              if (scenario === 'pair' && width === PHONE_WIDTH) expectDocked(drawn, width);
              else expectBeside(drawn, await box(trigger(page, name)), width);
              await page.keyboard.press('Escape');
              await expect(panel(page, label)).toBeHidden();
            }
          });
        });
      }
    }
  }

  test.describe(`docked, at ${PHONE_WIDTH}px`, () => {
    test.use({ viewport: { width: PHONE_WIDTH, height: HEIGHT } });

    for (const { name, label } of POPOVERS) {
      test(`${name} shows its title, and its Close button closes it`, async ({ page }) => {
        await open(page);
        await trigger(page, name).click();
        await expect(panel(page, label).locator('.cinder-popover__sheet-title')).toBeVisible();
        await panel(page, label).getByRole('button', { name: 'Close', exact: true }).click();
        await expect(panel(page, label)).toBeHidden();
      });
    }
  });

  test('after a press outside, the last link can be pressed', async ({ page }) => {
    await open(page);
    await trigger(page, 'Account').click();
    await page.mouse.click(5, HEIGHT - 5);
    await expect(panel(page, 'Account settings')).toBeHidden();
    await page.getByRole('link', { name: 'After the popovers' }).click();
    await expect(page).toHaveURL(/#after$/);
  });

  for (const { title, viewport, textSize } of [
    { title: 'on a phone on its side', viewport: { width: 640, height: 360 }, textSize: '' },
    { title: 'at 200% text', viewport: { width: 1280, height: 720 }, textSize: '200%' },
    { title: 'docked, at 200% text', viewport: { width: 320, height: 640 }, textSize: '200%' },
  ]) {
    test.describe(title, () => {
      test.use({ viewport });

      test('a long panel starts at its top and every control can be seen whole', async ({
        page,
      }) => {
        await open(page, { scenario: 'long', ...(textSize ? { textSize } : {}) });
        await trigger(page, 'Rows').click();
        const long = panel(page, 'Every row');
        await expect(long).toBeVisible();
        const drawn = await box(long);
        expect(drawn.y).toBeGreaterThanOrEqual(-0.5);
        expect(drawn.y + drawn.height).toBeLessThanOrEqual(viewport.height + 0.5);
        expect(await long.evaluate((element) => element.scrollTop)).toBe(0);
        const row = (number: number) =>
          long.getByRole('button', { name: `Row ${number}`, exact: true });
        await expect(row(1)).toBeInViewport({ ratio: 1 });
        await trigger(page, 'Rows').focus();
        for (let number = 1; number <= 20; number += 1) {
          await page.keyboard.press('Tab');
          // The docked sheet's Close button is a stop too.
          if (
            await long
              .locator('.cinder-popover__sheet-close')
              .evaluate((element) => element === document.activeElement)
          ) {
            await page.keyboard.press('Tab');
          }
          await expect(row(number)).toBeFocused();
          await expect.poll(() => isWhollySeen(row(number))).toBe(true);
        }
      });
    });
  }

  test('where anchor positioning is missing, a panel opens in the middle', async ({ page }) => {
    await open(page, {
      restyle: (css) => css.replaceAll(/anchor-name:\s*--x/gu, 'cinder-no-anchor:--x'),
    });
    for (const { name, label } of POPOVERS) {
      await trigger(page, name).click();
      const drawn = await box(panel(page, label));
      expect(Math.abs(drawn.x + drawn.width / 2 - DESKTOP_WIDTH / 2)).toBeLessThanOrEqual(2);
      expect(Math.abs(drawn.y + drawn.height / 2 - HEIGHT / 2)).toBeLessThanOrEqual(2);
      await page.keyboard.press('Escape');
      await expect(panel(page, label)).toBeHidden();
    }
  });
});

// The server renders the same HTML whatever engine asks.
test.describe('server HTML', { tag: CHROMIUM }, () => {
  for (const [example, words] of [
    ['basic', ['Edit your profile, manage billing, or sign out.', 'Sign out']],
    ['tooltip-over-popover', ['Quick settings', 'Sliders']],
  ] as const) {
    test(`holds the content of popover/${example}`, async () => {
      const html = await renderSvelteOnServer(
        new URL(`${example}.example.svelte`, EXAMPLES).pathname,
      );
      expect(html).toContain('popover="auto"');
      for (const text of words) expect(html).toContain(text);
    });
  }

  test('holds nothing of a lazy popover or one without a trigger', () => {
    const html = renderedBy.get('deferred')!.body;
    expect(html).not.toContain('popover="');
    expect(html).not.toContain('popovertarget');
    expect(html).not.toContain('Drawn only while open.');
    expect(html).not.toContain('Anchored by reference.');
  });
});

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
  await page.addScriptTag({ url: '/hydrate-unhydrated-popover.js', type: 'module' });
  await page.waitForFunction(() => window.hydratePopovers !== undefined);
  // A mark that shows each element survived.
  await page.evaluate(() => {
    for (const element of document.querySelectorAll<HTMLElement>('.cinder-popover')) {
      element.dataset['fromServer'] = '';
    }
  });

  /** Runs the script, then waits past the frames any queued `toggle` and focus move need. */
  async function hydrate(): Promise<void> {
    await page.evaluate(
      (scenario) => window.hydratePopovers!(scenario),
      options.scenario ?? 'pair',
    );
    await settle(page);
  }

  return { hydrate, warnings };
}

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
      ),
  );
}

const reports = (page: Page) =>
  page.evaluate(() => (document.body.dataset['reports'] ?? '').trim());

/** The boxes of every element drawn in the app, and the size of the page. */
function layout(page: Page) {
  return page.evaluate(() => ({
    page: [document.documentElement.scrollWidth, document.documentElement.scrollHeight],
    boxes: [...document.querySelectorAll('#app *')]
      .map((element) => ({ element, box: element.getBoundingClientRect() }))
      .filter(({ box }) => box.width > 0 && box.height > 0)
      .map(
        ({ element, box }) =>
          `${element.localName}.${element.getAttribute('class') ?? ''} ${box.x} ${box.y} ${box.width} ${box.height}`,
      ),
  }));
}

test.describe('hydration', () => {
  for (const width of [PHONE_WIDTH, DESKTOP_WIDTH]) {
    test.describe(`at ${width}px`, () => {
      test.use({ viewport: { width, height: HEIGHT } });

      test('moves nothing on a closed page', async ({ page }) => {
        const served = await openForHydration(page);
        const before = await layout(page);
        await served.hydrate();
        expect(await layout(page)).toEqual(before);
        for (const { name, label } of POPOVERS) {
          await expect(panel(page, label)).toBeHidden();
          await expect(panel(page, label)).toHaveAttribute('data-from-server', '');
          await expect(panel(page, label)).toHaveAttribute('popover', 'manual');
          await expect(trigger(page, name)).toHaveAttribute('aria-expanded', 'false');
          await expect(trigger(page, name)).not.toHaveAttribute('popovertarget');
        }
        expect(await reports(page)).toBe('');
        expect(served.warnings).toEqual([]);
      });

      for (const { name, label, stops } of POPOVERS) {
        test(`keeps an open ${name} where and as it was`, async ({ page }) => {
          const served = await openForHydration(page);
          await trigger(page, name).focus();
          await page.keyboard.press('Enter');
          await page.keyboard.press('Tab');
          if (width === PHONE_WIDTH) await page.keyboard.press('Tab');
          await expect(inside(page, label, stops[0])).toBeFocused();
          const before = await layout(page);
          await served.hydrate();
          expect(await layout(page)).toEqual(before);
          await expect(panel(page, label)).toBeVisible();
          await expect(panel(page, label)).toHaveAttribute('data-from-server', '');
          await expect(inside(page, label, stops[0])).toBeFocused();
          await expect(trigger(page, name)).toHaveAttribute('aria-expanded', 'true');
          expect(await reports(page)).toBe(`${name.toLowerCase()}:true`);
          expect(served.warnings).toEqual([]);

          await page.keyboard.press('Escape');
          await expect(panel(page, label)).toBeHidden();
          await expect(panel(page, label)).toHaveAttribute('popover', 'manual');
          expect(await reports(page)).toBe(
            `${name.toLowerCase()}:true ${name.toLowerCase()}:false`,
          );
        });

        test(`closes an open ${name} from its trigger, and it stays closed`, async ({ page }) => {
          const served = await openForHydration(page);
          await trigger(page, name).click();
          await served.hydrate();
          await expect(panel(page, label)).toBeVisible();
          // Docked, the sheet covers no trigger at the top of the page.
          await trigger(page, name).click();
          await settle(page);
          await expect(panel(page, label)).toBeHidden();
          await expect(trigger(page, name)).toHaveAttribute('aria-expanded', 'false');
          await trigger(page, name).click();
          await expect(panel(page, label)).toBeVisible();
          expect(served.warnings).toEqual([]);
        });
      }

      test(
        'a served panel opened after mount has the scripted form',
        { tag: CHROMIUM },
        async ({ page }) => {
          const served = await openForHydration(page);
          await served.hydrate();
          for (const { name, label, stops } of POPOVERS) {
            await trigger(page, name).click();
            const own = panel(page, label);
            await expect(own).toBeVisible();
            await expect(own).toHaveAttribute('data-from-server', '');
            expect(await isShowing(own)).toBe(true);
            // Still in its place, right after its trigger's wrapper.
            expect(
              await own.evaluate((element) =>
                element.previousElementSibling?.classList.contains('cinder-popover__trigger'),
              ),
            ).toBe(true);
            if (width === PHONE_WIDTH) {
              await expect(own).toHaveAttribute('data-cinder-sheet', 'docked');
              expectDocked(await box(own), width);
            } else {
              expectBeside(await box(own), await box(trigger(page, name)), width);
              await expect(own.locator('.cinder-popover__sheet-close')).toHaveCount(0);
            }
            // `panel` focus moves in; `preserve` stays on the trigger.
            if (name === 'Account') {
              await expect(own.locator(':focus')).toHaveCount(1);
            } else {
              await expect(trigger(page, name)).toBeFocused();
            }
            await page.keyboard.press('Escape');
            await expect(own).toBeHidden();
            await expect(trigger(page, name)).toBeFocused();
            await trigger(page, name).click();
            await page.mouse.click(width / 2, 5);
            await expect(own).toBeHidden();
            expect(stops.length).toBeGreaterThan(0);
          }
          // The caller's button opens it, so only the closes it makes itself are reported.
          expect(await reports(page)).toBe('account:false account:false help:false help:false');
          expect(served.warnings).toEqual([]);
        },
      );
    });
  }

  for (const width of [PHONE_WIDTH, DESKTOP_WIDTH]) {
    // A label hands a press on what it holds to its first control, here the panel's own trigger.
    test(`inside a label, a press in the panel does not press its trigger, at ${width}px`, async ({
      page,
    }) => {
      const served = await openForHydration(page, { scenario: 'labelled' });
      await resizeAndSettle(page, { width, height: HEIGHT });
      await served.hydrate();
      const own = panel(page, 'Notice');
      const urgent = own.getByRole('checkbox', { name: 'Urgent' });
      const subject = own.getByRole('textbox', { name: 'Subject' });
      await page.locator('label button[aria-expanded]').click();
      await expect(own).toBeVisible();

      await own.getByText('Sent to everyone').click();
      await settle(page);
      await expect(own).toBeVisible();
      await expect(urgent).not.toBeChecked();
      expect(await reports(page)).toBe('trigger:true');

      await own.getByRole('link', { name: 'Read the rules' }).click();
      await expect(page).toHaveURL(/#rules$/);
      await own.getByRole('button', { name: 'Preview' }).click();
      await urgent.click();
      await expect(urgent).toBeChecked();
      await subject.click();
      await expect(subject).toBeFocused();
      await page.keyboard.type('Outage');
      await expect(subject).toHaveValue('Outage');
      await settle(page);
      await expect(own).toBeVisible();
      expect(await reports(page)).toBe('trigger:true preview:true');
      expect(served.warnings).toEqual([]);
    });
  }

  test.describe(`on a desktop`, { tag: CHROMIUM }, () => {
    test.use({ viewport: { width: DESKTOP_WIDTH, height: HEIGHT } });

    test('opening one and then the other removes neither', async ({ page }) => {
      const served = await openForHydration(page);
      await served.hydrate();
      for (const name of ['Account', 'Help', 'Account'] as const) {
        await trigger(page, name).focus();
        await page.keyboard.press('Enter');
        await settle(page);
      }
      for (const { label } of POPOVERS) {
        await expect(panel(page, label)).toHaveCount(1);
        await expect(panel(page, label)).toHaveAttribute('data-from-server', '');
      }
      expect(served.warnings).toEqual([]);
    });

    test('draws the arrow at its trigger', async ({ page }) => {
      const served = await openForHydration(page);
      await served.hydrate();
      await trigger(page, 'Account').click();
      const arrow = panel(page, 'Account settings').locator('.cinder-popover__arrow');
      await expect(arrow).toBeVisible();
      await expect
        .poll(async () => {
          const at = await arrow.boundingBox();
          const button = await box(trigger(page, 'Account'));
          return at !== null && at.x >= button.x - 8 && at.x <= button.x + button.width;
        })
        .toBe(true);
    });

    test('keeps the panel through its exit transition', async ({ page }) => {
      const served = await openForHydration(page);
      await served.hydrate();
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await trigger(page, 'Account').click();
      const own = panel(page, 'Account settings');
      await expect(own).toHaveCSS('opacity', '1');
      await own.evaluate((element) => {
        new MutationObserver(() => {
          if (element.hasAttribute('data-cinder-closing') && element.matches(':popover-open')) {
            document.body.dataset['closingShown'] = '';
          }
        }).observe(element, { attributes: true });
      });
      await page.keyboard.press('Escape');
      await expect(own).toBeHidden();
      await expect(page.locator('body')).toHaveAttribute('data-closing-shown', '');
    });

    test('closeOnEscape and outsideClickIgnoreRefs hold', async ({ page }) => {
      const served = await openForHydration(page, { scenario: 'options' });
      await served.hydrate();
      await trigger(page, 'Kept').click();
      await page.keyboard.press('Escape');
      await settle(page);
      await expect(panel(page, 'Kept')).toBeVisible();
      await trigger(page, 'Kept').click();
      await expect(panel(page, 'Kept')).toBeHidden();
      await trigger(page, 'Ignoring').click();
      await expect(panel(page, 'Ignoring')).toBeVisible();
      await trigger(page, 'Elsewhere').click();
      await settle(page);
      await expect(panel(page, 'Ignoring')).toBeVisible();
      expect(served.warnings).toEqual([]);
    });

    test('works inside a Modal, and one press of Escape closes one layer', async ({ page }) => {
      const served = await openForHydration(page, { scenario: 'modal' });
      await served.hydrate();
      await trigger(page, 'Open dialog').click();
      for (const { name, label } of POPOVERS) {
        await trigger(page, name).click();
        const own = panel(page, label);
        await expect(own).toBeVisible();
        await expect.poll(() => isShowing(own)).toBe(true);
        await expect
          .poll(async () => {
            const drawn = await box(own);
            const button = await box(trigger(page, name));
            return Math.round(Math.abs(drawn.y - (button.y + button.height)));
          })
          .toBeLessThanOrEqual(9);
        await page.keyboard.press('Escape');
        await expect(own).toBeHidden();
        await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
      }
      expect(served.warnings).toEqual([]);
    });
  });

  for (const width of [PHONE_WIDTH, DESKTOP_WIDTH]) {
    test.describe(`without a feature, at ${width}px`, { tag: CHROMIUM }, () => {
      test.use({ viewport: { width, height: HEIGHT } });

      test('without showPopover, opens and closes by the portal and the Drawer', async ({
        page,
      }) => {
        const served = await openForHydration(page);
        await page.evaluate(() => {
          delete (HTMLElement.prototype as Partial<HTMLElement>).showPopover;
        });
        await served.hydrate();
        await expect(panel(page, 'Account settings')).toHaveCount(0);
        await trigger(page, 'Account').click();
        if (width === PHONE_WIDTH) {
          const sheet = page.getByRole('dialog', { name: 'Account settings' });
          await expect(sheet).toBeVisible();
          await expect(sheet).toHaveJSProperty('localName', 'dialog');
          await page.keyboard.press('Escape');
          await expect(sheet).toBeHidden();
        } else {
          const own = panel(page, 'Account settings');
          await expect(own).toBeVisible();
          expect(await own.evaluate((element) => element.closest('#app'))).toBeNull();
          await page.keyboard.press('Escape');
          await expect(own).toHaveCount(0);
        }
        expect(served.warnings).toEqual([]);
      });

      test('without CSS anchoring, stays in its place where the script puts it', async ({
        page,
      }) => {
        const served = await openForHydration(page, {
          restyle: (css) => css.replaceAll(/anchor-name:\s*--x/gu, 'cinder-no-anchor:--x'),
        });
        await page.evaluate(() => {
          const supports = CSS.supports.bind(CSS);
          CSS.supports = (property: string, value?: string) =>
            !/anchor|position-area/u.test(`${property} ${value ?? ''}`) &&
            (value === undefined ? supports(property) : supports(property, value));
        });
        await served.hydrate();
        await trigger(page, 'Account').click();
        const own = panel(page, 'Account settings');
        await expect(own).toBeVisible();
        await expect(own).toHaveAttribute('data-from-server', '');
        if (width === PHONE_WIDTH) expectDocked(await box(own), width);
        else {
          await expect
            .poll(async () => {
              const drawn = await box(own);
              const button = await box(trigger(page, 'Account'));
              return Math.round(Math.abs(drawn.y - (button.y + button.height)));
            })
            .toBeLessThanOrEqual(9);
        }
        await page.keyboard.press('Escape');
        await expect(own).toBeHidden();
        expect(served.warnings).toEqual([]);
      });
    });
  }
});

// What the reviews of #2161 found.
test.describe('review findings', { tag: CHROMIUM }, () => {
  test.use({ viewport: { width: DESKTOP_WIDTH, height: HEIGHT } });

  for (const width of [390, DESKTOP_WIDTH]) {
    test(`a popover that starts open is shown once hydrated, at ${width}px`, async ({ page }) => {
      await resizeAndSettle(page, { width, height: HEIGHT });
      const served = await openForHydration(page, { scenario: 'open' });
      await served.hydrate();
      const own = panel(page, 'Starts open');
      await expect(own).toBeVisible();
      expect(await isShowing(own)).toBe(true);
      expect(served.warnings).toEqual([]);
    });
  }

  for (const name of ['Right', 'Left', 'Right start', 'Left end']) {
    test(`a ${name} form beside a corner trigger is not squashed`, async ({ page }) => {
      const served = await openForHydration(page, { scenario: 'sides' });
      await served.hydrate();
      await trigger(page, name).click();
      const own = panel(page, name);
      await expect(own).toBeVisible();
      await settle(page);
      expect(
        await own.evaluate((element) => element.scrollHeight - element.clientHeight),
      ).toBeLessThanOrEqual(1);
      const drawn = await box(own);
      expect(drawn.y).toBeGreaterThanOrEqual(-0.5);
      expect(drawn.y + drawn.height).toBeLessThanOrEqual(HEIGHT + 0.5);
    });
  }

  test('with no script, a trigger shows that its panel is open', async ({ page }) => {
    await open(page);
    const button = trigger(page, 'Account');
    await expect(button).toHaveCSS('background-image', 'none');
    await button.click();
    await expect(button).not.toHaveCSS('background-image', 'none');
    await expect(trigger(page, 'Help')).toHaveCSS('background-image', 'none');
  });

  for (const state of ['served', 'hydrated'] as const) {
    test(`a ${state} panel tints the button that opened it, not the boxes around it`, async ({
      page,
    }) => {
      const served = await openForHydration(page, { scenario: 'anchors' });
      if (state === 'hydrated') await served.hydrate();
      await trigger(page, 'Split').click();
      await expect(panel(page, 'Split')).toBeVisible();
      await page.mouse.move(0, 0);
      await expect(trigger(page, 'Split')).not.toHaveCSS('background-image', 'none');
      // Each Tooltip's wrapper, and the button beside it that opens nothing.
      const tinted = await trigger(page, 'Split').evaluate((button) =>
        [...button.closest('.cinder-popover__trigger')!.querySelectorAll('*')]
          .filter((element) => element !== button && !button.contains(element))
          .filter((element) => getComputedStyle(element).backgroundImage !== 'none')
          .map((element) => element.outerHTML.slice(0, 80)),
      );
      expect(tinted).toEqual([]);
    });
  }

  for (const state of ['served', 'hydrated'] as const) {
    test(`a ${state} panel tints no other button that has a popovertarget`, async ({ page }) => {
      const served = await openForHydration(page, { scenario: 'grouped' });
      if (state === 'hydrated') await served.hydrate();
      const tint = (name: string) =>
        trigger(page, name).evaluate((element) => getComputedStyle(element).backgroundImage);
      // Each popover's own button, and nothing else: its second opening as its first.
      for (const [own, label, others] of [
        ['Account', 'Grouped', ['Options', 'Nested']],
        ['Account', 'Grouped', ['Options', 'Nested']],
        ['Nested', 'Nested', ['Options', 'Account']],
      ] as const) {
        await trigger(page, own).click();
        await expect(panel(page, label)).toBeVisible();
        await page.mouse.move(0, 0);
        await settle(page);
        expect(await tint(own), own).not.toBe('none');
        for (const other of others) expect(await tint(other), `${own}: ${other}`).toBe('none');
        await page.keyboard.press('Escape');
        await expect(panel(page, label)).toBeHidden();
      }
      // Once mounted, the nested one opened from the keyboard leaves the outer panel open: no press
      // lands outside it. Each then tints its own.
      if (state === 'served') return;
      await trigger(page, 'Account').click();
      await expect(panel(page, 'Grouped')).toBeVisible();
      await trigger(page, 'Nested').press('Enter');
      await expect(panel(page, 'Grouped')).toBeVisible();
      await expect(panel(page, 'Nested')).toBeVisible();
      await page.mouse.move(0, 0);
      await settle(page);
      for (const name of ['Account', 'Nested']) expect(await tint(name), name).not.toBe('none');
      expect(await tint('Options')).toBe('none');
    });
  }

  test("a caller's display does not show a closed panel", async ({ page }) => {
    const served = await openForHydration(page, {
      callerCss: "[aria-label='Account settings'] { display: flex }",
    });
    const own = panel(page, 'Account settings');
    await expect(own).toBeHidden();
    await served.hydrate();
    await expect(own).toBeHidden();
    await trigger(page, 'Account').click();
    await expect(own).toBeVisible();
  });

  test('a phone sheet opened after mount focuses its first control, not Close', async ({
    page,
  }) => {
    await resizeAndSettle(page, { width: 390, height: HEIGHT });
    const served = await openForHydration(page);
    await served.hydrate();
    await trigger(page, 'Account').click();
    await expect(inside(page, 'Account settings', 'Edit profile')).toBeFocused();
  });

  for (const name of ['Right', 'Right start']) {
    test(`a ${name} panel with no room beside its trigger keeps its gap and margin`, async ({
      page,
    }) => {
      await resizeAndSettle(page, { width: PHONE_WIDTH, height: HEIGHT });
      await open(page, { scenario: 'sides' });
      await trigger(page, name).click();
      const drawn = await box(panel(page, name));
      const button = await box(trigger(page, name));
      const gap = Math.max(
        drawn.y - (button.y + button.height),
        button.y - (drawn.y + drawn.height),
      );
      expect(Math.round(gap)).toBe(8);
      expect(drawn.x).toBeGreaterThanOrEqual(7.5);
      expect(drawn.x + drawn.width).toBeLessThanOrEqual(PHONE_WIDTH - 7.5);
    });
  }

  for (const state of ['served', 'hydrated'] as const) {
    test(`a long ${state} phone sheet keeps its title and Close in view`, async ({ page }) => {
      // Short enough that the rows overflow the sheet.
      await resizeAndSettle(page, { width: PHONE_WIDTH, height: 360 });
      const served = await openForHydration(page, { scenario: 'long' });
      if (state === 'hydrated') await served.hydrate();
      await trigger(page, 'Rows').click();
      const long = panel(page, 'Every row');
      await expect(long).toBeVisible();
      await long.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });
      expect(await long.evaluate((element) => element.scrollTop)).toBeGreaterThan(100);
      const drawn = await box(long);
      for (const part of ['close', 'title']) {
        const own = long.locator(`.cinder-popover__sheet-${part}`);
        const at = await box(own);
        expect(at.y - drawn.y, part).toBeGreaterThanOrEqual(0);
        expect(at.y - drawn.y, part).toBeLessThanOrEqual(16);
        // Nothing that scrolled under it is painted over it.
        expect(
          await own.evaluate((element) => {
            const bounds = element.getBoundingClientRect();
            const top = document.elementFromPoint(
              bounds.x + bounds.width / 2,
              bounds.y + bounds.height / 2,
            );
            return element.contains(top);
          }),
          part,
        ).toBe(true);
      }
    });

    test(`a capped ${state} panel fades where more is below`, async ({ page }) => {
      await resizeAndSettle(page, { width: DESKTOP_WIDTH, height: 500 });
      const served = await openForHydration(page, { scenario: 'long' });
      if (state === 'hydrated') await served.hydrate();
      await trigger(page, 'Rows').click();
      const long = panel(page, 'Every row');
      await expect(long).toBeVisible();
      const fade = () =>
        long.evaluate((element) => Number(getComputedStyle(element, '::after').opacity));
      const drawnFade = () =>
        long.evaluate((element) => getComputedStyle(element, '::after').content);
      expect(await drawnFade()).not.toBe('none');
      await expect.poll(fade).toBeGreaterThan(0.5);
      await long.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });
      await expect.poll(fade).toBeLessThan(0.1);
    });
  }

  test('with no script, a panel keeps to half a short screen', async ({ page }) => {
    await resizeAndSettle(page, { width: DESKTOP_WIDTH, height: 500 });
    await open(page, { scenario: 'long' });
    await trigger(page, 'Rows').click();
    // 50vh less 2rem.
    const drawn = await box(panel(page, 'Every row'));
    expect(drawn.height).toBeLessThanOrEqual(218.5);
  });

  // The trigger has room on both sides: near an edge a fallback would mend a missing rule.
  test("with no script, `start` follows the page's direction", async ({ page }) => {
    await open(page, { scenario: 'anchors', direction: 'rtl' });
    await trigger(page, 'Named').click();
    const drawn = await box(panel(page, 'Named'));
    const at = await box(trigger(page, 'Named'));
    expect(Math.abs(drawn.x + drawn.width - (at.x + at.width))).toBeLessThanOrEqual(1);
  });

  for (const [name, button] of [
    ['Named', 'Named'],
    ['Split', 'Split'],
  ] as const) {
    test(`with no script, the ${name} panel sits by its first button`, async ({ page }) => {
      await open(page, { scenario: 'anchors' });
      await trigger(page, button).click();
      const drawn = await box(panel(page, name));
      const at = await box(trigger(page, button));
      expectBeside(drawn, at, DESKTOP_WIDTH);
      // `bottom-start`: their start edges line up.
      expect(Math.abs(drawn.x - at.x)).toBeLessThanOrEqual(1);
    });
  }

  // Chrome before 144 and Safari before 27 have no `position-anchor: none`, and take a name.
  test('where the invoker is not the anchor, a panel still sits by its first button', async ({
    page,
  }) => {
    await open(page, {
      scenario: 'anchors',
      restyle: (css) =>
        css.replaceAll(/\(position-anchor:\s*none\)/gu, '(position-anchor: never-supported)'),
    });
    for (const name of ['Named', 'Split']) {
      await trigger(page, name).click();
      expect(
        await panel(page, name).evaluate((element) =>
          getComputedStyle(element).getPropertyValue('position-anchor'),
        ),
      ).toMatch(/^--cinder-popover-/u);
      const drawn = await box(panel(page, name));
      const at = await box(trigger(page, name));
      expect(Math.abs(drawn.x - at.x)).toBeLessThanOrEqual(1);
      expectBeside(drawn, at, DESKTOP_WIDTH);
      await page.keyboard.press('Escape');
    }
  });

  for (const state of ['served', 'hydrated'] as const) {
    test(`a badge keeps the trigger's own anchor name, ${state}`, async ({ page }) => {
      const served = await openForHydration(page, { scenario: 'anchors' });
      if (state === 'hydrated') await served.hydrate();
      const at = await box(trigger(page, 'Named'));
      const badge = await box(page.locator('[data-badge]'));
      expect(Math.abs(badge.x - (at.x + at.width))).toBeLessThanOrEqual(1);
      expect(Math.abs(badge.y - at.y)).toBeLessThanOrEqual(1);
    });
  }

  for (const state of ['served', 'hydrated'] as const) {
    test(`in forced colors, a ${state} sheet shows no row above its title`, async ({ page }) => {
      await page.emulateMedia({ forcedColors: 'active' });
      await resizeAndSettle(page, { width: PHONE_WIDTH, height: 360 });
      const served = await openForHydration(page, { scenario: 'long' });
      if (state === 'hydrated') await served.hydrate();
      await trigger(page, 'Rows').click();
      const long = panel(page, 'Every row');
      await expect(long).toBeVisible();
      // Every row in turn passes under the strip between the sheet's edge and its title.
      const shown = await long.evaluate((element) => {
        const title = element.querySelector('.cinder-popover__sheet-title')!;
        let rows = 0;
        for (let at = 0; at <= element.scrollHeight - element.clientHeight; at += 4) {
          element.scrollTop = at;
          const bounds = title.getBoundingClientRect();
          const above = document.elementFromPoint(bounds.x + 8, bounds.y - 4);
          if (above !== title) rows += 1;
        }
        return rows;
      });
      expect(shown).toBe(0);
    });
  }

  /** Walks back from the last row, counting the focused controls the sheet's title lies over. */
  async function coveredOnTheWayBack(page: Page, label: RegExp): Promise<number> {
    const long = page.locator('.cinder-popover').filter({ hasText: label });
    await long.getByRole('button', { name: 'Row 20', exact: true }).focus();
    let covered = 0;
    for (let row = 19; row >= 1; row -= 1) {
      await page.keyboard.press('Shift+Tab');
      await settle(page);
      covered += await page.evaluate(() => {
        const control = document.activeElement!;
        const bounds = control.getBoundingClientRect();
        const top = document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + 1);
        return control === top ? 0 : 1;
      });
    }
    await expect(long.getByRole('button', { name: 'Row 1', exact: true })).toBeFocused();
    return covered;
  }

  for (const { state, scenario, textSize } of [
    { state: 'served', scenario: 'wordy', textSize: '200%' },
    { state: 'hydrated', scenario: 'titled', textSize: '200%' },
    { state: 'hydrated', scenario: 'titled', textSize: '100%' },
  ] as const) {
    test(`Shift+Tab is never under a ${state} sheet's title, ${scenario} at ${textSize}`, async ({
      page,
    }) => {
      await resizeAndSettle(page, { width: PHONE_WIDTH, height: 640 });
      const served = await openForHydration(page, { scenario, textSize });
      if (state === 'hydrated') await served.hydrate();
      await trigger(page, 'Rows').click();
      await settle(page);
      expect(await coveredOnTheWayBack(page, /Every row/u)).toBe(0);
    });
  }

  test('a title that takes more than half its sheet scrolls with the rows', async ({ page }) => {
    await resizeAndSettle(page, { width: PHONE_WIDTH, height: 360 });
    const served = await openForHydration(page, { scenario: 'titled', textSize: '200%' });
    await served.hydrate();
    await trigger(page, 'Rows').click();
    const title = page.locator('.cinder-popover__sheet-title');
    await expect(title).toHaveCSS('position', 'relative');
    expect(await coveredOnTheWayBack(page, /Every row/u)).toBe(0);
    // Given room, and still narrow enough for a sheet, it sticks again.
    await resizeAndSettle(page, { width: 600, height: 1600 });
    await expect(title).toHaveCSS('position', 'sticky');
  });
});
