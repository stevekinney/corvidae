import { loadManifest, VIEWPORTS } from '@lostgradient/testing';
import { expect, test } from '@lostgradient/testing/playwright/component-page-fixture';

const desktop = VIEWPORTS.find((viewport) => viewport.name === 'desktop');
const mobile = VIEWPORTS.find((viewport) => viewport.name === 'mobile');
const megaMenuEntry = loadManifest().find((entry) => entry.slug === 'mega-menu');

if (!megaMenuEntry) {
  throw new Error('Cached testing manifest does not include slug "mega-menu".');
}

if (!desktop) {
  throw new Error('Desktop viewport fixture is missing.');
}

if (!mobile) {
  throw new Error('Mobile viewport fixture is missing.');
}

test('nested submenu keyboard navigation stays scoped inside a shadow root', async ({
  componentPage,
}) => {
  const page = await componentPage.open({
    entry: megaMenuEntry,
    theme: 'light',
    viewport: desktop,
  });

  await page.locator('.cinder-mega-menu').evaluate((menu) => {
    const host = document.createElement('div');
    const shadow = host.attachShadow({ mode: 'open' });
    document.body.append(host);
    shadow.append(menu);
  });

  const products = page.locator('summary', { hasText: 'Products' });
  await products.focus();
  await products.press('ArrowDown');
  await expect(page.getByRole('link', { name: 'Components' })).toBeFocused();

  await page.getByRole('link', { name: 'Components' }).press('Tab');
  await page.getByRole('link', { name: 'Design tokens' }).press('Tab');
  const frontend = page.locator('summary', { hasText: 'Frontend' });
  await expect(frontend).toBeFocused();
  await frontend.press('ArrowDown');
  const backend = page.locator('summary', { hasText: 'Backend' });
  await expect(backend).toBeFocused();
  await backend.press('ArrowRight');
  const apis = page.getByRole('link', { name: 'APIs' });
  await expect(apis).toBeFocused();
  await apis.press('ArrowLeft');
  await expect(backend).toBeFocused();
  await backend.press('Escape');
  await expect(products).toBeFocused();
  await expect(page.locator('details[open] .cinder-mega-menu__content')).toHaveCount(0);
});

test('mobile submenu layout wraps the flyout beneath its list without overflowing', async ({
  componentPage,
}) => {
  const page = await componentPage.open({
    entry: megaMenuEntry,
    theme: 'light',
    viewport: mobile,
  });

  await page.locator('summary', { hasText: 'Products' }).click();
  const frontend = page.locator('summary', { hasText: 'Frontend' });
  await frontend.focus();
  await frontend.press('ArrowDown');
  const backend = page.locator('summary', { hasText: 'Backend' });
  await expect(backend).toBeFocused();
  await backend.press('ArrowRight');
  await expect(page.getByRole('link', { name: 'APIs' })).toBeFocused();

  const layout = await page.locator('.cinder-mega-menu__sub').evaluate((submenu) => {
    // The list items add no box, so the list ends where its last trigger does.
    const triggers = submenu.querySelectorAll('.cinder-mega-menu__submenu-trigger');
    const list = triggers[triggers.length - 1]?.getBoundingClientRect();
    const panel = submenu
      .querySelector('details[open] > .cinder-mega-menu__submenu-panel')
      ?.getBoundingClientRect();
    if (!list || !panel) throw new Error('Missing nested submenu layout regions.');
    return {
      // On a phone the flyout wraps beneath its list instead of being squeezed beside it.
      panelIsBeneath: panel.top >= list.bottom - 1,
      viewportOverflows:
        document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    };
  });
  expect(layout).toEqual({ panelIsBeneath: true, viewportOverflows: false });
});
