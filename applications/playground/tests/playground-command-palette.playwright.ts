import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page } from '@playwright/test';

const TRIGGER_NAME = 'Search components';

/**
 * Counts every `showModal()` call and the net number of listeners registered on
 * `window` and `document`, per event type, before any page script runs. The
 * palette's `<dialog>` opens through `showModal()`, so the call count is how
 * many times a press actually opened it.
 */
async function instrument(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const state = { showModalCalls: 0, listeners: {} as Record<string, number> };
    (window as unknown as { __paletteProbe: typeof state }).__paletteProbe = state;

    const showModal = HTMLDialogElement.prototype.showModal;
    HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
      state.showModalCalls += 1;
      return showModal.call(this);
    };

    const tracked = new Map<EventTarget, Set<unknown>>();
    const add = EventTarget.prototype.addEventListener;
    const remove = EventTarget.prototype.removeEventListener;
    const keyFor = (target: EventTarget, type: string) =>
      `${target === window ? 'window' : 'document'}:${type}`;
    const capture = (options: unknown) =>
      typeof options === 'boolean' ? options : Boolean((options as { capture?: boolean })?.capture);

    EventTarget.prototype.addEventListener = function (
      this: EventTarget,
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      options?: boolean | AddEventListenerOptions,
    ) {
      if ((this === window || this === document) && listener !== null) {
        const registrations = tracked.get(this) ?? new Set();
        const identity = `${type}|${String(capture(options))}`;
        const key = [identity, listener] as const;
        const exists = [...registrations].some(
          (entry) => (entry as typeof key)[0] === identity && (entry as typeof key)[1] === listener,
        );
        if (!exists) {
          registrations.add(key);
          tracked.set(this, registrations);
          const name = keyFor(this, type);
          state.listeners[name] = (state.listeners[name] ?? 0) + 1;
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
        const registrations = tracked.get(this);
        const identity = `${type}|${String(capture(options))}`;
        for (const entry of registrations ?? []) {
          const [entryIdentity, entryListener] = entry as readonly [string, unknown];
          if (entryIdentity === identity && entryListener === listener) {
            registrations?.delete(entry);
            const name = keyFor(this, type);
            state.listeners[name] = (state.listeners[name] ?? 0) - 1;
            break;
          }
        }
      }
      return remove.call(this, type, listener, options);
    };
  });
}

type Probe = { showModalCalls: number; listeners: Record<string, number> };

async function probe(page: Page): Promise<Probe> {
  return page.evaluate(() =>
    JSON.parse(JSON.stringify((window as unknown as { __paletteProbe: Probe }).__paletteProbe)),
  );
}

async function showModalCalls(page: Page): Promise<number> {
  const { showModalCalls: calls } = await probe(page);
  return calls;
}

async function openDocumentation(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await page.locator('#app[data-playground-controls-hydrated]').waitFor({ state: 'attached' });
}

async function beforeHomeHydration(page: Page, activate: () => Promise<void>): Promise<void> {
  const ready = Promise.withResolvers<void>();
  await page.route('**/*', async (route) => {
    if (route.request().resourceType() === 'script') await ready.promise;
    await route.continue();
  });
  try {
    await page.goto('/', { waitUntil: 'commit' });
    await page.locator('[data-component-page] h1').waitFor();
    await expect(trigger(page)).not.toHaveAttribute('data-component-search-listening', '');
    await activate();
  } finally {
    ready.resolve();
  }
}

function trigger(page: Page) {
  return page.getByRole('button', { name: TRIGGER_NAME, exact: true });
}

function palette(page: Page) {
  return page.getByRole('dialog', { name: TRIGGER_NAME });
}

/** The visible "no results" message; the palette also keeps a visually hidden status beside it. */
function emptyMessage(page: Page) {
  return palette(page).getByRole('status').filter({ hasText: 'No matching components.' });
}

function searchInput(page: Page) {
  return palette(page).getByRole('combobox');
}

async function optionLabels(page: Page): Promise<string[]> {
  return palette(page)
    .getByRole('option')
    .allTextContents()
    .then((labels) => labels.map((label) => label.trim()));
}

async function sidebarLabels(page: Page): Promise<string[]> {
  return page
    .locator('nav.dx-nav .dx-nav__link')
    .allTextContents()
    .then((labels) => labels.map((label) => label.trim()));
}

const consoleProblems = new WeakMap<Page, string[]>();

async function observePage(page: Page) {
  const problems: string[] = [];
  consoleProblems.set(page, problems);
  page.on('console', (message) => {
    if (message.type() === 'warning' || message.type() === 'error') {
      problems.push(`${message.type()}: ${message.text()}`);
    }
  });
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
  await instrument(page);
}

test.beforeEach(({ page }) => observePage(page));

// Any warning or error — a hydration mismatch, a failed showModal on a detached
// dialog, a chunk that failed to load — fails the test that produced it.
test.afterEach(({ page }) => {
  expect(consoleProblems.get(page) ?? []).toEqual([]);
});

test.describe('1440px viewport', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('the sidebar brand, action and links show their whole ring inside the scrolling sidebar', async ({
    page,
  }) => {
    await openDocumentation(page, '/page/action-row');
    // A key press first, so programmatic focus matches :focus-visible as a keyboard user's would.
    await page.keyboard.press('Shift');
    const rings = await page.evaluate(() =>
      ['.dx-nav__brand', '.dx-nav__action', '.dx-nav__link'].map((selector) => {
        const link = document.querySelector<HTMLElement>(`nav.dx-nav ${selector}`)!;
        link.focus({ preventScroll: true });
        const style = getComputedStyle(link);
        // An inset ring paints inside the link's box; an outset one reaches past it by its spread.
        // The outline, transparent until forced-colors mode paints it, reaches its width plus offset.
        const shadowReach = style.boxShadow.includes('inset')
          ? 0
          : Math.max(
              0,
              ...style.boxShadow.split(/,(?![^(]*\))/).map((layer) => {
                const lengths = [...layer.matchAll(/(-?[\d.]+)px/g)].map((match) =>
                  Number(match[1]),
                );
                return lengths[3] ?? 0;
              }),
            );
        const outlineReach =
          style.outlineStyle === 'none'
            ? 0
            : parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset || '0');
        const outset = Math.max(shadowReach, outlineReach);
        let clipper: HTMLElement | null = link.parentElement;
        while (clipper && getComputedStyle(clipper).overflowX === 'visible')
          clipper = clipper.parentElement;
        const box = link.getBoundingClientRect();
        const clip = clipper!.getBoundingClientRect();
        return {
          selector,
          focused: document.activeElement === link,
          painted: style.boxShadow !== 'none' || style.outlineColor !== 'rgba(0, 0, 0, 0)',
          past: Math.max(clip.left - (box.left - outset), box.right + outset - clip.right),
        };
      }),
    );
    for (const ring of rings) {
      expect(ring.focused, ring.selector).toBe(true);
      expect(ring.painted, ring.selector).toBe(true);
      expect(ring.past, ring.selector).toBeLessThanOrEqual(0);
    }
  });

  test('the sidebar action keeps its icon whole under a long label', async ({ page }) => {
    await openDocumentation(page, '/page/action-row');
    const width = await page
      .locator('nav.dx-nav .dx-nav__action')
      .first()
      .evaluate((action) => {
        action.querySelector('.dx-nav__action-label')!.textContent =
          'A much longer navigation label that runs past the sidebar width';
        return action.querySelector('svg')!.getBoundingClientRect().width;
      });
    expect(width).toBeGreaterThanOrEqual(15.5);
  });

  test('scrolling past the end of the sidebar does not scroll the page behind it', async ({
    page,
  }) => {
    await openDocumentation(page, '/page/action-row');
    const navigation = page.locator('nav.dx-nav');
    await navigation.evaluate((element) => element.scrollTo(0, element.scrollHeight));
    const box = (await navigation.boundingBox())!;
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    // The wheel must land on the sidebar itself, or the test proves nothing.
    expect(
      await page.evaluate(
        ({ x, y }) =>
          document.querySelector('nav.dx-nav')!.contains(document.elementFromPoint(x, y)),
        point,
      ),
    ).toBe(true);
    await page.mouse.move(point.x, point.y);
    await page.mouse.wheel(0, 600);
    await page.mouse.wheel(0, 600);
    // Give a chained scroll its frames before reading the page's position.
    const scrolled = await page.evaluate(
      () =>
        new Promise<number>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve(window.scrollY))),
        ),
    );
    expect(scrolled).toBe(0);
  });

  test('the trigger sits below the brand and above the component list', async ({ page }) => {
    await openDocumentation(page, '/page/action-row');

    const navigation = page.getByRole('navigation', { name: 'Components' });
    const brand = await navigation.getByRole('link', { name: 'Cinder home' }).boundingBox();
    const button = await navigation.getByRole('button', { name: TRIGGER_NAME }).boundingBox();
    const list = await navigation.locator('.dx-nav__list').boundingBox();
    if (brand === null || button === null || list === null) {
      throw new Error('The brand, trigger, or component list is not rendered.');
    }
    expect(button.y).toBeGreaterThanOrEqual(brand.y + brand.height);
    expect(list.y).toBeGreaterThanOrEqual(button.y + button.height);
    await expect(trigger(page)).toHaveAttribute('aria-keyshortcuts', 'Meta+K Control+K');
  });

  test('the palette code loads on first hover, once, and preloads no component pages', async ({
    page,
  }) => {
    await openDocumentation(page, '/page/action-row');
    const requests: string[] = [];
    page.on('request', (request) => requests.push(new URL(request.url()).pathname));

    // Nothing is fetched for the palette until the reader reaches for it.
    await page.waitForLoadState('networkidle');
    const idleRequests = requests.length;
    expect(await page.locator('dialog').count()).toBe(0);

    await trigger(page).hover();
    await page.waitForLoadState('networkidle');
    const afterHover = requests.slice(idleRequests);
    expect(afterHover.some((path) => path.endsWith('.js'))).toBe(true);

    await trigger(page).click();
    await expect(palette(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(palette(page)).toBeHidden();
    const afterFirstOpen = requests.length;

    await trigger(page).click();
    await expect(palette(page)).toBeVisible();
    await searchInput(page).fill('button');
    await page.waitForLoadState('networkidle');
    // Cached: reopening and searching fetch nothing, least of all destination pages.
    expect(requests.slice(afterFirstOpen)).toEqual([]);
    expect(requests.filter((path) => path.startsWith('/page/'))).toEqual([]);
  });

  test('results use the sidebar inventory and rank exact, prefix, then substring', async ({
    page,
  }) => {
    await openDocumentation(page, '/page/action-row');
    await trigger(page).click();
    await expect(palette(page)).toBeVisible();

    // An empty query lists the whole sidebar inventory, in label order.
    const inventory = await sidebarLabels(page);
    const listed = await optionLabels(page);
    expect(listed.toSorted()).toEqual(inventory.toSorted());
    expect(listed).toEqual(listed.toSorted((left, right) => left.localeCompare(right, 'en')));

    await searchInput(page).fill('BUTTON');
    const ranked = await optionLabels(page);
    expect(ranked[0]).toBe('Button');
    const prefix = ranked.filter(
      (label) => label.toLowerCase().startsWith('button') && label !== 'Button',
    );
    const substring = ranked.filter((label) => !label.toLowerCase().startsWith('button'));
    expect(ranked).toEqual(['Button', ...prefix, ...substring]);
    expect(prefix.length).toBeGreaterThan(0);
    expect(substring.length).toBeGreaterThan(0);
    expect(prefix).toEqual(prefix.toSorted((left, right) => left.localeCompare(right, 'en')));
    expect(substring).toEqual(substring.toSorted((left, right) => left.localeCompare(right, 'en')));

    await searchInput(page).fill('no such component');
    await expect(palette(page).getByRole('option')).toHaveCount(0);
    await expect(emptyMessage(page)).toContainText('No matching components.');
    await palette(page).getByRole('button', { name: 'Clear search' }).click();
    await expect(searchInput(page)).toHaveValue('');
    await expect(searchInput(page)).toBeFocused();
    await expect(palette(page).getByRole('option')).toHaveCount(inventory.length);
  });

  test('arrow keys move the selection and Enter navigates in place', async ({ page }) => {
    await openDocumentation(page, '/page/action-row');
    await page.evaluate(() => {
      (window as unknown as { __beforeNavigation: boolean }).__beforeNavigation = true;
    });
    await trigger(page).click();
    await searchInput(page).fill('alert');

    const options = palette(page).getByRole('option');
    await expect(options.first()).toHaveText('Alert');
    // The first result starts selected, so Enter alone would take the best match.
    await expect(options.nth(0)).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowDown');
    await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true');
    await expect(options.nth(0)).toHaveAttribute('aria-selected', 'false');
    await page.keyboard.press('ArrowUp');
    await expect(options.nth(0)).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowDown');
    await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true');
    const destinationText = await options.nth(1).textContent();
    const destination = destinationText?.trim();

    await Promise.all([page.waitForURL(/\/page\/alert-/), page.keyboard.press('Enter')]);
    await page.locator('[data-component-page] .dx-hero h1').waitFor();
    // The palette routes through the progressive navigation (CIN-589), so the window survives.
    expect(
      await page.evaluate(
        () => (window as unknown as { __beforeNavigation?: boolean }).__beforeNavigation,
      ),
    ).toBe(true);
    expect(destination).toBeDefined();
    await expect(
      page.getByRole('navigation', { name: 'Components' }).locator('[aria-current="page"]'),
    ).toHaveText(destination!);
  });

  test('the palette is a styled overlay centered over the page', async ({ page }) => {
    await openDocumentation(page, '/page/action-row');
    await trigger(page).click();
    await expect(searchInput(page)).toBeFocused();

    const panel = await palette(page).boundingBox();
    if (panel === null) throw new Error('The palette is not rendered.');
    // Centered in the 1440px viewport rather than stacked inside the sidebar.
    expect(Math.abs(panel.x + panel.width / 2 - 720)).toBeLessThanOrEqual(2);
    expect(panel.y).toBeGreaterThan(0);
    expect(panel.width).toBeLessThanOrEqual(640);
    expect(
      await page.evaluate(() => {
        const element = document.querySelector('.cinder-command-palette__panel');
        return element === null ? null : getComputedStyle(element).display;
      }),
    ).toBe('flex');
  });

  test('Escape closes the palette and returns focus to the trigger', async ({ page }) => {
    await openDocumentation(page, '/page/action-row');
    await trigger(page).click();
    await expect(searchInput(page)).toBeFocused();

    await page.keyboard.press('Escape');
    await expect(palette(page)).toBeHidden();
    await expect(trigger(page)).toBeFocused();
  });

  test('Cmd/Ctrl+K opens the palette exactly once per press', async ({ page }) => {
    await openDocumentation(page, '/page/action-row');

    await page.keyboard.press('ControlOrMeta+k');
    await expect(searchInput(page)).toBeFocused();
    expect(await showModalCalls(page)).toBe(1);

    // A second press while it is open opens nothing new.
    await page.keyboard.press('ControlOrMeta+k');
    expect(await showModalCalls(page)).toBe(1);
    await page.keyboard.press('Escape');
    await expect(palette(page)).toBeHidden();

    await page.keyboard.press('ControlOrMeta+k');
    await expect(palette(page)).toBeVisible();
    expect(await showModalCalls(page)).toBe(2);
  });

  test('the shortcut is ignored while an editable control has focus', async ({ page }) => {
    await openDocumentation(page, '/page/input');

    const exampleInput = page.locator('[data-component-page] main input').first();
    await exampleInput.focus();
    await page.keyboard.press('ControlOrMeta+k');

    await page.waitForLoadState('networkidle');
    expect(await showModalCalls(page)).toBe(0);
    await expect(palette(page)).toHaveCount(0);
  });

  test('the shortcut is ignored while a demo dialog is open', async ({ page }) => {
    await openDocumentation(page, '/page/modal');

    // Examples mount when they scroll into view; the chromeless modal's first
    // focus lands on its Close button, so no editable control has focus here.
    await page.locator('#example-card-chromeless').scrollIntoViewIfNeeded();
    await page.getByRole('button', { name: 'Open image viewer' }).click();
    const demo = page.getByRole('dialog', { name: 'Image viewer' });
    await expect(demo).toBeVisible();
    // Focus sits on a non-editable control, so only the open dialog blocks the shortcut.
    expect(
      await page.evaluate(() => {
        const active = document.activeElement;
        return (
          active !== null &&
          (active.closest('input, textarea, select') !== null ||
            (active instanceof HTMLElement && active.isContentEditable))
        );
      }),
    ).toBe(false);
    expect(await showModalCalls(page)).toBe(1);

    await page.keyboard.press('ControlOrMeta+k');
    await page.waitForLoadState('networkidle');
    expect(await showModalCalls(page)).toBe(1);
    await expect(palette(page)).toHaveCount(0);
  });

  test('five open and close cycles leave no listeners or dialogs behind', async ({ page }) => {
    await openDocumentation(page, '/page/action-row');

    const cycle = async (opening: 'shortcut' | 'click', closing: 'escape' | 'backdrop') => {
      if (opening === 'shortcut') await page.keyboard.press('ControlOrMeta+k');
      else await trigger(page).click();
      await expect(palette(page)).toBeVisible();
      if (closing === 'escape') await page.keyboard.press('Escape');
      // The top-left corner is outside the centered palette: a backdrop click.
      else await page.mouse.click(10, 10);
      await expect(palette(page)).toBeHidden();
      // The dialog is hidden just before it gives back the page's scrolling and its listeners.
      await expect(page.locator('body')).not.toHaveCSS('overflow', 'hidden');
    };

    // The first cycle loads and mounts the palette; it is the baseline.
    await cycle('click', 'escape');
    const baseline = await probe(page);
    const baselineDialogs = await page.locator('dialog').count();
    expect(baselineDialogs).toBe(1);

    const plan = [
      ['shortcut', 'escape'],
      ['click', 'backdrop'],
      ['shortcut', 'backdrop'],
      ['click', 'escape'],
      ['shortcut', 'escape'],
    ] as const;
    for (const [opening, closing] of plan) await cycle(opening, closing);

    const after = await probe(page);
    expect(after.listeners).toEqual(baseline.listeners);
    expect(after.showModalCalls).toBe(baseline.showModalCalls + plan.length);
    expect(await page.locator('dialog').count()).toBe(baselineDialogs);
  });

  test('home opens the palette on the first shortcut press, before hydration, once', async ({
    page,
  }) => {
    await beforeHomeHydration(page, () => page.keyboard.press('ControlOrMeta+k'));
    await expect(searchInput(page)).toBeFocused();
    expect(await showModalCalls(page)).toBe(1);

    await page.keyboard.press('Escape');
    await expect(palette(page)).toBeHidden();
    await page.keyboard.press('ControlOrMeta+k');
    await expect(palette(page)).toBeVisible();
    expect(await showModalCalls(page)).toBe(2);
  });

  test('home opens the palette from the trigger before hydration', async ({ page }) => {
    await beforeHomeHydration(page, () => trigger(page).click());
    await expect(searchInput(page)).toBeFocused();
    expect(await showModalCalls(page)).toBe(1);
  });

  for (const [label, path] of [
    ['snapshot', '/page/button?snapshot=1'],
    ['preview', '/page/button?preview=1'],
  ] as const) {
    test(`the ${label} surface has no trigger and no shortcut`, async ({ page }) => {
      await page.goto(path);
      await page.waitForLoadState('networkidle');

      await expect(trigger(page)).toHaveCount(0);
      await page.keyboard.press('ControlOrMeta+k');
      await page.waitForLoadState('networkidle');
      expect(await showModalCalls(page)).toBe(0);
      await expect(page.locator('dialog')).toHaveCount(0);
    });
  }
});

test.describe('390px viewport', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('the narrow navigation carries the same trigger, which opens the palette', async ({
    page,
  }) => {
    await openDocumentation(page, '/page/action-row');

    const navigation = page.getByRole('navigation', { name: 'Components' });
    const button = navigation.getByRole('button', { name: TRIGGER_NAME, exact: true });
    await expect(button).toHaveCount(1);
    await button.scrollIntoViewIfNeeded();
    await expect(button).toBeVisible();

    await button.click();
    await expect(searchInput(page)).toBeFocused();
    const panel = await palette(page).boundingBox();
    if (panel === null) throw new Error('The palette is not rendered.');
    expect(panel.x).toBeGreaterThanOrEqual(0);
    expect(panel.x + panel.width).toBeLessThanOrEqual(390);
    const input = searchInput(page);
    await input.fill('no such component');
    const status = emptyMessage(page);
    await expect(status).toBeInViewport();
    // The two boxes are read one after the other, so the sheet must have stopped sliding.
    await input.evaluate(async (field) => {
      const panel = field.closest('.cinder-command-palette__panel');
      await Promise.all(panel?.getAnimations().map((animation) => animation.finished) ?? []);
    });
    const field = await input.boundingBox();
    const message = await status.boundingBox();
    if (!field || !message)
      throw new Error('The search field and empty state must both be visible.');
    expect(message.y).toBeGreaterThanOrEqual(field.y + field.height);
    expect(message.y - field.y - field.height).toBeLessThanOrEqual(field.height);
    await page.keyboard.press('Escape');
    await expect(button).toBeFocused();
  });
});

test('the sheet keeps its first result when it opens under a stationary mouse', async ({
  page,
}) => {
  await resizeAndSettle(page, { width: 320, height: 900 });
  await page.goto('/');
  const button = trigger(page);
  await expect(button).toHaveAttribute('data-component-search-listening', '');
  await button.click();

  const results = palette(page).getByRole('listbox');
  await expect(searchInput(page)).toBeFocused();
  await results.evaluate(async (list) => {
    const panel = list.closest('.cinder-command-palette__panel');
    await Promise.all(panel?.getAnimations().map((animation) => animation.finished) ?? []);
  });
  const first = results.getByRole('option').first();
  await expect(first).toHaveAttribute('aria-selected', 'true');
  await expect(first).toBeInViewport({ ratio: 1 });

  const second = results.getByRole('option').nth(1);
  await second.hover();
  await expect(second).toHaveAttribute('aria-selected', 'true');
});

test('component search keeps one line and the guide’s commands fit on phones', async ({ page }) => {
  await page.goto('/guide');
  const button = trigger(page);
  await expect(button).toHaveAttribute('data-component-search-listening', '');
  await expect(page.locator('html')).toHaveCSS('scrollbar-gutter', 'stable');
  for (const width of [320, 375, 390, 414, 720]) {
    await resizeAndSettle(page, { width, height: 844 });
    await expect(button).toBeInViewport({ ratio: 1 });
    const lines = await button.locator('.search-label').evaluate((element) => {
      const range = document.createRange();
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      const tops = new Set<number>();
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.textContent?.trim()) continue;
        range.selectNodeContents(node);
        for (const rect of range.getClientRects())
          if (rect.width > 0) tops.add(Math.round(rect.top));
      }
      return tops.size;
    });
    expect(lines, `search label at ${width}px`).toBe(1);
    const brand = await page.locator('.dx-nav__brand').boundingBox();
    const icon = await page.locator('.dx-nav__action svg').first().boundingBox();
    if (width <= 414) {
      expect(icon!.y).toBeGreaterThan(brand!.y + brand!.height);
      expect(
        Math.abs(brand!.x - icon!.x),
        `navigation row starts at ${width}px`,
      ).toBeLessThanOrEqual(1);
    } else {
      const center = (box: { y: number; height: number }) => box.y + box.height / 2;
      expect(Math.abs(center(brand!) - center(icon!))).toBeLessThanOrEqual(1);
    }
    const shortcuts = page.getByRole('toolbar', { name: 'Page controls' });
    const bounds = await shortcuts.locator('a, button').evaluateAll((actions) =>
      actions.map((action) => {
        const rect = action.getBoundingClientRect();
        return { size: rect.width, center: rect.left + rect.width / 2 };
      }),
    );
    expect(new Set(bounds.map(({ size }) => size)).size).toBe(1);
    expect(bounds).toHaveLength(3);
    expect(bounds[1]!.center - bounds[0]!.center).toBe(bounds[2]!.center - bounds[1]!.center);
    const samples = page.locator('.readme-content pre');
    await expect(samples.first()).toBeVisible();
    expect(
      await samples.evaluateAll(
        (blocks) => blocks.filter((block) => block.scrollWidth > block.clientWidth + 1).length,
      ),
    ).toBe(0);
    const imports = samples.locator('code .line').filter({ hasText: /^import .*\/.*';$/ });
    expect(await imports.count()).toBeGreaterThan(0);
    const stranded = await imports.evaluateAll((lines) =>
      lines
        .filter((line) => {
          const end = line.lastElementChild;
          const quote = end?.previousElementSibling;
          return (
            end?.textContent === ';' &&
            quote &&
            end.getBoundingClientRect().top > quote.getBoundingClientRect().bottom
          );
        })
        .map((line) => line.textContent),
    );
    expect(stranded, `punctuation at ${width}px`).toEqual([]);
  }
});

test('component search stays in place through open, typing and close with classic scrollbars', async ({
  playwright,
  baseURL,
}) => {
  await using browser = await playwright.chromium.launch({
    headless: true,
    ignoreDefaultArgs: ['--hide-scrollbars'],
    args: ['--disable-features=OverlayScrollbar,FluentOverlayScrollbar'],
  });
  if (!baseURL) throw new Error('The Playground base URL is required.');
  const page = await browser.newPage({ baseURL });
  await observePage(page);
  for (const width of [375, 1280]) {
    await resizeAndSettle(page, { width, height: 900 });
    await page.goto('/');
    await expect(trigger(page)).toHaveAttribute('data-component-search-listening', '');
    const layout = () =>
      page.locator('main').evaluate(async (main) => {
        await document.fonts.ready;
        const { left, width } = main.getBoundingClientRect();
        return { left, width };
      });
    const initial = await layout();
    await trigger(page).click();
    await expect(searchInput(page)).toBeFocused();
    expect(await layout()).toEqual(initial);
    if (width === 375) {
      const sheet = await palette(page).boundingBox();
      expect(sheet?.x).toBe(0);
      expect(sheet?.width).toBe(width);
    }
    await searchInput(page).fill('chat');
    await expect(palette(page).locator('label')).toHaveText(TRIGGER_NAME);
    await expect(palette(page).locator('label')).toBeVisible();
    await expect(palette(page).getByRole('option').first()).toBeVisible();
    expect(await layout()).toEqual(initial);
    await page.keyboard.press('Escape');
    await expect(palette(page)).toBeHidden();
    expect(await layout()).toEqual(initial);
  }
  expect(consoleProblems.get(page)).toEqual([]);
});

// The blur once stayed at full strength until the closed list had been torn down, then vanished.
test('Escape starts clearing the blurred backdrop along with the panel', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: TRIGGER_NAME }).click();
  const palette = page.getByRole('dialog', { name: TRIGGER_NAME });
  await expect(palette.getByRole('option').first()).toBeVisible();
  await palette.evaluate(async (dialog) => {
    await Promise.all(
      dialog.getAnimations({ subtree: true }).map((animation) => animation.finished),
    );
    dialog.addEventListener('transitionrun', (event) => {
      if (!(event instanceof TransitionEvent) || event.pseudoElement !== '::backdrop') return;
      dialog.ownerDocument.documentElement.dataset[
        `fading${event.propertyName.replace(/\W/g, '')}`
      ] = '';
    });
  });
  await page.keyboard.press('Escape');
  await expect(palette).toBeHidden();
  await expect(page.locator('html')).toHaveAttribute('data-fadingbackdropfilter', '');
  await expect(page.locator('html')).toHaveAttribute('data-fadingbackgroundcolor', '');
});
