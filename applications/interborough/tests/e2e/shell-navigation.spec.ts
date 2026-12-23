/**
 * The application shell as a person drives it (COR-1834): each `g` shortcut opens its
 * destination, `?` opens the map of every shortcut from the registry, including the keys
 * ListDetail handles itself, the sidebar's icon rail is remembered across a
 * reload, and the top bar's breadcrumb trail follows the route.
 */
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { VIEW_COPY } from '~/src/application/copy/view-pages.ts';
import { E2E_SHOWCASE_URL } from './e2e-constants.ts';
import { expect, test } from './fixtures.ts';
import { chordKeyboard, pressChord } from './shortcut-support.ts';

const DESKTOP = { width: 1280, height: 800 } as const;

/** Each `g` shortcut U1 registers: its letter, the address it opens, and the sidebar item's name. */
const SHORTCUTS = [
  { letter: 'h', path: '/', label: VIEW_COPY.home.label },
  { letter: 'c', path: '/chats', label: VIEW_COPY.chat.label },
  { letter: 'r', path: '/reviews', label: VIEW_COPY.reviews.label },
  { letter: 'a', path: '/agents', label: VIEW_COPY.agents.label },
  { letter: 'p', path: '/capabilities', label: VIEW_COPY.capabilities.label },
  { letter: 'w', path: '/workflows', label: VIEW_COPY.workflows.label },
  { letter: 'u', path: '/runs', label: VIEW_COPY.runs.label },
  { letter: 'x', path: '/checks', label: VIEW_COPY.checks.label },
  { letter: 's', path: '/schedules', label: VIEW_COPY.schedules.label },
  { letter: 'l', path: '/goals', label: VIEW_COPY.goals.label },
  { letter: 'k', path: '/hooks', label: VIEW_COPY.hooks.label },
  { letter: 'e', path: '/health', label: VIEW_COPY.health.label },
  { letter: 'n', path: '/settings', label: VIEW_COPY.settings.label },
] as const;

/** Whether `pathname` is the view at `path`: the view itself, or an item it opened under it. */
function inView(pathname: string, path: string): boolean {
  return pathname === path || (path !== '/' && pathname.startsWith(`${path}/`));
}

test.beforeEach(async ({ page }) => {
  await resizeAndSettle(page, DESKTOP);
});

test('each g shortcut opens its destination, and the sidebar marks it current', async ({
  page,
}) => {
  await page.goto('/agents');
  const navigation = page.getByRole('navigation', { name: 'Views' });
  await expect(navigation).toBeVisible();
  // Each chord is typed at the times a person presses it: Chat opens its first chat, and painting
  // that transcript can hold the page for over a second, which `page.keyboard.press` would spend
  // between the two keys (`shortcut-support.ts`).
  const keyboard = await chordKeyboard(page);
  try {
    for (const shortcut of SHORTCUTS) {
      await keyboard.press(shortcut.letter);
      // The path is what the shortcut opens. A page may name its first row in the query once it
      // has loaded (Reviews adds `?review=`), or open it under its own path (Chat opens its first
      // chat at `/chats/<id>` when there is one), so neither is this test's subject.
      await expect(page).toHaveURL((url) => inView(url.pathname, shortcut.path));
      await expect(
        navigation.getByRole('link', { name: new RegExp(`^${shortcut.label}`) }),
      ).toHaveAttribute('aria-current', 'page');
    }
  } finally {
    await keyboard.detach();
  }
});

test('a late Chat list cannot supersede a shortcut to Reviews', async ({ page }) => {
  const chatsRequested = Promise.withResolvers<void>();
  const reviewsRequested = Promise.withResolvers<void>();
  const releaseChats = Promise.withResolvers<void>();
  const releaseReviews = Promise.withResolvers<void>();
  await page.route('**/jsonrpc', async (route) => {
    const operation = JSON.parse(route.request().postData() ?? '{}') as {
      method?: string;
      params?: { archived?: string };
    };
    if (operation.method === 'bureau.contexts.list' && operation.params?.archived === 'exclude') {
      chatsRequested.resolve();
      await releaseChats.promise;
    }
    await route.fallback();
  });
  await page.route('**/reviews', async (route) => {
    if (route.request().headers()['accept']?.includes('application/x-velveteen-data')) {
      reviewsRequested.resolve();
      await releaseReviews.promise;
    }
    await route.fallback();
  });

  try {
    await page.goto(new URL('/chats', E2E_SHOWCASE_URL).href);
    await chatsRequested.promise;
    await pressChord(page, 'r');
    await reviewsRequested.promise;
    releaseChats.resolve();
    await expect(page.locator('[data-chat]').first()).toBeVisible();
    await expect(page.getByRole('region', { name: 'Open chat' })).toBeVisible();
    expect(new URL(page.url()).pathname).toBe('/chats');
    releaseReviews.resolve();
    await expect(page).toHaveURL((url) => url.pathname === '/reviews');
    await expect(
      page.getByRole('navigation', { name: 'Views' }).getByRole('link', { name: /^Reviews/ }),
    ).toHaveAttribute('aria-current', 'page');
  } finally {
    releaseChats.resolve();
    releaseReviews.resolve();
  }
});

// The panes of Reviews measure their container as they mount, so the outlet's padding must be the
// new page's by then. Reduced motion transitions every property of an element that does not opt out,
// which held Chat's zero padding for a frame (COR-3319). The width is changed and read in one task,
// so no frame can end that transition before it is seen.
test('the outlet takes the padding of a list page at once when it leaves Chat', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(new URL('/chats', E2E_SHOWCASE_URL).href);
  await expect(page.getByRole('region', { name: 'Open chat' })).toBeVisible();
  const outlet = page.locator('main.weft-shell-outlet');
  await expect(outlet).toHaveAttribute('data-width', 'panes');
  const padding = await outlet.evaluate((element: HTMLElement) => {
    const style = getComputedStyle(element);
    const chat = style.paddingInlineEnd;
    element.dataset['width'] = 'content';
    const atOnce = style.paddingInlineEnd;
    for (const animation of element.getAnimations()) animation.finish();
    const settled = style.paddingInlineEnd;
    element.dataset['width'] = 'panes';
    return { chat, atOnce, settled };
  });
  expect(padding.chat).toBe('0px');
  expect(Number.parseFloat(padding.settled)).toBeGreaterThan(0);
  expect(padding.atOnce).toBe(padding.settled);
});

test('? opens the map of every shortcut, with ListDetail’s J and K', async ({ page }) => {
  await page.goto('/agents');
  await expect(page.getByRole('navigation', { name: 'Views' })).toBeVisible();
  await page.keyboard.press('?');
  const map = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
  await expect(map).toBeVisible();
  await expect(map.getByText('Go to Agents')).toBeVisible();
  await expect(map.getByText('Next row')).toBeVisible();
  await expect(map.getByText('Previous row')).toBeVisible();
});

test('the sidebar folds to its icon rail and stays folded across a reload', async ({ page }) => {
  await page.goto('/agents');
  const sidebar = page.locator('aside.weft-shell-sidebar');
  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  await expect(sidebar).toHaveAttribute('data-cinder-collapsed', '');
  await page.reload();
  await expect(sidebar).toHaveAttribute('data-cinder-collapsed', '');
  // Every destination is still one click away on the rail.
  await expect(page.getByRole('navigation', { name: 'Views' }).getByRole('link')).toHaveCount(
    SHORTCUTS.length,
  );
  await page.getByRole('button', { name: 'Expand sidebar' }).click();
  await expect(sidebar).not.toHaveAttribute('data-cinder-collapsed', '');
  await page.reload();
  await expect(sidebar).not.toHaveAttribute('data-cinder-collapsed', '');
});

test('quick settings has no density switch, and the Sidebar choice survives a reload', async ({
  page,
}) => {
  await resizeAndSettle(page, { width: 1280, height: 900 });
  await page.goto('/agents');
  const outlet = page.locator('main.weft-shell-outlet');
  await expect(outlet).not.toHaveAttribute('data-density', /.*/);
  const sidebar = page.locator('aside.weft-shell-sidebar');
  await page.getByRole('button', { name: 'Quick settings' }).click();
  const panel = page.getByRole('dialog', { name: 'Quick settings' });
  await expect(panel.getByRole('radio', { name: /compact|comfortable/i })).toHaveCount(0);
  await panel.getByRole('radio', { name: 'Collapsed' }).click();
  await expect(sidebar).toHaveAttribute('data-cinder-collapsed', '');
  await page.reload();
  await expect(sidebar).toHaveAttribute('data-cinder-collapsed', '');
  await page.getByRole('button', { name: 'Quick settings' }).click();
  await page
    .getByRole('dialog', { name: 'Quick settings' })
    .getByRole('radio', { name: 'Expanded' })
    .click();
  await expect(sidebar).not.toHaveAttribute('data-cinder-collapsed', '');
});

test('the breadcrumb trail follows the route, and its links open their pages', async ({ page }) => {
  await page.goto('/agents/demo:assistant/memory');
  const trail = page.getByRole('banner').getByRole('navigation', { name: 'Breadcrumb' });
  await expect(trail.getByRole('link', { name: 'Agents' })).toBeVisible();
  await expect(trail.getByText('Memory')).toHaveAttribute('aria-current', 'page');
  await trail.getByRole('link', { name: 'Agents' }).click();
  await expect(page).toHaveURL(/\/agents$/);
  await expect(trail.getByText(VIEW_COPY.agents.label)).toHaveAttribute('aria-current', 'page');
});
