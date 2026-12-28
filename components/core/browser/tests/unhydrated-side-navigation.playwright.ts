/// <reference lib="dom" />
/**
 * COR-3469: Sidebar, a collapsible SideNavigationGroup and MegaMenu keep their links in the server
 * HTML, and a page that is never hydrated opens them. `server-rendered/side-navigation.svelte` is
 * served with every script removed, once with JavaScript off and once with it on, so nothing that
 * only works with scripting disabled can pass. The hydrated half measures the `sidebar` fixture.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

import { buildBrowser } from '@lostgradient/testing';
import { FIXTURE_ORIGIN } from '@lostgradient/testing/browser/fixture-port';
import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import {
  expect,
  test,
  type Browser,
  type Locator,
  type Page,
  type TestInfo,
} from '@playwright/test';
import {
  openServerRenderedPage,
  renderServerPage,
  type ServerRenderedPage,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';

const SOURCE = new URL('./server-rendered/side-navigation.svelte', import.meta.url).pathname;
const SIDEBAR_SOURCE = new URL('../fixtures/sidebar.svelte', import.meta.url).pathname;
const PATH = '/server-rendered/side-navigation';
const images =
  'components/examples/browser/fixture-support/test-results/fixture-screenshots/unhydrated-side-navigation';
const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 900 };
const MENU_LINKS = ['#components', '#tokens', '#ui', '#apis', '#docs', '#about', '#help'] as const;

let rendered: ServerRenderedPage;
let sidebarPage: ServerRenderedPage;

/** The client build of `hydrate-sidebar.ts`: its script and the styles it brings. */
let clientOutputs: { path: string; type: string; body: Buffer }[] = [];

async function buildHydration() {
  const directory = await mkdtemp(join(tmpdir(), 'cinder-hydrate-sidebar-'));
  try {
    const entry = new URL('./server-rendered/hydrate-sidebar.ts', import.meta.url).pathname;
    const result = await buildBrowser({
      entrypoints: [entry],
      outdir: directory,
      development: true,
    });
    return await Promise.all(
      result.outputs.map(async (output) => ({
        path: output.path,
        type: output.type,
        body: Buffer.from(await output.arrayBuffer()),
      })),
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test.beforeAll(async () => {
  rendered = await renderServerPage(SOURCE);
  sidebarPage = await renderServerPage(SIDEBAR_SOURCE);
  clientOutputs = await buildHydration();
});

/** A full-page image for design review, in the folder the browser workflow uploads. */
async function capture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  // `screenshot` waits for the fonts itself; asking the page to would hang Firefox with script off.
  // `rootDir` is the repository: the config's `testDir`.
  const path = resolve(testInfo.config.rootDir, images, `${name}.png`);
  await page.screenshot({ path, animations: 'disabled' });
  await testInfo.attach(name, { path, contentType: 'image/png' });
}

/**
 * A link inside a closed section is not drawn. `toBeHidden` cannot say so in WebKit, which keeps a
 * box for what `::details-content` skips, so the browser is asked whether it renders the link.
 */
async function expectUndrawn(link: Locator): Promise<void> {
  await expect.poll(() => link.evaluate((element) => element.checkVisibility())).toBe(false);
}

function triggers(menu: Locator): Locator {
  return menu.locator('.cinder-mega-menu__trigger');
}

async function boxes(locator: Locator) {
  const elements = await locator.all();
  return Promise.all(elements.map((element) => element.boundingBox()));
}

for (const javaScriptEnabled of [false, true]) {
  test.describe(`unhydrated, JavaScript ${javaScriptEnabled ? 'on' : 'off'}`, () => {
    // The viewport is stated here, not resized to: a resize waits on the page's own callbacks, which
    // Firefox never runs for a page whose script is off.
    test.use({ javaScriptEnabled, viewport: PHONE });

    test.beforeEach(async ({ page }) => {
      await openServerRenderedPage(page, rendered, { path: PATH });
    });

    test('a popovertarget button opens the sidebar, Tab reaches each link, Escape closes it', async ({
      page,
    }) => {
      // No slide: with the page's script off, Chromium never fires a timer the page sets, and
      // Playwright sets one before it tries a third time at a click on something still moving, so a
      // click that found the sliding drawer unsettled twice hung until the test timed out
      // (COR-3667).
      await page.emulateMedia({ reducedMotion: 'reduce' });
      const sidebar = page.locator('#app-sidebar');
      await expect(sidebar).toBeHidden();
      await page.getByRole('button', { name: 'Menu' }).click();
      await expect(sidebar).toBeVisible();

      for (const name of ['Dashboard', 'Projects', 'Reports']) {
        const link = sidebar.getByRole('link', { name });
        // The close button comes first, so a few presses reach the first link.
        for (let presses = 0; presses < 4; presses += 1) {
          if (await link.evaluate((element) => element === document.activeElement)) break;
          await page.keyboard.press('Tab');
        }
        await expect(link).toBeFocused();
      }

      await sidebar.getByRole('link', { name: 'Projects' }).click();
      await expect(page).toHaveURL(/#projects$/u);
      await page.keyboard.press('Escape');
      await expect(sidebar).toBeHidden();
    });

    test('a drawer served collapsed draws its words, not the icon rail', async ({ page }) => {
      await page.getByRole('button', { name: 'Open rail' }).click();
      const sidebar = page.locator('#rail-sidebar');
      await expect(sidebar).toBeVisible();

      for (const name of ['Inbox', 'Sent']) {
        const link = sidebar.getByRole('link', { name });
        // The rail sets `font-size: 0` and clips a label to one pixel.
        await expect(link).not.toHaveCSS('font-size', '0px');
        expect((await link.getByText(name).boundingBox())!.width).toBeGreaterThan(10);
      }
      await expect(sidebar.locator('.cinder-side-navigation-item__monogram').first()).toBeHidden();
      await expect(sidebar.getByText('Archive', { exact: true })).toBeVisible();
    });

    test('a closed group opens by pointer, Enter and Space', async ({ page }) => {
      const group = page.getByTestId('group');
      const summary = group.locator('summary');
      const link = group.getByRole('link', { name: 'General' });
      await expect(link).toBeHidden();

      await summary.click();
      await expect(link).toBeVisible();
      await summary.click();
      await expect(link).toBeHidden();

      for (const key of ['Enter', 'Space']) {
        await summary.focus();
        await page.keyboard.press(key);
        await expect(link).toBeVisible();
        await page.keyboard.press(key);
        await expect(link).toBeHidden();
      }
    });

    for (const placement of ['inline', 'overlay'] as const) {
      test(`every ${placement} menu link is served, and one section is open at a time`, async ({
        page,
      }) => {
        const menu = page.getByTestId(placement);
        for (const href of MENU_LINKS) {
          await expect(menu.locator(`a[href="${href}"]`)).toHaveCount(1);
          await expectUndrawn(menu.locator(`a[href="${href}"]`));
        }

        const trigger = (name: string) => triggers(menu).filter({ hasText: name });
        await trigger('Products').click();
        await expect(menu.locator('a[href="#components"]')).toBeVisible();
        // The first nested submenu is open as served, and opening the other closes it.
        await expect(menu.locator('a[href="#ui"]')).toBeVisible();
        await menu.locator('.cinder-mega-menu__submenu-trigger', { hasText: 'Backend' }).click();
        await expect(menu.locator('a[href="#apis"]')).toBeVisible();
        await expectUndrawn(menu.locator('a[href="#ui"]'));

        await trigger('Resources').click();
        await expect(menu.locator('a[href="#docs"]')).toBeVisible();
        await expectUndrawn(menu.locator('a[href="#components"]'));

        for (const [name, href] of [
          ['Company and careers', '#about'],
          ['Support and services', '#help'],
        ] as const) {
          await trigger(name).press('Enter');
          await expect(menu.locator(`a[href="${href}"]`)).toBeVisible();
        }
      });
    }

    // A `<summary>` takes the link colour in forced colors unless the component says otherwise.
    test('forced colors draws each trigger as a button, not a link', async ({ page }) => {
      await page.emulateMedia({ forcedColors: 'active' });
      const system = (name: string) =>
        page.evaluate((value) => {
          const probe = document.body.appendChild(document.createElement('span'));
          probe.style.color = value;
          const { color } = getComputedStyle(probe);
          probe.remove();
          return color;
        }, name);
      const buttonText = await system('ButtonText');
      const menu = page.getByTestId('inline');
      const section = triggers(menu).filter({ hasText: 'Products' });
      await expect(section).toHaveCSS('color', buttonText);
      await section.click();
      await expect(section).toHaveCSS('color', buttonText);
      await expect(menu.locator('.cinder-mega-menu__submenu-trigger').last()).toHaveCSS(
        'color',
        buttonText,
      );

      const group = page.getByTestId('group').locator('summary');
      await expect(group).toHaveCSS('color', buttonText);
      await group.evaluate((element) => element.setAttribute('aria-disabled', 'true'));
      await expect(group).toHaveCSS('color', await system('GrayText'));
    });

    test('opening a section moves no trigger, and the triggers wrap on a phone', async ({
      page,
    }) => {
      const menu = page.getByTestId('inline');
      const closed = await boxes(triggers(menu));
      expect(new Set(closed.map((box) => box?.y)).size).toBeGreaterThan(1);
      for (const box of closed) expect(box!.x + box!.width).toBeLessThanOrEqual(PHONE.width);

      for (const trigger of await triggers(menu).all()) {
        await trigger.click();
        expect(await boxes(triggers(menu))).toEqual(closed);
        await trigger.click();
      }
    });
  });
}

for (const theme of ['light', 'dark'] as const) {
  for (const [label, viewport] of [
    ['390', PHONE],
    ['1280', DESKTOP],
  ] as const) {
    test.describe(`captures before script, ${theme} at ${label}`, () => {
      test.use({ javaScriptEnabled: false, viewport });

      test('sidebar, group and menus', async ({ page }, testInfo) => {
        const open = () => openServerRenderedPage(page, rendered, { path: PATH, theme });
        await open();
        await capture(page, testInfo, `closed-${label}-${theme}`);

        await page.getByTestId('group').locator('summary').click();
        await capture(page, testInfo, `group-open-${label}-${theme}`);

        for (const placement of ['inline', 'overlay'] as const) {
          await open();
          await triggers(page.getByTestId(placement)).first().click();
          await capture(page, testInfo, `menu-${placement}-${label}-${theme}`);
        }

        if (label === '390') {
          await open();
          await page.getByRole('button', { name: 'Menu' }).click();
          await capture(page, testInfo, `sidebar-open-390-${theme}`);
        }
      });
    });
  }
}

/** The hydrated `sidebar` fixture, and the rules it brought, for its server render to wear. */
async function openHydratedSidebar(browser: Browser, viewport: typeof PHONE) {
  // Said outright: a new context takes the describe block's `javaScriptEnabled: false` otherwise.
  const context = await browser.newContext({
    javaScriptEnabled: true,
    viewport,
    hasTouch: viewport.width < 768,
  });
  const page = await context.newPage();
  await page.goto(fixtureRoute('sidebar'), { waitUntil: 'load' });
  await expect(page.getByRole('button', { name: /sidebar$/u })).toBeVisible();
  const styles = await page.evaluate(() =>
    Array.from(document.styleSheets, (sheet) =>
      Array.from(sheet.cssRules, (rule) => rule.cssText).join('\n'),
    ).join('\n'),
  );
  return { context, page, styles };
}

/**
 * The server page, with the fixture's rules, in a context that can run the script that hydrates it.
 * `hydrate` adds that script to the very document that was served.
 */
async function openServerSidebar(browser: Browser, viewport: typeof PHONE) {
  const client = await openHydratedSidebar(browser, viewport);
  const page = await client.context.newPage();
  const warnings: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'warning' || message.type() === 'error') warnings.push(message.text());
  });
  for (const output of clientOutputs) {
    await page.route(new URL(`/${basename(output.path)}`, FIXTURE_ORIGIN).href, (route) =>
      route.fulfill({ status: 200, contentType: output.type, body: output.body }),
    );
  }
  await openServerRenderedPage(
    page,
    {
      ...sidebarPage,
      document: (theme) =>
        sidebarPage
          .document(theme)
          .replace('</head>', () => `<style>${client.styles}</style></head>`),
    },
    { path: '/server-rendered/sidebar' },
  );
  const served = page.locator('.cinder-sidebar').first();
  await served.evaluate((element) => element.setAttribute('data-served', ''));
  async function hydrate(): Promise<void> {
    await page.addScriptTag({ url: '/hydrate-sidebar.js', type: 'module' });
    await expect(page.locator('body[data-hydrated]')).toBeVisible();
    // The served element is still there, so it was hydrated and not drawn again.
    await expect(page.locator('.cinder-sidebar[data-served]')).toHaveCount(1);
    await expect(served).not.toHaveAttribute('data-cinder-ssr-mobile-fallback');
    expect(warnings).toEqual([]);
  }
  return { context: client.context, page, hydrate };
}

test.describe('the sidebar through hydration', () => {
  test('shows no link on a phone before or after', async ({ browser }) => {
    const server = await openServerSidebar(browser, PHONE);
    try {
      const links = server.page.locator('.cinder-sidebar a');
      const expectNoLink = async () => {
        expect(await links.count()).toBeGreaterThan(0);
        for (const link of await links.all()) await expect(link).toBeHidden();
      };
      await expectNoLink();
      await server.hydrate();
      await expectNoLink();
    } finally {
      await server.context.close();
    }
  });

  test('keeps the inline column’s box at desktop width', async ({ browser }) => {
    const server = await openServerSidebar(browser, DESKTOP);
    try {
      const column = () =>
        server.page.getByRole('complementary', { name: 'Workspace' }).boundingBox();
      const before = await column();
      await server.hydrate();
      expect(await column()).toEqual(before);
    } finally {
      await server.context.close();
    }
  });
});

/**
 * Presses a control and holds every transition it started at its middle, then reads where the
 * drawer is. Holding them makes the reading the same however fast the machine is.
 */
async function midway(sidebar: Locator, control: string) {
  return sidebar.evaluate(async (element, selector) => {
    document.querySelector<HTMLElement>(selector)!.click();
    // A microtask, not a frame: the component has applied the press, and a late first frame on a
    // busy machine cannot have finished the slide already. Reading the animations starts them.
    await new Promise<void>((resolve) => queueMicrotask(resolve));
    const animations = element.getAnimations({ subtree: true });
    for (const animation of animations) {
      animation.pause();
      animation.currentTime = 100;
    }
    const panel = element.querySelector('.cinder-sidebar__panel')!;
    const header = element.querySelector('.cinder-sidebar__header');
    const reading = {
      moving: animations.length,
      width: element.getBoundingClientRect().width,
      // A mirrored panel reports its width a few millionths of a pixel out.
      panelWidth: Math.round(panel.getBoundingClientRect().width),
      panelLeft: panel.getBoundingClientRect().left,
      panelRight: panel.getBoundingClientRect().right,
      header: header ? getComputedStyle(header).display : 'absent',
      shown: getComputedStyle(element).display,
    };
    for (const animation of animations) animation.finish();
    return reading;
  }, control);
}

test.describe('the drawer while it moves', () => {
  test.use({ viewport: PHONE });
  const opener = '[data-testid="opener"]';

  async function openFixture(page: Page, direction: 'ltr' | 'rtl', view = '') {
    await page.goto(`${fixtureRoute('sidebar')}${view}`, { waitUntil: 'load' });
    const button = page.getByRole('button', { name: 'Expand sidebar' });
    await expect(button).toBeVisible();
    await button.evaluate((element, dir) => {
      element.setAttribute('data-testid', 'opener');
      document.documentElement.dir = dir;
      // The fixture host stills every transition for its pictures; this check is about them.
      document.documentElement.removeAttribute('data-snapshot-mode');
    }, direction);
    return page.locator('.cinder-sidebar').first();
  }

  for (const direction of ['ltr', 'rtl'] as const) {
    test(`slides out from and back to its own edge, ${direction}`, async ({ page }) => {
      const sidebar = await openFixture(page, direction);
      const offEdge = (reading: { panelLeft: number; panelRight: number }) =>
        direction === 'ltr' ? -reading.panelLeft : reading.panelRight - PHONE.width;

      const opening = await midway(sidebar, opener);
      expect(offEdge(opening)).toBeGreaterThan(1);
      await expect(page.getByRole('dialog', { name: 'Workspace' })).toBeVisible();

      const closing = await midway(sidebar, '.cinder-sidebar__close');
      expect(closing).toMatchObject({
        shown: 'flex',
        header: 'flex',
        width: PHONE.width,
        panelWidth: 280,
      });
      expect(offEdge(closing)).toBeGreaterThan(1);
      await expect(sidebar).toBeHidden();
    });
  }

  test('slides out and closes around a spinner that never stops', async ({ page }) => {
    const sidebar = await openFixture(page, 'ltr', '&view=spinner');
    const opener = page.getByRole('button', { name: 'Expand sidebar' });
    await opener.click();
    await expect(page.getByRole('dialog', { name: 'Workspace' })).toBeVisible();
    const endless = await sidebar.evaluate(
      (element) =>
        element
          .getAnimations({ subtree: true })
          .filter((animation) => animation.effect?.getTiming().iterations === Infinity).length,
    );
    expect(endless).toBeGreaterThan(0);
    // Where the panel's far edge is at the moment the popover closes.
    await sidebar.evaluate((element) => {
      element.addEventListener('beforetoggle', () => {
        const panel = element.querySelector('.cinder-sidebar__panel')!;
        element.setAttribute('data-closed-at', String(panel.getBoundingClientRect().right));
      });
    });

    await sidebar.locator('.cinder-sidebar__close').click();
    await expect(sidebar).toBeHidden();
    await expect(sidebar).not.toHaveAttribute('data-cinder-closing');
    await expect(sidebar).toHaveAttribute('data-closed-at', /\d/u);
    expect(Number(await sidebar.getAttribute('data-closed-at'))).toBeLessThan(1);
    // The page takes a press again.
    await opener.click();
    await expect(page.getByRole('dialog', { name: 'Workspace' })).toBeVisible();
  });

  test('takes a press itself while the drawer slides out', async ({ page }) => {
    const sidebar = await openFixture(page, 'ltr');
    await page.getByRole('button', { name: 'Expand sidebar' }).click();
    await expect(page.getByRole('dialog', { name: 'Workspace' })).toBeVisible();
    // Starts the slide, holds it at its middle, and asks what a press would hit, on the panel and
    // beside it.
    const hits = await sidebar.evaluate(async (element) => {
      // A panel that has not left its edge yet has nothing to slide back.
      await Promise.all(element.getAnimations({ subtree: true }).map((one) => one.finished));
      element.querySelector<HTMLElement>('.cinder-sidebar__close')!.click();
      await new Promise<void>((resolve) => queueMicrotask(resolve));
      const animations = element.getAnimations({ subtree: true });
      for (const animation of animations) {
        animation.pause();
        animation.currentTime = 100;
      }
      const reading = {
        moving: animations.length,
        hits: [100, 370].map((x) => element.contains(document.elementFromPoint(x, 40))),
        link: element.contains(
          document.elementFromPoint(40, element.querySelector('a')!.getBoundingClientRect().y + 8),
        ),
      };
      for (const animation of animations) animation.finish();
      return reading;
    });
    expect(hits.moving).toBeGreaterThan(0);
    expect(hits.hits).toEqual([true, true]);
    expect(hits.link).toBe(true);
    await expect(sidebar).toBeHidden();
  });

  test('opens and closes at once with reduced motion', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const sidebar = await openFixture(page, 'ltr');
    expect(await midway(sidebar, opener)).toMatchObject({ moving: 0, panelLeft: 0 });
    expect(await midway(sidebar, '.cinder-sidebar__close')).toMatchObject({
      moving: 0,
      shown: 'none',
    });
  });
});

test.describe('the hydrated sidebar when wide', () => {
  test.use({ viewport: DESKTOP });

  test('draws no drawer leaving when the page narrows', async ({ page }) => {
    await page.goto(fixtureRoute('sidebar'), { waitUntil: 'load' });
    const sidebar = page.locator('.cinder-sidebar').first();
    await expect(sidebar).not.toHaveAttribute('popover');
    // The fixture host stills every transition for its pictures; this check is about them.
    await sidebar.evaluate((element) => {
      document.documentElement.removeAttribute('data-snapshot-mode');
      // What is drawn on the first frame after the sidebar becomes a drawer.
      new MutationObserver((_records, observer) => {
        if (!element.classList.contains('cinder-sidebar--mobile')) return;
        observer.disconnect();
        requestAnimationFrame(() =>
          element.setAttribute('data-first-narrow', getComputedStyle(element).display),
        );
      }).observe(element, { attributes: true, attributeFilter: ['class'] });
    });
    await resizeAndSettle(page, PHONE);
    await expect(sidebar).toHaveAttribute('data-first-narrow', 'none');
  });

  test('is left alone by a popovertarget button', async ({ page }) => {
    await page.goto(fixtureRoute('sidebar'), { waitUntil: 'load' });
    const sidebar = page.locator('.cinder-sidebar').first();
    await expect(sidebar).not.toHaveAttribute('popover');
    const column = await sidebar.boundingBox();
    await sidebar.evaluate((element) => {
      const button = document.createElement('button');
      button.setAttribute('popovertarget', element.id);
      button.textContent = 'Menu';
      document.body.prepend(button);
    });
    await page.getByRole('button', { name: 'Menu' }).click();
    await expect(sidebar).toHaveCSS('position', 'relative');
    expect((await sidebar.boundingBox())!.width).toBe(column!.width);
  });

  test('takes a press again after it widens while the drawer slides out', async ({ page }) => {
    await page.goto(fixtureRoute('sidebar'), { waitUntil: 'load' });
    const sidebar = page.locator('.cinder-sidebar').first();
    // Keep the icon rail, open the drawer on a narrow page, then widen it as the drawer leaves.
    await page.getByRole('button', { name: 'Collapse sidebar' }).click();
    await page.evaluate(() => document.documentElement.removeAttribute('data-snapshot-mode'));
    await resizeAndSettle(page, PHONE);
    await page.getByRole('button', { name: 'Expand sidebar' }).click();
    await expect(page.getByRole('dialog', { name: 'Workspace' })).toBeVisible();
    // Holds the slide, so that the page is sure to widen during it.
    const moving = await sidebar.evaluate(async (element) => {
      await Promise.all(element.getAnimations({ subtree: true }).map((one) => one.finished));
      element.querySelector<HTMLElement>('.cinder-sidebar__close')!.click();
      await new Promise<void>((resolve) => queueMicrotask(resolve));
      const animations = element.getAnimations({ subtree: true });
      for (const animation of animations) animation.pause();
      return animations.length;
    });
    expect(moving).toBeGreaterThan(0);
    await resizeAndSettle(page, DESKTOP);

    await expect(sidebar).not.toHaveAttribute('data-cinder-closing');
    await expect(sidebar).toHaveCSS('pointer-events', 'auto');
    await sidebar.getByRole('link', { name: 'Dashboard' }).click();
    await expect(page).toHaveURL(/#dashboard$/u);
  });
});

test.describe('the hydrated sidebar on a phone', () => {
  test.use({ viewport: PHONE });

  test('is a modal dialog while open and gives focus back', async ({ page }) => {
    await page.goto(fixtureRoute('sidebar'), { waitUntil: 'load' });
    const opener = page.getByRole('button', { name: 'Expand sidebar' });
    // Something tall behind, so there is scrolling to stop, and a count of clicks that reach it.
    await page.evaluate(() => {
      const filler = document.createElement('div');
      filler.style.height = '2000px';
      filler.textContent = 'Filler';
      document.body.append(filler);
      document.querySelector('main')?.addEventListener('click', () => {
        document.body.dataset['reached'] = 'true';
      });
    });
    const sidebar = page.locator('.cinder-sidebar').first();
    await expect(sidebar).not.toHaveAttribute('role', 'dialog');

    await opener.click();
    const dialog = page.getByRole('dialog', { name: 'Workspace' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute('aria-modal', 'true');

    const controls = dialog.locator('a[href], button:not([tabindex="-1"]), summary');
    await controls.last().focus();
    await page.keyboard.press('Tab');
    await expect(controls.first()).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(controls.last()).toBeFocused();

    await page.mouse.wheel(0, 600);
    expect(await page.evaluate(() => document.body.style.overflow)).toBe('hidden');
    expect(await page.evaluate(() => window.scrollY)).toBe(0);

    // Beside the panel, over the page's content: the press closes the drawer and stops there.
    const main = (await page.locator('main').boundingBox())!;
    await page.mouse.click(PHONE.width - 20, main.y + 20);
    await expect(dialog).toBeHidden();
    expect(await page.evaluate(() => document.body.dataset['reached'])).toBeUndefined();
    await expect(opener).toBeFocused();
    await expect(sidebar).not.toHaveAttribute('role', 'dialog');
    await expect(sidebar).not.toHaveAttribute('aria-modal', 'true');
  });
});
