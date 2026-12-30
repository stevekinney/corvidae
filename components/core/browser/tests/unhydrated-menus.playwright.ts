/// <reference lib="dom" />
/**
 * COR-3654: `Dropdown` and `DropdownMenu` keep their items in the server HTML, in a native popover
 * the trigger opens. `server-rendered/unhydrated-menus.svelte` is served with every script removed,
 * once with JavaScript off and once with it on, so nothing that only works with scripting disabled
 * can pass. The other half hydrates that same page, after a person has already acted on it.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

import { buildBrowser } from '@lostgradient/testing';
import { FIXTURE_ORIGIN } from '@lostgradient/testing/browser/fixture-port';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import {
  openServerRenderedPage,
  renderServerPage,
  type ServerRenderedPage,
  type ServerRenderedTheme,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';
import { allComponentStyles } from '../../../examples/browser/fixture-support/scripts/unhydrated-contract.ts';

const SOURCE = new URL('./server-rendered/unhydrated-menus.svelte', import.meta.url).pathname;
const PATH = '/server-rendered/unhydrated-menus';
const images =
  'components/examples/browser/fixture-support/test-results/fixture-screenshots/unhydrated-menus';
const PHONE_WIDTH = 320;
const DESKTOP_WIDTH = 1280;

const MENUS = [
  { id: 'actions', name: 'Actions', stops: ['Edit', 'Documentation', 'Delete'] },
  { id: 'share', name: 'Share', stops: ['Copy address', 'Exports', 'Invite people'] },
] as const;

let rendered: ServerRenderedPage;
let styles: string;
/** The client build of `hydrate-unhydrated-menus.ts`. */
let scripts: { path: string; body: Buffer }[] = [];

async function buildHydration() {
  const directory = await mkdtemp(join(tmpdir(), 'cinder-hydrate-menus-'));
  try {
    const entry = new URL('./server-rendered/hydrate-unhydrated-menus.ts', import.meta.url)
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
  [rendered, styles, scripts] = await Promise.all([
    renderServerPage(SOURCE),
    allComponentStyles(),
    buildHydration(),
  ]);
});

async function open(
  page: Page,
  options: { theme?: ServerRenderedTheme; direction?: 'ltr' | 'rtl' } = {},
): Promise<void> {
  // The menus fade and slide in; their boxes are only comparable once they have arrived.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openServerRenderedPage(
    page,
    {
      ...rendered,
      document: (theme) =>
        rendered
          .document(theme)
          .replace('</head>', () => `<style>${styles}</style></head>`)
          .replace('<html', `<html dir="${options.direction ?? 'ltr'}"`),
    },
    { path: PATH, ...(options.theme ? { theme: options.theme } : {}) },
  );
}

const trigger = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const menu = (page: Page, id: string) => page.locator(`#${id}-menu`);
const item = (page: Page, id: string, name: string) =>
  menu(page, id).getByRole('menuitem', { name, exact: true });
const isShowing = (element: Locator) => element.evaluate((node) => node.matches(':popover-open'));

async function box(locator: Locator) {
  const bounds = await locator.boundingBox();
  if (!bounds) throw new Error('Expected a drawn box');
  return bounds;
}

/** The boxes of both triggers and the size of the page. */
async function layout(page: Page) {
  return {
    actions: await box(trigger(page, 'Actions')),
    share: await box(trigger(page, 'Share')),
    page: await page.evaluate(() => ({
      width: document.documentElement.scrollWidth,
      height: document.documentElement.scrollHeight,
    })),
  };
}

for (const javaScriptEnabled of [false, true]) {
  test.describe(`unhydrated, JavaScript ${javaScriptEnabled ? 'on' : 'off'}`, () => {
    test.use({ javaScriptEnabled });

    for (const { id, name, stops } of MENUS) {
      for (const gesture of ['pointer', 'Enter', 'Space'] as const) {
        test(`${name} opens by ${gesture}`, async ({ page }) => {
          await open(page);
          await expect(menu(page, id)).toBeHidden();
          if (gesture === 'pointer') await trigger(page, name).click();
          else {
            await trigger(page, name).focus();
            await page.keyboard.press(gesture);
          }
          await expect(menu(page, id)).toBeVisible();
        });
      }

      test(`${name} reaches every enabled item with Tab and closes with Escape`, async ({
        page,
      }) => {
        await open(page);
        await trigger(page, name).focus();
        await page.keyboard.press('Enter');
        for (const stop of stops) {
          await page.keyboard.press('Tab');
          await expect(item(page, id, stop)).toBeFocused();
        }
        await page.keyboard.press('Escape');
        await expect(menu(page, id)).toBeHidden();
        await expect(trigger(page, name)).toBeFocused();
      });

      test(`${name} closes on a click outside`, async ({ page }) => {
        await open(page);
        await trigger(page, name).click();
        await expect(menu(page, id)).toBeVisible();
        await page.getByRole('heading', { name: 'Project settings' }).click();
        await expect(menu(page, id)).toBeHidden();
      });
    }

    test('an item with a destination is followed', async ({ page }) => {
      await open(page);
      await trigger(page, 'Actions').click();
      await item(page, 'actions', 'Documentation').click();
      await expect(page).toHaveURL(/#documentation$/);

      await trigger(page, 'Share').focus();
      await page.keyboard.press('Enter');
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(/#exports$/);
    });

    test('a disabled button and a disabled link are served out of the tab order', async ({
      page,
    }) => {
      await open(page);
      const button = item(page, 'actions', 'Archive');
      const link = menu(page, 'actions').locator('a', { hasText: 'Billing' });
      await trigger(page, 'Actions').click();
      await expect(button).toHaveJSProperty('tagName', 'BUTTON');
      await expect(button).toHaveAttribute('tabindex', '-1');
      await expect(button).toHaveAttribute('aria-disabled', 'true');
      await expect(link).toHaveAttribute('href', '#billing');
      await expect(link).toHaveAttribute('tabindex', '-1');
      await expect(link).toHaveAttribute('aria-disabled', 'true');
      await expect(item(page, 'actions', 'Edit')).not.toHaveAttribute('tabindex');
    });

    test('in forced colors a disabled item does not look like an enabled one', async ({ page }) => {
      await page.emulateMedia({ forcedColors: 'active' });
      await open(page);
      await trigger(page, 'Actions').click();
      const color = (locator: Locator) =>
        locator.evaluate((element) => getComputedStyle(element).color);
      for (const [disabled, enabled] of [
        ['Archive', 'Edit'],
        ['Billing', 'Documentation'],
      ] as const) {
        const off = menu(page, 'actions').getByRole('menuitem', { name: disabled, exact: true });
        expect(await color(off)).not.toBe(await color(item(page, 'actions', enabled)));
      }
    });

    test('a served trigger says nothing about whether its menu is open', async ({ page }) => {
      await open(page);
      for (const { id, name } of MENUS) {
        await expect(trigger(page, name)).not.toHaveAttribute('aria-expanded');
        await expect(trigger(page, name)).toHaveAttribute('popovertarget', `${id}-menu`);
      }
    });

    test('where anchor positioning is missing, each menu opens on screen', async ({ page }) => {
      // Every stylesheet's anchor query is answered as a browser without it would answer.
      const withoutAnchoring = (css: string) =>
        css.replaceAll(/anchor-name:\s*--x/gu, 'cinder-no-anchor:--x');
      await page.route('**/*.css', async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, body: withoutAnchoring(await response.text()) });
      });
      await openServerRenderedPage(
        page,
        {
          ...rendered,
          document: () =>
            rendered
              .document()
              .replace('</head>', () => `<style>${withoutAnchoring(styles)}</style></head>`),
        },
        { path: PATH },
      );
      const viewport = page.viewportSize()!;
      for (const { id, name } of MENUS) {
        await trigger(page, name).click();
        await expect(menu(page, id)).toBeVisible();
        const panel = await box(menu(page, id));
        // In the middle of the screen, not anchored to the trigger.
        expect(Math.abs(panel.x + panel.width / 2 - viewport.width / 2)).toBeLessThanOrEqual(2);
        expect(Math.abs(panel.y + panel.height / 2 - viewport.height / 2)).toBeLessThanOrEqual(2);
        await page.keyboard.press('Escape');
        await expect(menu(page, id)).toBeHidden();
      }
    });

    for (const width of [PHONE_WIDTH, DESKTOP_WIDTH]) {
      for (const direction of ['ltr', 'rtl'] as const) {
        test(`each menu opens beside its trigger at ${width}px, ${direction}`, async ({ page }) => {
          await resizeAndSettle(page, { width, height: 800 });
          await open(page, { direction });
          for (const { id, name } of MENUS) {
            await trigger(page, name).click();
            await expect(menu(page, id)).toBeVisible();
            const button = await box(trigger(page, name));
            const panel = await box(menu(page, id));
            expect(panel.x).toBeGreaterThanOrEqual(0);
            expect(panel.x + panel.width).toBeLessThanOrEqual(width);
            expect(panel.y).toBeGreaterThanOrEqual(0);
            expect(panel.y + panel.height).toBeLessThanOrEqual(800);
            // Directly under or over the trigger, and sharing part of its inline span.
            const gap = Math.min(
              Math.abs(panel.y - (button.y + button.height)),
              Math.abs(button.y - (panel.y + panel.height)),
            );
            expect(gap).toBeLessThanOrEqual(8);
            expect(panel.x).toBeLessThan(button.x + button.width);
            expect(panel.x + panel.width).toBeGreaterThan(button.x);
            await page.keyboard.press('Escape');
            await expect(menu(page, id)).toBeHidden();
          }
        });
      }
    }
  });
}

/** The served page with its hydration script loaded but not yet run. */
async function openForHydration(
  page: Page,
  options: { theme?: ServerRenderedTheme; direction?: 'ltr' | 'rtl' } = {},
) {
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
  await page.addScriptTag({ url: '/hydrate-unhydrated-menus.js', type: 'module' });
  await page.waitForFunction(() => window.hydrateMenus !== undefined);
  // Every `toggle` either menu fires from here on, and a mark that shows the element survived.
  await page.evaluate(() => {
    for (const element of document.querySelectorAll<HTMLElement>('[role="menu"]')) {
      element.dataset['served'] = '';
      element.addEventListener('toggle', (event) => {
        document.body.dataset['toggles'] =
          `${document.body.dataset['toggles'] ?? ''}${event.newState} `;
      });
    }
  });

  /** Runs the script, then waits past the frames any queued `toggle` and focus move need. */
  async function hydrate(): Promise<void> {
    await page.evaluate(() => window.hydrateMenus!());
    await settle(page);
  }

  async function toggles(): Promise<string> {
    return page.evaluate(() => (document.body.dataset['toggles'] ?? '').trim());
  }

  return { hydrate, toggles, warnings };
}

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
}

test.describe('hydration', () => {
  for (const width of [PHONE_WIDTH, DESKTOP_WIDTH]) {
    test(`changes no box of a closed menu's page at ${width}px`, async ({ page }) => {
      await resizeAndSettle(page, { width, height: 800 });
      const served = await openForHydration(page);
      const before = await layout(page);
      await served.hydrate();
      expect(await layout(page)).toEqual(before);
      for (const { id, name } of MENUS) {
        await expect(menu(page, id)).toBeHidden();
        await expect(menu(page, id)).toHaveAttribute('data-served', '');
        await expect(trigger(page, name)).toHaveAttribute('aria-expanded', 'false');
      }
      expect(await served.toggles()).toBe('');
      expect(served.warnings).toEqual([]);
    });

    test(`leaves a menu opened before it open at ${width}px`, async ({ page }) => {
      await resizeAndSettle(page, { width, height: 800 });
      const served = await openForHydration(page);
      await trigger(page, 'Actions').click();
      await expect(menu(page, 'actions')).toBeVisible();
      const before = await layout(page);
      const panel = await box(menu(page, 'actions'));
      await page.evaluate(() => (document.body.dataset['toggles'] = ''));
      await served.hydrate();

      expect(await isShowing(menu(page, 'actions'))).toBe(true);
      await expect(menu(page, 'actions')).toHaveAttribute('data-served', '');
      await expect(trigger(page, 'Actions')).toHaveAttribute('aria-expanded', 'true');
      expect(await layout(page)).toEqual(before);
      if (width >= 640) expect(await box(menu(page, 'actions'))).toEqual(panel);
      else {
        await expect(menu(page, 'actions')).toHaveAttribute('data-cinder-sheet', 'docked');
        const docked = await box(menu(page, 'actions'));
        expect(Math.round(docked.y + docked.height)).toBe(800);
      }
      expect(await served.toggles()).toBe('');

      await page.keyboard.press('Escape');
      await expect(menu(page, 'actions')).toBeHidden();
      await expect(trigger(page, 'Actions')).toHaveAttribute('aria-expanded', 'false');
      await expect(trigger(page, 'Actions')).toBeFocused();
      await settle(page);
      expect(await served.toggles()).toBe('closed');
      expect(served.warnings).toEqual([]);
    });
  }

  test('leaves focus on the trigger of a menu opened by keyboard', async ({ page }) => {
    const served = await openForHydration(page);
    await trigger(page, 'Share').focus();
    await page.keyboard.press('Enter');
    await expect(menu(page, 'share')).toBeVisible();
    await served.hydrate();
    await expect(trigger(page, 'Share')).toBeFocused();
    await expect(trigger(page, 'Share')).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Escape');
    await expect(menu(page, 'share')).toBeHidden();
    await expect(trigger(page, 'Share')).toBeFocused();
    expect(served.warnings).toEqual([]);
  });

  test('leaves focus on an item, which becomes the one in the tab order', async ({ page }) => {
    const served = await openForHydration(page);
    await trigger(page, 'Actions').focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await expect(item(page, 'actions', 'Documentation')).toBeFocused();
    await served.hydrate();

    await expect(item(page, 'actions', 'Documentation')).toBeFocused();
    await expect(item(page, 'actions', 'Documentation')).toHaveAttribute('tabindex', '0');
    await expect(menu(page, 'actions').locator('[tabindex="0"]')).toHaveCount(1);
    await page.keyboard.press('ArrowDown');
    await expect(item(page, 'actions', 'Delete')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu(page, 'actions')).toBeHidden();
    await expect(trigger(page, 'Actions')).toBeFocused();
    expect(served.warnings).toEqual([]);
  });

  test('keeps focus when the menu opened in the same task, its toggle still queued', async ({
    page,
  }) => {
    const served = await openForHydration(page);
    await page.evaluate(() => {
      const button = document.querySelector<HTMLButtonElement>('[popovertarget="actions-menu"]')!;
      button.focus();
      button.click();
      window.hydrateMenus!();
    });
    await expect(trigger(page, 'Actions')).toHaveAttribute('aria-expanded', 'true');
    await settle(page);
    await expect(trigger(page, 'Actions')).toBeFocused();
    expect(await isShowing(menu(page, 'actions'))).toBe(true);
    expect(await served.toggles()).toBe('open');
    await page.keyboard.press('Escape');
    await expect(menu(page, 'actions')).toBeHidden();

    // The next open is a person's own, so it takes them to the first item as ever.
    await trigger(page, 'Actions').click();
    await expect(item(page, 'actions', 'Edit')).toBeFocused();
    expect(served.warnings).toEqual([]);
  });

  for (const dismissal of ['Escape', 'a click outside'] as const) {
    test(`stays closed after ${dismissal} just before it`, async ({ page }) => {
      const served = await openForHydration(page);
      await trigger(page, 'Actions').click();
      await expect(menu(page, 'actions')).toBeVisible();
      if (dismissal === 'Escape') await page.keyboard.press('Escape');
      else await page.getByRole('heading', { name: 'Project settings' }).click();
      await expect(menu(page, 'actions')).toBeHidden();
      await served.hydrate();
      await expect(menu(page, 'actions')).toBeHidden();
      await expect(trigger(page, 'Actions')).toHaveAttribute('aria-expanded', 'false');
      expect(served.warnings).toEqual([]);
    });
  }

  test('stays closed when the close is still queued as it starts', async ({ page }) => {
    const served = await openForHydration(page);
    await trigger(page, 'Actions').click();
    await page.evaluate(() => {
      document.querySelector<HTMLElement>('#actions-menu')!.hidePopover();
      window.hydrateMenus!();
    });
    await settle(page);
    await expect(menu(page, 'actions')).toBeHidden();
    await expect(trigger(page, 'Actions')).toHaveAttribute('aria-expanded', 'false');
    await trigger(page, 'Actions').click();
    await expect(item(page, 'actions', 'Edit')).toBeFocused();
    expect(served.warnings).toEqual([]);
  });
});

/** Takes a feature away before hydration, as an older browser would lack it. */
const STUBS = {
  showPopover: () => {
    Reflect.deleteProperty(HTMLElement.prototype, 'showPopover');
  },
  'CSS anchoring': () => {
    const supports = CSS.supports.bind(CSS);
    CSS.supports = (property: string, value?: string) => {
      if (`${property}${value ?? ''}`.includes('anchor')) return false;
      return value === undefined ? supports(property) : supports(property, value);
    };
  },
};

test.describe('hydration where a feature is missing', () => {
  for (const [feature, stub] of Object.entries(STUBS)) {
    test(`without ${feature}, the menu opens and closes by script`, async ({ page }) => {
      const served = await openForHydration(page);
      await page.evaluate(stub);
      await served.hydrate();
      await expect(menu(page, 'actions')).toHaveCount(0);

      await trigger(page, 'Actions').click();
      await expect(menu(page, 'actions')).toBeVisible();
      await expect(menu(page, 'actions')).not.toHaveAttribute('popover');
      await expect(trigger(page, 'Actions')).toHaveAttribute('aria-expanded', 'true');
      // Where focus lands on opening is left unasserted: this fallback leaves it on the trigger,
      // with these changes or without them.
      await page.keyboard.press('Escape');
      await expect(menu(page, 'actions')).toHaveCount(0);
      await expect(trigger(page, 'Actions')).toBeFocused();

      await trigger(page, 'Actions').click();
      await expect(menu(page, 'actions')).toBeVisible();
      await page.getByRole('heading', { name: 'Project settings' }).click();
      await expect(menu(page, 'actions')).toHaveCount(0);
      expect(served.warnings).toEqual([]);
    });
  }

  test('a menu already open without CSS anchoring stays put until it closes', async ({ page }) => {
    const served = await openForHydration(page);
    await trigger(page, 'Actions').focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    await expect(item(page, 'actions', 'Edit')).toBeFocused();
    await page.evaluate(STUBS['CSS anchoring']);
    await served.hydrate();

    expect(await isShowing(menu(page, 'actions'))).toBe(true);
    await expect(menu(page, 'actions')).toHaveAttribute('data-served', '');
    await expect(item(page, 'actions', 'Edit')).toBeFocused();
    await expect(trigger(page, 'Actions')).toHaveAttribute('aria-expanded', 'true');

    await page.keyboard.press('Escape');
    await expect(menu(page, 'actions')).toHaveCount(0);
    await expect(trigger(page, 'Actions')).toBeFocused();
    await trigger(page, 'Actions').click();
    await expect(menu(page, 'actions')).toBeVisible();
    await expect(menu(page, 'actions')).not.toHaveAttribute('popover');
    expect(served.warnings).toEqual([]);
  });
});

/** A screenshot for design review, in the folder the browser workflow uploads. */
async function capture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  // `rootDir` is the repository: the config's `testDir`.
  const path = resolve(testInfo.config.rootDir, images, `${name}.png`);
  await page.screenshot({ path, animations: 'disabled' });
  await testInfo.attach(name, { path, contentType: 'image/png' });
}

const APPEARANCES = [
  { label: 'light', theme: 'light', direction: 'ltr', forcedColors: 'none' },
  { label: 'dark', theme: 'dark', direction: 'ltr', forcedColors: 'none' },
  { label: 'forced-colors', theme: 'light', direction: 'ltr', forcedColors: 'active' },
  { label: 'rtl', theme: 'light', direction: 'rtl', forcedColors: 'none' },
] as const;

test.describe('design review captures, unhydrated menus', () => {
  for (const { label, theme, direction, forcedColors } of APPEARANCES) {
    for (const width of [PHONE_WIDTH, 390, DESKTOP_WIDTH]) {
      test(`${label} at ${width}px`, async ({ page }, testInfo) => {
        await resizeAndSettle(page, { width, height: 640 });
        await page.emulateMedia({ forcedColors });
        const served = await openForHydration(page, { theme, direction });
        await trigger(page, 'Actions').focus();
        await page.keyboard.press('Enter');
        await page.keyboard.press('Tab');
        await expect(item(page, 'actions', 'Edit')).toBeFocused();
        await capture(page, testInfo, `${label}-${width}-before`);
        await served.hydrate();
        await capture(page, testInfo, `${label}-${width}-after`);
      });
    }
  }
});
