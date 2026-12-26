/**
 * The top bar's items share one centre line, and its single-line words are not clipped (COR-2438,
 * owner review 2026-11-19). On a plain title page (/chats with no chat to open, /agents) the title's words and the search
 * field's words sit on one centre line, measured on the text's own line box; on an open chat the
 * breadcrumb select is as tall as the search field and centres with it and the bell. The search
 * field's words ("Search everything") are not cut: the label's line box holds the descender.
 * Checked at 1280 and 1920 pixels.
 */
import type { Page } from '@playwright/test';

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { settleTransitions } from '@lostgradient/testing/playwright/settle-transitions';
import { openStatesChat } from './chat-states-support.ts';
import { expect, test } from './fixtures.ts';

/** Every centre and size the cases compare, read in one pass. */
async function readTopbar(page: Page) {
  return page.evaluate(() => {
    const bar = document.querySelector('.weft-shell-topbar');
    if (bar === null) return undefined;
    /** The centre of the first line box of `element`'s words. */
    const textCentre = (element: Element | null): number | undefined => {
      if (element === null) return undefined;
      const range = document.createRange();
      range.selectNodeContents(element);
      const first = [...range.getClientRects()].find((rect) => rect.height > 0);
      return first === undefined ? undefined : first.top + first.height / 2;
    };
    const boxOf = (element: Element | null) => {
      if (element === null) return undefined;
      const box = element.getBoundingClientRect();
      return { centre: box.top + box.height / 2, height: box.height };
    };
    const search = bar.querySelector('.weft-shell-search-trigger');
    const searchLabel = bar.querySelector('.weft-shell-search-trigger__label');
    const select = bar.querySelector('.cinder-breadcrumbs__trigger');
    const plainTitle = bar.querySelector('.cinder-breadcrumbs__current:not(button)');
    const icons = [...bar.querySelectorAll('button.weft-shell-topbar-control')]
      .filter((button) => !button.classList.contains('weft-shell-search-trigger'))
      .map((button) => ({
        name: button.getAttribute('aria-label') ?? '',
        ...boxOf(button)!,
      }));
    const brand = document.querySelector('.cinder-side-navigation__brand');
    const primaryAction = brand?.nextElementSibling?.matches(
      '.cinder-side-navigation__primary-action',
    )
      ? brand.nextElementSibling
      : null;
    const brandBox = brand?.getBoundingClientRect();
    const actionBox = primaryAction?.getBoundingClientRect();
    // Every clipping single-line box in the headers: its scroll height is not past its client height,
    // and its words' line box is inside it (a descender cut by `overflow: hidden` fails this).
    const clipped = [
      ...bar.querySelectorAll<HTMLElement>('*'),
      ...(brand?.querySelectorAll<HTMLElement>('*') ?? []),
    ]
      .filter((element) => {
        const style = getComputedStyle(element);
        const box = element.getBoundingClientRect();
        // Words kept only for a screen reader are a 1px box by design, not clipped words.
        return (
          box.height > 1 &&
          box.width > 1 &&
          style.whiteSpace === 'nowrap' &&
          (style.overflowY === 'hidden' || style.overflowY === 'clip') &&
          [...element.childNodes].some(
            (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim() !== '',
          )
        );
      })
      .flatMap((element) => {
        const box = element.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(element);
        const words = [...range.getClientRects()].filter((rect) => rect.height > 0);
        const top = Math.min(...words.map((rect) => rect.top));
        const bottom = Math.max(...words.map((rect) => rect.bottom));
        const style = getComputedStyle(element);
        // Two Cinder boxes clip on purpose past their line box, so their line box and scroll
        // height say nothing about the words: a crumb link clips at its hit area's overhang
        // (`overflow-clip-margin`, the pseudo-element's 24px target past its 20px line), and a
        // `text-box-trim`med label is trimmed to its capitals, with block padding for the
        // ascenders and descenders that its negative margin hands back.
        const clipsPastItsBox = style.getPropertyValue('overflow-clip-margin') !== '0px';
        const trimmed = !['', 'none', 'normal'].includes(style.getPropertyValue('text-box-trim'));
        const cut =
          (!clipsPastItsBox && !trimmed && element.scrollHeight > element.clientHeight) ||
          (!trimmed && (top < box.top - 0.5 || bottom > box.bottom + 0.5));
        return cut
          ? [
              `${element.className}: words ${top}-${bottom}, box ${box.top}-${box.bottom}, scroll ${element.scrollHeight} of ${element.clientHeight}`,
            ]
          : [];
      });
    // At 1280px there is room for the complete brand, page title and search label at 200% text.
    const truncatedLabels = [
      plainTitle,
      searchLabel,
      brand?.querySelector('.weft-shell-sidebar__name'),
    ].flatMap((label) =>
      label && label.scrollWidth > label.clientWidth + 1 ? [label.textContent] : [],
    );
    const outsideHeaders = [bar, brand].flatMap((header) => {
      if (!header) return [];
      const bounds = header.getBoundingClientRect();
      return [...header.querySelectorAll('button, a, .cinder-kbd')].flatMap((control) => {
        const box = control.getBoundingClientRect();
        if (box.width === 0 || box.height === 0) return [];
        const outside =
          box.top < bounds.top - 0.5 ||
          box.bottom > bounds.bottom + 0.5 ||
          box.left < bounds.left - 0.5 ||
          box.right > bounds.right + 0.5;
        return outside ? [control.getAttribute('aria-label') ?? control.className] : [];
      });
    });
    return {
      bar: boxOf(bar),
      brand: boxOf(brand),
      actionGap: brandBox && actionBox ? actionBox.top - brandBox.bottom : undefined,
      search: boxOf(search),
      searchWords: textCentre(searchLabel),
      select: boxOf(select),
      selectWords: textCentre(select?.querySelector('.cinder-breadcrumbs__trigger-label') ?? null),
      titleWords: textCentre(plainTitle),
      icons,
      clipped,
      truncatedLabels,
      outsideHeaders,
    };
  });
}

/**
 * Leaves no chat for /chats to open. Beside a list the latest chat opens once the list has loaded
 * (COR-2445, `openFirst`), and the sample world holds chats, so /chats settles on an open chat whose
 * current crumb is a button with its details popover, not a plain title. The first-use page is the
 * one /chats whose title stays plain, and nothing opens on it, so the read cannot race the open.
 */
async function leaveNoChats(page: Page): Promise<void> {
  await page.route('**/jsonrpc', async (route) => {
    const body = JSON.parse(route.request().postData() ?? '{}') as {
      method?: string;
      id?: unknown;
    };
    if (body.method === 'bureau.contexts.list') {
      await route.fulfill({
        json: { jsonrpc: '2.0', id: body.id, result: { contexts: [], nextOffset: null } },
      });
    } else if (body.method === 'bureau.reviews.list') {
      await route.fulfill({ json: { jsonrpc: '2.0', id: body.id, result: { reviews: [] } } });
    } else {
      await route.fallback();
    }
  });
}

for (const width of [1920, 1280, 1200]) {
  for (const theme of ['light', 'dark']) {
    for (const textSize of width === 1280 ? [100, 200] : [100]) {
      test(`aligns the sidebar brand and top bar at ${width}px in ${theme} at ${textSize}% text`, async ({
        page,
      }) => {
        await resizeAndSettle(page, { width, height: 900 });
        await page.addInitScript((theme) => localStorage.setItem('weft-ui-theme', theme), theme);
        await page.goto('/agents');
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        await expect(
          page.locator('.weft-shell-topbar span.cinder-breadcrumbs__current'),
        ).toHaveText('Agents');
        await expect(page.locator('.cinder-side-navigation__brand')).toBeVisible();
        await expect(page.getByRole('button', { name: 'Open navigation' })).toHaveCount(0);
        if (textSize === 200) {
          await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
        }
        await page.evaluate(async () => {
          await document.fonts.ready;
        });
        await settleTransitions(page);

        const read = await readTopbar(page);
        expect(read?.bar).toBeDefined();
        expect(read?.brand).toBeDefined();
        if (width === 1280) {
          // The base brand and action wrappers abut. The former bottom padding was inside the brand.
          expect(read?.actionGap).toBeDefined();
          expect(Math.abs(read!.actionGap!)).toBeLessThanOrEqual(0.5);
        }
        expect(Math.abs(read!.brand!.centre - read!.bar!.centre)).toBeLessThanOrEqual(1);
        if (textSize === 200) {
          expect(read!.bar!.height).toBeGreaterThan(52);
          expect(read!.clipped).toEqual([]);
          expect(read!.truncatedLabels).toEqual([]);
          expect(read!.outsideHeaders).toEqual([]);
        }
      });
    }
  }
}

for (const theme of ['light', 'dark']) {
  test(`opens the tablet navigation drawer from the top bar at 768px in ${theme}`, async ({
    page,
  }) => {
    await resizeAndSettle(page, { width: 768, height: 900 });
    await page.addInitScript((theme) => localStorage.setItem('weft-ui-theme', theme), theme);
    await page.goto('/agents');
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);

    const topBar = page.locator('.weft-shell-topbar');
    const menu = topBar.getByRole('button', { name: 'Open navigation' });
    const drawer = page.locator('aside.weft-shell-sidebar:popover-open');
    await expect(topBar).toBeVisible();
    await expect(topBar.locator('span.cinder-breadcrumbs__current')).toHaveText('Agents');
    await expect(page.locator('.cinder-side-navigation__brand')).toHaveCount(0);
    await expect(menu).toHaveAttribute('aria-expanded', 'false');
    await expect(drawer).toHaveCount(0);

    await menu.click();
    await expect(drawer).toBeVisible();
    await expect(drawer.getByRole('link', { name: 'Agents', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(page.locator('.cinder-side-navigation__brand')).toHaveCount(0);
    await drawer.getByRole('button', { name: 'Close navigation' }).click();
    await expect(drawer).toHaveCount(0);
    await expect(menu).toHaveAttribute('aria-expanded', 'false');
  });
}

for (const width of [1280, 1920]) {
  for (const path of ['/chats', '/agents']) {
    test(`centres a plain title's words on the search field's words on ${path}, at ${width} pixels`, async ({
      page,
    }) => {
      if (path === '/chats') await leaveNoChats(page);
      await resizeAndSettle(page, { width, height: 900 });
      await page.goto(path);
      // The page has settled when its own state is on screen and its title is the plain current crumb.
      if (path === '/chats') await expect(page.getByTestId('chats-first-use')).toBeVisible();
      await expect(
        page.locator('.weft-shell-topbar span.cinder-breadcrumbs__current'),
      ).toBeVisible();
      const read = await readTopbar(page);
      expect(read).toBeDefined();
      expect(read!.titleWords).toBeDefined();
      expect(read!.searchWords).toBeDefined();
      expect(Math.abs(read!.titleWords! - read!.searchWords!)).toBeLessThanOrEqual(1);
      for (const icon of read!.icons) {
        expect(Math.abs(icon.centre - read!.search!.centre), icon.name).toBeLessThanOrEqual(1);
      }
      expect(read!.clipped).toEqual([]);
    });
  }

  test(`centres the breadcrumb select, the search field and the bell, the select as tall as the field, at ${width} pixels`, async ({
    page,
    request,
  }) => {
    await openStatesChat(page, request, 'discover-agents');
    await resizeAndSettle(page, { width, height: 900 });
    await expect(page.locator('.weft-shell-topbar .cinder-breadcrumbs__trigger')).toBeVisible();
    const read = await readTopbar(page);
    expect(read).toBeDefined();
    expect(read!.select).toBeDefined();
    expect(read!.search).toBeDefined();
    expect(Math.abs(read!.select!.centre - read!.search!.centre)).toBeLessThanOrEqual(1);
    expect(Math.abs(read!.select!.height - read!.search!.height)).toBeLessThanOrEqual(0.5);
    const bell = read!.icons.find((icon) => icon.name.startsWith('Notifications'));
    expect(bell).toBeDefined();
    expect(Math.abs(bell!.centre - read!.search!.centre)).toBeLessThanOrEqual(1);
    expect(Math.abs(read!.selectWords! - read!.searchWords!)).toBeLessThanOrEqual(1);
    expect(read!.clipped).toEqual([]);
  });
}
