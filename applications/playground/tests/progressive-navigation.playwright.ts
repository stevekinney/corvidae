/**
 * Progressive navigation between component pages (CIN-589).
 *
 * A plain click on a canonical component link swaps the target's prerendered document into the
 * current one. Each test names the contract item it pins: no full load, head reconciliation,
 * hydration, history and scroll, focus and announcement, the native fallback, and the guard
 * that keeps a superseded navigation from touching the page.
 */
import { expect, test, type Locator, type Page, type Request, type Route } from '@playwright/test';

const WARMED_DOCUMENTS = ['/', '/page/button', '/page/chat', '/page/alert'];

// The server renders each document on first request (the featured example runs in its own
// process), which can take longer than an assertion's wait on a busy host. Request every document
// the suite navigates between once, so a click measures the swap and not that first render.
test.beforeAll(async ({ request }) => {
  for (const path of WARMED_DOCUMENTS) await request.get(path);
});

const SURVIVING_MARKER = '__progressiveNavigationMarker';

async function markDocument(page: Page): Promise<void> {
  await page.evaluate((name) => {
    (window as unknown as Record<string, unknown>)[name] = 'alive';
  }, SURVIVING_MARKER);
}

async function documentSurvived(page: Page): Promise<boolean> {
  return page.evaluate(
    (name) => (window as unknown as Record<string, unknown>)[name] === 'alive',
    SURVIVING_MARKER,
  );
}

async function sidebarLink(page: Page, name: string) {
  const link = page.locator(`nav.dx-nav a[href="/page/${name}"]`);
  const family = page.locator('nav.dx-nav details', {
    has: page.locator(`a[href="/page/${name}"]`),
  });
  if ((await family.count()) > 0 && (await family.getAttribute('open')) === null) {
    await family.locator('summary').click();
  }
  return link;
}

async function clickSidebarLink(
  page: Page,
  name: string,
  options?: Parameters<Locator['click']>[0],
) {
  const link = await sidebarLink(page, name);
  await link.click(options);
}

/** True for the `fetch` the navigator makes, false for a real document navigation. */
function isNavigatorFetch(request: Request): boolean {
  return !request.isNavigationRequest();
}

async function hydratedHeading(page: Page, text: string): Promise<void> {
  await expect(page.locator('#app[data-playground-controls-hydrated]')).toHaveCount(1);
  await expect(page.locator('#app h1').first()).toHaveText(text);
}

/** The stylesheet hrefs the server rendered in the head of `path`. */
async function renderedHeadResources(page: Page, path: string) {
  const response = await page.request.get(path);
  const html = await response.text();
  const head = html.slice(0, html.indexOf('</head>'));
  const links = [...head.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map(
    (match) => match[1]!,
  );
  return links;
}

async function liveStylesheetHrefs(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.head.querySelectorAll('link[rel="stylesheet"]')].map(
      (link) => new URL(link.getAttribute('href') ?? '', location.href).pathname,
    ),
  );
}

type LiveListener = { target: string; type: string; capture: boolean; signalled: boolean };

/**
 * Track every listener on document and window that is still live: not removed, and not tied to
 * an aborted signal. Call before the first navigation.
 */
async function trackLiveListeners(page: Page): Promise<() => Promise<LiveListener[]>> {
  await page.addInitScript(() => {
    type Registration = {
      target: string;
      type: string;
      capture: boolean;
      signal: AbortSignal | undefined;
      removed: boolean;
    };
    const registrations = new Map<string, Registration>();
    const identities = new WeakMap<object, number>();
    let nextIdentity = 0;
    const identityOf = (listener: object): number => {
      if (!identities.has(listener)) identities.set(listener, nextIdentity++);
      return identities.get(listener)!;
    };
    const keyOf = (target: EventTarget, type: string, listener: object, options: unknown) => {
      const capture =
        typeof options === 'boolean'
          ? options
          : Boolean((options as AddEventListenerOptions)?.capture);
      return `${target === window ? 'window' : 'document'}|${type}|${capture}|${identityOf(listener)}`;
    };
    const add = EventTarget.prototype.addEventListener;
    const remove = EventTarget.prototype.removeEventListener;
    EventTarget.prototype.addEventListener = function (
      this: EventTarget,
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      options?: boolean | AddEventListenerOptions,
    ) {
      if ((this === window || this === document) && listener !== null) {
        const key = keyOf(this, type, listener, options);
        if (!registrations.has(key) || registrations.get(key)!.removed) {
          registrations.set(key, {
            target: this === window ? 'window' : 'document',
            type,
            capture: key.split('|')[2] === 'true',
            signal: typeof options === 'object' ? options.signal : undefined,
            removed: false,
          });
        }
      }
      return add.call(this, type, listener, options);
    };
    EventTarget.prototype.removeEventListener = function (
      this: EventTarget,
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      options?: boolean | EventListenerOptions,
    ) {
      if ((this === window || this === document) && listener !== null) {
        const registration = registrations.get(keyOf(this, type, listener, options));
        if (registration) registration.removed = true;
      }
      return remove.call(this, type, listener, options);
    };
    (window as unknown as Record<string, unknown>)['__liveListeners'] = () =>
      [...registrations.values()]
        .filter((entry) => !entry.removed && entry.signal?.aborted !== true)
        .map((entry) => ({
          target: entry.target,
          type: entry.type,
          capture: entry.capture,
          signalled: entry.signal !== undefined,
        }));
  });
  return () =>
    page.evaluate(() =>
      (window as unknown as { __liveListeners: () => LiveListener[] }).__liveListeners(),
    );
}

test.describe('in-page navigation', () => {
  test('a component-to-component click swaps the page without a document load', async ({
    page,
  }) => {
    await page.goto('/page/button');
    await hydratedHeading(page, 'Button');
    await markDocument(page);

    await clickSidebarLink(page, 'chat');

    await expect(page).toHaveURL(/\/page\/chat$/);
    await hydratedHeading(page, 'Chat');
    await expect(page).toHaveTitle(/^Chat/);
    expect(await documentSurvived(page)).toBe(true);
    expect(await page.locator('#app h1').count()).toBe(1);
    // The page booted under its own address, so the sidebar marks the new entry as current.
    await expect(
      page.getByRole('navigation', { name: 'Components' }).locator('[aria-current="page"]'),
    ).toHaveText('Chat');
  });

  test('the new page hydrates and its interactive controls work', async ({ page }) => {
    await page.goto('/page/button');
    await hydratedHeading(page, 'Button');
    await clickSidebarLink(page, 'alert');
    await hydratedHeading(page, 'Alert');
    await expect(page.locator('#app[data-playground-controls-hydrated]')).toHaveCount(1);
    // Component search is live Svelte on the new page.
    await page.getByRole('button', { name: 'Search components', exact: true }).click();
    const search = page.getByRole('dialog', { name: 'Search components' });
    await search.getByRole('combobox').fill('toggle');
    await expect(search.getByRole('option', { name: 'Toggle', exact: true })).toBeVisible();
  });

  test('the sidebar opens on the current page however far down the list it is', async ({
    page,
  }) => {
    await page.goto('/page/tooltip');
    await hydratedHeading(page, 'Tooltip');
    await expect(await sidebarLink(page, 'tooltip')).toBeInViewport({ ratio: 1 });
    await expect(page.locator('.dx-nav__search')).toBeInViewport({ ratio: 1 });
  });

  test('tabbing back up the sidebar keeps the focused link clear of the pinned search', async ({
    page,
  }) => {
    await page.goto('/page/tooltip');
    await hydratedHeading(page, 'Tooltip');
    const tooltipLink = await sidebarLink(page, 'tooltip');
    await tooltipLink.focus();
    for (let step = 0; step < 25; step += 1) {
      await page.keyboard.press('Shift+Tab');
      const overlap = await page.evaluate(() => {
        const search = document.querySelector('.dx-nav__search')!.getBoundingClientRect();
        return search.bottom - document.activeElement!.getBoundingClientRect().top;
      });
      expect(overlap).toBeLessThanOrEqual(0);
    }
  });

  test('stylesheets for the new page are present and the old page is removed', async ({ page }) => {
    const buttonLinks = await renderedHeadResources(page, '/page/button');
    const chatLinks = await renderedHeadResources(page, '/page/chat');
    const chatOnly = chatLinks.filter((href) => !buttonLinks.includes(href));
    expect(chatOnly.length).toBeGreaterThan(0);

    await page.goto('/page/button');
    await hydratedHeading(page, 'Button');
    await markDocument(page);
    const chatOnlyPaths = chatOnly.map((href) => new URL(href, page.url()).pathname);
    await expect(page.locator('nav.dx-nav')).toHaveCSS('position', 'fixed');
    expect(await liveStylesheetHrefs(page)).not.toEqual(expect.arrayContaining(chatOnlyPaths));

    await clickSidebarLink(page, 'chat');
    await hydratedHeading(page, 'Chat');
    await expect(page.locator('nav.dx-nav')).toHaveCSS('position', 'fixed');
    expect(await liveStylesheetHrefs(page)).toEqual(expect.arrayContaining(chatOnlyPaths));

    await clickSidebarLink(page, 'button');
    await hydratedHeading(page, 'Button');
    const afterReturn = await liveStylesheetHrefs(page);
    for (const href of chatOnlyPaths) expect(afterReturn).not.toContain(href);
    expect(afterReturn.filter((href) => href.endsWith('documentation.css'))).toHaveLength(1);
    expect(await documentSurvived(page)).toBe(true);
  });

  test('back and forward swap the page and restore the saved scroll position', async ({ page }) => {
    await page.goto('/page/button');
    await hydratedHeading(page, 'Button');
    await markDocument(page);
    await page.evaluate(() => window.scrollTo(0, 600));
    const scrolled = await page.evaluate(() => window.scrollY);
    expect(scrolled).toBeGreaterThan(0);

    await clickSidebarLink(page, 'chat');
    await hydratedHeading(page, 'Chat');
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);

    await page.goBack();
    await expect(page).toHaveURL(/\/page\/button$/);
    await hydratedHeading(page, 'Button');
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(scrolled);

    await page.goForward();
    await expect(page).toHaveURL(/\/page\/chat$/);
    await hydratedHeading(page, 'Chat');
    expect(await documentSurvived(page)).toBe(true);
  });

  test('focus lands on the heading and the route live region announces the page', async ({
    page,
  }) => {
    await page.goto('/page/button');
    await hydratedHeading(page, 'Button');

    await clickSidebarLink(page, 'chat');
    await hydratedHeading(page, 'Chat');

    await expect(page.locator('#app h1').first()).toBeFocused();
    const announcer = page.locator('#svelte-announcer');
    await expect(announcer).toHaveAttribute('aria-live', 'assertive');
    await expect(announcer).toContainText('Chat');
  });

  test('unmounting a page releases its document and window listeners', async ({ page }) => {
    const listeners = await trackLiveListeners(page);
    const liveListeners = async () => {
      const live = await listeners();
      return live.length;
    };

    await page.goto('/page/button');
    await hydratedHeading(page, 'Button');
    await clickSidebarLink(page, 'alert');
    await hydratedHeading(page, 'Alert');
    await clickSidebarLink(page, 'button');
    await hydratedHeading(page, 'Button');
    // One full cycle has run, so every module-level listener (the navigator's, the first
    // evaluation's) is registered. A leak would add listeners on every further cycle.
    const afterFirstCycle = await liveListeners();

    for (let cycle = 0; cycle < 3; cycle += 1) {
      await clickSidebarLink(page, 'alert');
      await hydratedHeading(page, 'Alert');
      await clickSidebarLink(page, 'button');
      await hydratedHeading(page, 'Button');
    }

    expect(await liveListeners()).toBe(afterFirstCycle);
  });

  test('a fragment entry restores its scroll position on Back', async ({ page }) => {
    await page.goto('/page/button');
    await hydratedHeading(page, 'Button');
    await page.evaluate(() => {
      const link = document.createElement('a');
      link.id = 'fragment-probe';
      link.href = '#overview';
      link.textContent = 'overview';
      link.style.cssText = 'position:fixed;top:0;left:0;z-index:99999;background:white';
      document.body.append(link);
      window.scrollTo(0, 240);
    });
    const before = await page.evaluate(() => window.scrollY);
    expect(before).toBeGreaterThan(0);

    await page.locator('#fragment-probe').click();
    await expect(page).toHaveURL(/#overview$/);
    await expect.poll(() => page.evaluate(() => window.scrollY)).not.toBe(before);

    await page.goBack();
    await expect(page).not.toHaveURL(/#overview/);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(before);
  });

  test('the home link swaps to the landing page and back', async ({ page }) => {
    await page.goto('/page/button');
    await hydratedHeading(page, 'Button');
    await markDocument(page);

    await page.locator('nav.dx-nav a.dx-nav__brand').click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.locator('#shell-root h1')).toHaveCount(1);
    expect(await documentSurvived(page)).toBe(true);

    await page.goBack();
    await expect(page).toHaveURL(/\/page\/button$/);
    await hydratedHeading(page, 'Button');
    expect(await documentSurvived(page)).toBe(true);
  });
});

test.describe('native fallback', () => {
  test('a failed fetch falls back to a full navigation', async ({ page }) => {
    await page.goto('/page/button');
    await hydratedHeading(page, 'Button');
    await markDocument(page);
    await page.route('**/page/chat', async (route: Route) => {
      if (isNavigatorFetch(route.request())) await route.abort('failed');
      else await route.continue();
    });

    await clickSidebarLink(page, 'chat');

    await expect(page).toHaveURL(/\/page\/chat$/);
    await hydratedHeading(page, 'Chat');
    expect(await documentSurvived(page)).toBe(false);
  });

  test('a non-2xx response falls back to a full navigation', async ({ page }) => {
    await page.goto('/page/button');
    await hydratedHeading(page, 'Button');
    await markDocument(page);
    let failedOnce = false;
    await page.route('**/page/chat', async (route: Route) => {
      if (isNavigatorFetch(route.request()) && !failedOnce) {
        failedOnce = true;
        await route.fulfill({ status: 503, body: 'unavailable' });
      } else await route.continue();
    });

    await clickSidebarLink(page, 'chat');

    await expect(page).toHaveURL(/\/page\/chat$/);
    await hydratedHeading(page, 'Chat');
    expect(await documentSurvived(page)).toBe(false);
  });

  test('a response that is not a playground document falls back to a full navigation', async ({
    page,
  }) => {
    await page.goto('/page/button');
    await hydratedHeading(page, 'Button');
    await markDocument(page);
    await page.route('**/page/chat', async (route: Route) => {
      if (isNavigatorFetch(route.request())) {
        await route.fulfill({
          status: 200,
          contentType: 'text/html',
          body: '<html><body>no app</body></html>',
        });
      } else await route.continue();
    });

    await clickSidebarLink(page, 'chat');

    await expect(page).toHaveURL(/\/page\/chat$/);
    await hydratedHeading(page, 'Chat');
    expect(await documentSurvived(page)).toBe(false);
  });

  test('modified and middle clicks stay native and leave this document alone', async ({ page }) => {
    await page.goto('/page/button');
    await hydratedHeading(page, 'Button');
    await markDocument(page);
    // Record whether anything claimed each click by the time it reaches the window, then cancel
    // it so the browser does not open tabs: a native click is one nothing prevented.
    await page.evaluate(() => {
      const claimed: boolean[] = [];
      (window as unknown as Record<string, unknown>)['__claimedClicks'] = claimed;
      window.addEventListener('click', (event) => {
        claimed.push(event.defaultPrevented);
        event.preventDefault();
      });
    });
    const readClaims = () =>
      page.evaluate(() =>
        (window as unknown as Record<string, boolean[]>)['__claimedClicks']!.slice(),
      );

    await clickSidebarLink(page, 'chat', { modifiers: ['ControlOrMeta'] });
    await clickSidebarLink(page, 'chat', { modifiers: ['Shift'] });
    await clickSidebarLink(page, 'chat', { modifiers: ['Alt'] });
    expect(await readClaims()).toEqual([false, false, false]);

    // A middle click is an auxclick, which the navigator does not listen to.
    await clickSidebarLink(page, 'chat', { button: 'middle' });
    expect(await readClaims()).toHaveLength(3);

    await expect(page).toHaveURL(/\/page\/button$/);
    await expect(page.locator('#app h1').first()).toHaveText('Button');
    expect(await documentSurvived(page)).toBe(true);

    // The same link without a modifier is claimed, which is what the checks above rule out.
    await clickSidebarLink(page, 'chat');
    await hydratedHeading(page, 'Chat');
    const claims = await readClaims();
    expect(claims.at(-1)).toBe(true);
  });

  test('a link that opens another target stays native', async ({ page }) => {
    await page.goto('/page/button');
    await hydratedHeading(page, 'Button');
    await markDocument(page);
    await page.evaluate(() => {
      const link = document.querySelector('nav.dx-nav a[href="/page/chat"]');
      link?.setAttribute('target', '_blank');
    });
    const opened = page.context().waitForEvent('page');
    await clickSidebarLink(page, 'chat');
    const popup = await opened;
    await popup.close();
    await expect(page).toHaveURL(/\/page\/button$/);
    expect(await documentSurvived(page)).toBe(true);
  });
});

test.describe('overlapping navigations', () => {
  test('a rapid A to B to C sequence ends on C and never commits B', async ({ page }) => {
    await page.goto('/page/button');
    await hydratedHeading(page, 'Button');
    await markDocument(page);
    const historyBefore = await page.evaluate(() => history.length);
    const titlesSeen: string[] = [];
    await page.exposeFunction('recordTitle', (title: string) => titlesSeen.push(title));
    await page.evaluate(() => {
      new MutationObserver(() =>
        (window as unknown as { recordTitle: (title: string) => void }).recordTitle(document.title),
      ).observe(document.querySelector('title')!, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    });

    let heldChat: Route | undefined;
    await page.route('**/page/chat', async (route: Route) => {
      if (isNavigatorFetch(route.request())) heldChat = route;
      else await route.continue();
    });
    const chatFetch = page.waitForRequest(
      (request) => new URL(request.url()).pathname === '/page/chat',
    );

    await clickSidebarLink(page, 'chat');
    await chatFetch;
    await clickSidebarLink(page, 'alert');

    await expect(page).toHaveURL(/\/page\/alert$/);
    await hydratedHeading(page, 'Alert');

    // B's response now arrives, late, after C committed.
    expect(heldChat).toBeDefined();
    await heldChat!.continue().catch(() => undefined);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );

    await expect(page).toHaveURL(/\/page\/alert$/);
    await expect(page.locator('#app h1').first()).toHaveText('Alert');
    expect(await page.evaluate(() => history.length)).toBe(historyBefore + 1);
    expect(titlesSeen.filter((title) => title.startsWith('Chat'))).toEqual([]);
    expect(await documentSurvived(page)).toBe(true);
    await page.goBack();
    await expect(page).toHaveURL(/\/page\/button$/);
  });

  test('a Back and Forward before the pending page responds never commits it', async ({ page }) => {
    await page.goto('/page/button');
    await hydratedHeading(page, 'Button');
    await clickSidebarLink(page, 'chat');
    await hydratedHeading(page, 'Chat');
    await markDocument(page);
    const titlesSeen: string[] = [];
    await page.exposeFunction('recordTitle', (title: string) => titlesSeen.push(title));
    await page.evaluate(() => {
      new MutationObserver(() =>
        (window as unknown as { recordTitle: (title: string) => void }).recordTitle(document.title),
      ).observe(document.querySelector('title')!, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    });

    let heldButton: Route | undefined;
    await page.route('**/page/button', async (route: Route) => {
      if (isNavigatorFetch(route.request())) heldButton = route;
      else await route.continue();
    });
    const buttonFetch = page.waitForRequest(
      (request) => new URL(request.url()).pathname === '/page/button',
    );

    await page.goBack();
    await buttonFetch;
    await page.goForward();
    await expect(page).toHaveURL(/\/page\/chat$/);
    await hydratedHeading(page, 'Chat');

    expect(heldButton).toBeDefined();
    await heldButton!.continue().catch(() => undefined);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );

    await expect(page).toHaveURL(/\/page\/chat$/);
    await expect(page.locator('#app h1').first()).toHaveText('Chat');
    expect(titlesSeen.filter((title) => title.startsWith('Button'))).toEqual([]);
    expect(await documentSurvived(page)).toBe(true);
  });
});

test('catalog comparison and nested references keep legacy component URLs', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Browse components' }).click();
  await expect(page).toHaveURL(/\/catalog$/);

  const tables = page.locator('#tables-and-grids');
  await expect(tables.getByRole('link')).toHaveText(['Data table', 'Table', 'Data grid']);
  await tables.getByRole('link', { name: 'Table', exact: true }).click();
  await expect(page).toHaveURL(/\/page\/table$/);
  await expect(page.locator('#parts')).toBeAttached();
  await page.locator('#parts').getByRole('link', { name: 'Table cell', exact: true }).click();
  await expect(page).toHaveURL(/\/page\/table-cell$/);

  await page.goto('/c/table-cell');
  await expect(page).toHaveURL(/\/page\/table-cell$/);
});

test('catalog search selection follows a task or an inline reference', async ({ page }) => {
  await page.goto('/catalog');
  await page.getByRole('button', { name: 'Search components' }).click();
  const search = page.getByPlaceholder('Component name or task');
  await search.fill('recurring opening hours');
  await page.getByRole('option', { name: 'Week schedule' }).click();
  await expect(page).toHaveURL(/\/page\/week-schedule$/);

  await page.getByRole('button', { name: 'Search components' }).click();
  await search.fill('platform picker');
  await page.getByRole('option', { name: 'Native select' }).click();
  await expect(page).toHaveURL(/\/page\/select#part-native-select$/);
  await expect(page.locator('#part-native-select')).toContainText('NativeSelect');
  const partsIndexLink = page.getByRole('link', { name: 'Parts', exact: true });
  await expect(partsIndexLink).toHaveAttribute('aria-current', 'location');
  await page.reload();
  await expect(partsIndexLink).toHaveAttribute('aria-current', 'location');
  await page.goto('/page/select');
  await page.getByRole('button', { name: 'Search components' }).click();
  await search.fill('platform picker');
  await page.getByRole('option', { name: 'Native select' }).click();
  await expect(page).toHaveURL(/\/page\/select#part-native-select$/);
  await expect(partsIndexLink).toHaveAttribute('aria-current', 'location');
  await expect(page.locator('#part-native-select')).toContainText(
    '@lostgradient/cinder/native-select',
  );
  const changeHandler = page.getByRole('row').filter({
    has: page.getByText('onchange', { exact: true }),
  });
  await expect(
    changeHandler
      .getByText('ChangeEventHandler<HTMLSelectElement>', { exact: true })
      .locator('wbr'),
  ).toHaveCount(1);
});
