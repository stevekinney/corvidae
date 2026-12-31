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
  { id: 'actions', name: 'Actions', stops: ['Edit', 'Documentation', 'Name', 'Date', 'Delete'] },
  { id: 'share', name: 'Share', stops: ['Copy address', 'Exports', 'Invite people'] },
] as const;

const SCENARIOS = [
  'menus',
  'corners',
  'long',
  'widths',
  'legacy',
  'wrapped',
  'icons',
  'glyph',
] as const;
type Scenario = (typeof SCENARIOS)[number];
/** The names of the `corners` and `long` menus: top, middle, bottom by left, middle, right. */
const POSITIONS = ['tl', 'tm', 'tr', 'ml', 'mm', 'mr', 'bl', 'bm', 'br'] as const;

const renderedBy = new Map<Scenario, ServerRenderedPage>();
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
  [styles, scripts] = await Promise.all([allComponentStyles(), buildHydration()]);
  for (const scenario of SCENARIOS) {
    renderedBy.set(scenario, await renderServerPage(SOURCE, { scenario }));
  }
  rendered = renderedBy.get('menus')!;
});

type OpenOptions = {
  theme?: ServerRenderedTheme;
  direction?: 'ltr' | 'rtl';
  scenario?: Scenario;
};

async function open(page: Page, options: OpenOptions = {}): Promise<void> {
  // The menus fade and slide in; their boxes are only comparable once they have arrived.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const served = renderedBy.get(options.scenario ?? 'menus')!;
  await openServerRenderedPage(
    page,
    {
      ...served,
      document: (theme) =>
        served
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
          await expect(menu(page, id).locator(':focus')).toHaveAccessibleName(stop);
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

    test('a press on the glyph in a trigger, then Tab, reaches each item', async ({ page }) => {
      await open(page, { scenario: 'glyph' });
      const glyph = await box(trigger(page, 'Glyph').locator('svg').first());
      await page.mouse.click(glyph.x + glyph.width / 2, glyph.y + glyph.height / 2);
      await expect(menu(page, 'glyph')).toBeVisible();
      for (const stop of ['First', 'Second']) {
        await page.keyboard.press('Tab');
        await expect(menu(page, 'glyph').locator(':focus')).toHaveAccessibleName(stop);
      }
    });

    test('a press on the words of a navigation toggle, then Tab, reaches a link', async ({
      page,
    }) => {
      await open(page, { scenario: 'glyph' });
      const words = await box(page.getByRole('button', { name: 'Menu' }).getByText('Menu'));
      await page.mouse.click(words.x + words.width / 2, words.y + words.height / 2);
      await expect(page.getByRole('link', { name: 'Product' })).toBeVisible();
      await page.keyboard.press('Tab');
      await expect(page.getByRole('link', { name: 'Product' })).toBeFocused();
    });

    test('a press in the middle of a select, then Tab, reaches a checkbox', async ({ page }) => {
      await open(page, { scenario: 'glyph' });
      const field = await box(page.locator('#fruit'));
      await page.mouse.click(field.x + field.width / 2, field.y + field.height / 2);
      await expect(page.getByRole('checkbox', { name: 'Apple' })).toBeVisible();
      await page.keyboard.press('Tab');
      await expect(page.getByRole('checkbox', { name: 'Apple' })).toBeFocused();
    });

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
      // Found as a `button` element: with JavaScript off, Firefox cannot read a `tagName`.
      const button = menu(page, 'actions').locator('button', { hasText: 'Archive' });
      const link = menu(page, 'actions').locator('a', { hasText: 'Billing' });
      await trigger(page, 'Actions').click();
      await expect(button).toBeVisible();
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
        // The viewport is set before the page exists: with JavaScript off, Firefox draws no
        // frame a settling resize could wait for.
        test.describe(`at ${width}px, ${direction}`, () => {
          test.use({ viewport: { width, height: 800 } });

          test('each menu opens beside its trigger', async ({ page }) => {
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
              if (width < 640) {
                // A phone menu is docked across the bottom before any script.
                expect(Math.round(panel.y + panel.height)).toBe(800);
                expect(Math.round(panel.width)).toBe(width);
              } else {
                // Directly under or over the trigger, and sharing part of its inline span.
                const gap = Math.min(
                  Math.abs(panel.y - (button.y + button.height)),
                  Math.abs(button.y - (panel.y + panel.height)),
                );
                expect(gap).toBeLessThanOrEqual(8);
                expect(panel.x).toBeLessThan(button.x + button.width);
                expect(panel.x + panel.width).toBeGreaterThan(button.x);
              }
              await page.keyboard.press('Escape');
              await expect(menu(page, id)).toBeHidden();
            }
          });
        });
      }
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
    await page.evaluate((scenario) => window.hydrateMenus!(scenario), options.scenario ?? 'menus');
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
      expect(await box(menu(page, 'actions'))).toEqual(panel);
      if (width < 640) {
        await expect(menu(page, 'actions')).toHaveAttribute('data-cinder-sheet', 'docked');
        expect(Math.round(panel.y + panel.height)).toBe(800);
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
    await expect(menu(page, 'actions').locator(':focus')).toHaveAccessibleName('Name');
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

/** Every box a takeover could move inside a menu, and the indents its script measures. */
async function insides(page: Page, id: string) {
  return menu(page, id).evaluate((panel) => {
    const parts = [
      panel,
      ...panel.querySelectorAll<HTMLElement>(
        '.cinder-dropdown-item, .cinder-dropdown-item__reason, .cinder-dropdown-label',
      ),
    ];
    // To a tenth of a pixel: WebKit's measured indent and its `calc()` differ by 0.002px.
    const round = (value: number) => Math.round(value * 10) / 10;
    return parts.map((part) => {
      const { x, y, width, height } = part.getBoundingClientRect();
      const indent = Number.parseFloat(getComputedStyle(part).paddingInlineStart);
      return [x, y, width, height, indent].map(round).join(' ');
    });
  });
}

/** The items of an open menu that cannot be brought on screen and hit. */
async function unreachable(page: Page, id: string): Promise<string[]> {
  return menu(page, id).evaluate((panel) => {
    const missed: string[] = [];
    for (const option of panel.querySelectorAll<HTMLElement>('[role^="menuitem"]')) {
      option.scrollIntoView({ block: 'nearest' });
      const { top, right, bottom, left, width, height } = option.getBoundingClientRect();
      const hit = document.elementFromPoint(left + width / 2, top + height / 2);
      const inside =
        top >= -0.5 &&
        left >= -0.5 &&
        bottom <= window.innerHeight + 0.5 &&
        right <= window.innerWidth + 0.5;
      if (!inside || !hit || !option.contains(hit)) missed.push(option.textContent.trim());
    }
    return missed;
  });
}

const background = (locator: Locator) =>
  locator.evaluate((element) => getComputedStyle(element).backgroundColor);

test.describe('where a served menu opens', () => {
  for (const width of [640, DESKTOP_WIDTH]) {
    for (const direction of ['ltr', 'rtl'] as const) {
      for (const scenario of ['corners', 'long'] as const) {
        test(`every item can be reached, ${scenario} at ${width}px, ${direction}`, async ({
          page,
        }) => {
          await resizeAndSettle(page, { width, height: 800 });
          await open(page, { scenario, direction });
          const missed: Record<string, string[]> = {};
          for (const position of POSITIONS) {
            await trigger(page, position).click();
            await expect(menu(page, position)).toBeVisible();
            const items = await unreachable(page, position);
            if (items.length > 0) missed[position] = items;
            await page.keyboard.press('Escape');
            await expect(menu(page, position)).toBeHidden();
          }
          expect(missed).toEqual({});
        });
      }
    }
  }

  for (const width of [PHONE_WIDTH, 390]) {
    for (const scenario of ['corners', 'long'] as const) {
      test(`docks across the bottom, ${scenario} at ${width}px`, async ({ page }) => {
        await resizeAndSettle(page, { width, height: 700 });
        await open(page, { scenario });
        for (const position of ['br', 'bl', 'mm'] as const) {
          await trigger(page, position).click();
          await expect(menu(page, position)).toBeVisible();
          const panel = await box(menu(page, position));
          expect(Math.round(panel.x)).toBe(0);
          expect(Math.round(panel.width)).toBe(width);
          expect(Math.round(panel.y + panel.height)).toBe(700);
          expect(await unreachable(page, position)).toEqual([]);
          await page.keyboard.press('Escape');
          await expect(menu(page, position)).toBeHidden();
        }
      });
    }
  }
});

/** Whether the menu hangs under its button, as a menu that is not docked does. */
async function expectBesideButton(page: Page, id: string, name: string): Promise<void> {
  const button = await box(trigger(page, name));
  const panel = await box(menu(page, id));
  expect(panel.width).toBeLessThan(page.viewportSize()!.width);
  expect(Math.abs(panel.y - (button.y + button.height))).toBeLessThan(8);
}

test.describe('at the sheet width itself, and inside a wrapper', () => {
  test('at exactly 640px a served menu opens at its button, as with the script', async ({
    page,
  }) => {
    await resizeAndSettle(page, { width: 640, height: 800 });
    const served = await openForHydration(page);
    await trigger(page, 'Actions').click();
    await expect(menu(page, 'actions')).toBeVisible();
    await expectBesideButton(page, 'actions', 'Actions');
    await served.hydrate();
    await expectBesideButton(page, 'actions', 'Actions');
    await expect(menu(page, 'actions')).not.toHaveAttribute('data-cinder-sheet');
  });

  test('a menu inside a wrapper docks before the script, and its button fills', async ({
    page,
  }) => {
    await resizeAndSettle(page, { width: 390, height: 800 });
    const served = await openForHydration(page, { scenario: 'wrapped' });
    const button = trigger(page, 'Wrapped');
    const closed = await background(button);
    await button.click();
    await expect(menu(page, 'wrapped')).toBeVisible();
    await settle(page);
    const panel = await box(menu(page, 'wrapped'));
    expect([panel.x, panel.width, panel.y + panel.height].map(Math.round)).toEqual([0, 390, 800]);
    await page.mouse.move(1, 1);
    await expect.poll(() => background(button)).not.toBe(closed);
    await served.hydrate();
    expect(await box(menu(page, 'wrapped'))).toEqual(panel);
    expect(served.warnings).toEqual([]);
  });

  for (const size of [14, 16, 20]) {
    for (const width of [390, DESKTOP_WIDTH]) {
      test(`text stays put beside a ${size}px icon at ${width}px`, async ({ page }) => {
        await resizeAndSettle(page, { width, height: 800 });
        const served = await openForHydration(page, { scenario: 'icons' });
        await trigger(page, `${size}px`).click();
        await expect(menu(page, `size-${size}`)).toBeVisible();
        const before = await insides(page, `size-${size}`);
        await served.hydrate();
        expect(await insides(page, `size-${size}`)).toEqual(before);
      });
    }
  }
});

test.describe('the takeover of an open menu', () => {
  for (const width of [PHONE_WIDTH, 390, DESKTOP_WIDTH]) {
    for (const direction of ['ltr', 'rtl'] as const) {
      test(`moves nothing inside it at ${width}px, ${direction}`, async ({ page }) => {
        await resizeAndSettle(page, { width, height: 800 });
        const served = await openForHydration(page, { direction });
        await trigger(page, 'Actions').click();
        await expect(menu(page, 'actions')).toBeVisible();
        const before = await insides(page, 'actions');
        await served.hydrate();
        expect(await insides(page, 'actions')).toEqual(before);
        expect(served.warnings).toEqual([]);
      });
    }

    test(`a press that starts before it hits its item at ${width}px`, async ({ page }) => {
      await resizeAndSettle(page, { width, height: 800 });
      const served = await openForHydration(page);
      await trigger(page, 'Actions').click();
      const link = await box(item(page, 'actions', 'Documentation'));
      await page.mouse.move(link.x + link.width / 2, link.y + link.height / 2);
      await page.mouse.down();
      await served.hydrate();
      await page.mouse.up();
      await expect(page).toHaveURL(/#documentation$/);
    });
  }

  for (const scenario of ['corners', 'long'] as const) {
    test(`leaves a ${scenario} menu where it was fitted`, async ({ page }) => {
      await resizeAndSettle(page, { width: DESKTOP_WIDTH, height: 800 });
      const served = await openForHydration(page, { scenario });
      await trigger(page, 'br').click();
      await expect(menu(page, 'br')).toBeVisible();
      const panel = await box(menu(page, 'br'));
      await served.hydrate();
      expect(await box(menu(page, 'br'))).toEqual(panel);
      // Once it closes it is a scripted menu like any other.
      await page.keyboard.press('Escape');
      await expect(menu(page, 'br')).not.toHaveAttribute('data-cinder-served');
      expect(served.warnings).toEqual([]);
    });
  }

  test('a width of its own leaves an open menu where it is until it closes', async ({ page }) => {
    await resizeAndSettle(page, { width: 800, height: 800 });
    const served = await openForHydration(page, { scenario: 'widths' });
    await trigger(page, 'Own width').click();
    const panel = await box(menu(page, 'own'));
    await served.hydrate();
    expect(await box(menu(page, 'own'))).toEqual(panel);
    await expect(menu(page, 'own')).not.toHaveAttribute('data-cinder-sheet');

    await page.keyboard.press('Escape');
    await expect(menu(page, 'own')).toBeHidden();
    await trigger(page, 'Own width').click();
    await expect(menu(page, 'own')).toHaveAttribute('data-cinder-sheet', 'docked');
    expect(served.warnings).toEqual([]);
  });

  test('sheetBelow false never docks, served or hydrated', async ({ page }) => {
    await resizeAndSettle(page, { width: 390, height: 800 });
    const served = await openForHydration(page, { scenario: 'widths' });
    await trigger(page, 'Never docks').click();
    const panel = await box(menu(page, 'never'));
    expect(panel.width).toBeLessThan(390);
    await served.hydrate();
    expect(await box(menu(page, 'never'))).toEqual(panel);
    await page.keyboard.press('Escape');
    await trigger(page, 'Never docks').click();
    await expect(menu(page, 'never')).not.toHaveAttribute('data-cinder-sheet');
    expect(served.warnings).toEqual([]);
  });

  for (const width of [390, DESKTOP_WIDTH]) {
    test(`an open menu shows on its button at ${width}px`, async ({ page }) => {
      await resizeAndSettle(page, { width, height: 800 });
      const served = await openForHydration(page);
      const button = trigger(page, 'Actions');
      const closed = await background(button);
      // The pointer stays on the button, so its hover fill is in play too.
      await button.click();
      await expect(menu(page, 'actions')).toBeVisible();
      await settle(page);
      await expect.poll(() => background(button)).not.toBe(closed);
      const opened = await background(button);
      await served.hydrate();
      expect(await background(button)).toBe(opened);
      await page.mouse.move(1, 1);
      await expect.poll(() => background(button)).toBe(opened);
    });
  }
});

test.describe('a legacy menu served open', () => {
  const panel = (page: Page) => page.locator('.cinder-dropdown__menu');
  const link = (page: Page) => page.getByRole('menuitem', { name: 'Open the page' });

  for (const javaScriptEnabled of [false, true]) {
    test.describe(`JavaScript ${javaScriptEnabled ? 'on' : 'off'}`, () => {
      test.use({ javaScriptEnabled });

      test('is open, and its link is followed', async ({ page }) => {
        await open(page, { scenario: 'legacy' });
        await expect(panel(page)).toBeVisible();
        await link(page).click();
        await expect(page).toHaveURL(/#legacy-link$/);
      });
    });
  }

  for (const width of [320, 375]) {
    test.describe(`on a phone without a script at ${width}px`, () => {
      // Set for the context, since a page without scripts cannot wait for a resize to settle.
      test.use({ javaScriptEnabled: false, viewport: { width, height: 700 } });

      test('stays at its button and leaves the footer to be pressed', async ({ page }) => {
        await open(page, { scenario: 'legacy' });
        await expect(panel(page)).toBeVisible();
        await page.getByRole('link', { name: 'Contact' }).click();
        await expect(page).toHaveURL(/#footer$/);
      });
    });
  }

  for (const width of [375, DESKTOP_WIDTH]) {
    test(`keeps its element and focus through hydration at ${width}px`, async ({ page }) => {
      await resizeAndSettle(page, { width, height: 800 });
      const served = await openForHydration(page, { scenario: 'legacy' });
      await link(page).focus();
      const before = await box(panel(page));
      await served.hydrate();
      await expect(link(page)).toBeFocused();
      await expect(panel(page)).toHaveAttribute('data-served', '');
      // A phone's menu docks when the script arrives; a wide one stays where it was.
      if (width < 640) {
        await expect(panel(page)).toHaveAttribute('data-cinder-sheet', 'docked');
      } else {
        expect(await box(panel(page))).toEqual(before);
      }
      await page.keyboard.press('Escape');
      await expect(panel(page)).toBeHidden();
      // From then on the popover takes it, as for any other.
      await page.getByRole('button', { name: 'Legacy' }).click();
      await expect(panel(page)).toBeVisible();
      await expect(panel(page)).toHaveAttribute('popover', 'auto');
      expect(served.warnings).toEqual([]);
    });
  }

  test('with nobody in it, is taken over open', async ({ page }) => {
    const served = await openForHydration(page, { scenario: 'legacy' });
    await served.hydrate();
    await expect(panel(page)).toBeVisible();
    await expect(panel(page)).toHaveAttribute('popover', 'auto');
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
    for (const width of [PHONE_WIDTH, 375, 390, 640, DESKTOP_WIDTH]) {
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

  for (const width of [375, 640]) {
    test(`legacy menu served open at ${width}px`, async ({ page }, testInfo) => {
      await resizeAndSettle(page, { width, height: 640 });
      await open(page, { scenario: 'legacy' });
      await expect(page.locator('.cinder-dropdown__menu')).toBeVisible();
      await capture(page, testInfo, `legacy-${width}`);
    });
  }

  for (const scenario of ['corners', 'long'] as const) {
    for (const width of [390, DESKTOP_WIDTH]) {
      test(`${scenario} menu from the bottom right at ${width}px`, async ({ page }, testInfo) => {
        await resizeAndSettle(page, { width, height: 640 });
        await open(page, { scenario });
        await trigger(page, 'br').click();
        await expect(menu(page, 'br')).toBeVisible();
        await capture(page, testInfo, `${scenario}-${width}`);
      });
    }
  }
});
