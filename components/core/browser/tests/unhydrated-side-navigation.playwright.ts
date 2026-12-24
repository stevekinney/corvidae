/// <reference lib="dom" />
/**
 * COR-3469: Sidebar, a collapsible SideNavigationGroup and MegaMenu keep their links in the server
 * HTML, and a page that is never hydrated opens them. `server-rendered/side-navigation.svelte` is
 * served with every script removed, once with JavaScript off and once with it on, so nothing that
 * only works with scripting disabled can pass. The hydrated half measures the `sidebar` fixture.
 */

import { resolve } from 'node:path';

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

test.beforeAll(async () => {
  rendered = await renderServerPage(SOURCE);
  sidebarPage = await renderServerPage(SIDEBAR_SOURCE);
});

/** A full-page image for design review, in the folder the browser workflow uploads. */
async function capture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  // `rootDir` is the repository: the config's `testDir`.
  const path = resolve(testInfo.config.rootDir, images, `${name}.png`);
  await page.screenshot({ path, animations: 'disabled' });
  await testInfo.attach(name, { path, contentType: 'image/png' });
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
    test.use({ javaScriptEnabled });

    test.beforeEach(async ({ page }) => {
      await resizeAndSettle(page, PHONE);
      await openServerRenderedPage(page, rendered, { path: PATH });
    });

    test('a popovertarget button opens the sidebar, Tab reaches each link, Escape closes it', async ({
      page,
    }) => {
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
          await expect(menu.locator(`a[href="${href}"]`)).toBeHidden();
        }

        const trigger = (name: string) => triggers(menu).filter({ hasText: name });
        await trigger('Products').click();
        await expect(menu.locator('a[href="#components"]')).toBeVisible();
        // The first nested submenu is open as served, and opening the other closes it.
        await expect(menu.locator('a[href="#ui"]')).toBeVisible();
        await menu.locator('.cinder-mega-menu__submenu-trigger', { hasText: 'Backend' }).click();
        await expect(menu.locator('a[href="#apis"]')).toBeVisible();
        await expect(menu.locator('a[href="#ui"]')).toBeHidden();

        await trigger('Resources').click();
        await expect(menu.locator('a[href="#docs"]')).toBeVisible();
        await expect(menu.locator('a[href="#components"]')).toBeHidden();

        for (const [name, href] of [
          ['Company and careers', '#about'],
          ['Support and services', '#help'],
        ] as const) {
          await trigger(name).press('Enter');
          await expect(menu.locator(`a[href="${href}"]`)).toBeVisible();
        }
      });
    }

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
  test.describe(`captures before script, ${theme}`, () => {
    test.use({ javaScriptEnabled: false });

    test('sidebar, group and menus', async ({ page }, testInfo) => {
      for (const [label, viewport] of [
        ['390', PHONE],
        ['1280', DESKTOP],
      ] as const) {
        await resizeAndSettle(page, viewport);
        await openServerRenderedPage(page, rendered, { path: PATH, theme });
        await capture(page, testInfo, `closed-${label}-${theme}`);

        await page.getByTestId('group').locator('summary').click();
        await capture(page, testInfo, `group-open-${label}-${theme}`);

        for (const placement of ['inline', 'overlay'] as const) {
          await openServerRenderedPage(page, rendered, { path: PATH, theme });
          await triggers(page.getByTestId(placement)).first().click();
          await capture(page, testInfo, `menu-${placement}-${label}-${theme}`);
        }
      }

      await resizeAndSettle(page, PHONE);
      await openServerRenderedPage(page, rendered, { path: PATH, theme });
      await page.getByRole('button', { name: 'Menu' }).click();
      await capture(page, testInfo, `sidebar-open-390-${theme}`);
    });
  });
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

async function openServerSidebar(page: Page, styles: string): Promise<void> {
  await openServerRenderedPage(
    page,
    {
      ...sidebarPage,
      document: (theme) =>
        sidebarPage.document(theme).replace('</head>', () => `<style>${styles}</style></head>`),
    },
    { path: '/server-rendered/sidebar' },
  );
}

test.describe('the sidebar through hydration', () => {
  test.use({ javaScriptEnabled: false });

  test('shows no link on a phone before or after', async ({ page, browser }) => {
    const hydrated = await openHydratedSidebar(browser, PHONE);
    try {
      await resizeAndSettle(page, PHONE);
      await openServerSidebar(page, hydrated.styles);
      for (const current of [page, hydrated.page]) {
        const links = current.locator('.cinder-sidebar a');
        expect(await links.count()).toBeGreaterThan(0);
        for (const link of await links.all()) await expect(link).toBeHidden();
      }
    } finally {
      await hydrated.context.close();
    }
  });

  test('keeps the inline column’s box at desktop width', async ({ page, browser }) => {
    const hydrated = await openHydratedSidebar(browser, DESKTOP);
    try {
      await resizeAndSettle(page, DESKTOP);
      await openServerSidebar(page, hydrated.styles);
      const column = (current: Page) =>
        current.getByRole('complementary', { name: 'Workspace' }).boundingBox();
      expect(await column(page)).toEqual(await column(hydrated.page));
    } finally {
      await hydrated.context.close();
    }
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
