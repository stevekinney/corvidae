/// <reference lib="dom" />
/**
 * COR-2327 B2: in a narrow PageHeader (20rem, under the 32rem container query), the default puts
 * the actions on a row of their own under the title and the status; `narrowActions="beside-status"`
 * puts them at the inline end of the status's row, so the header is that row's height shorter.
 * Measured on the `page-header` assertion fixture with `?narrow-actions=1`, which adds the two
 * headers without touching the default fixture's baselines. Every box is read in one pass.
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test } from '@playwright/test';

for (const colorScheme of ['light', 'dark'] as const) {
  test(`an enlarged Namespaces title stays readable in ${colorScheme}`, async ({
    page,
  }, testInfo) => {
    await page.addInitScript(
      (theme) => localStorage.setItem('browser-fixture-theme', theme),
      colorScheme,
    );
    await page.emulateMedia({ colorScheme });
    await resizeAndSettle(page, { width: 320, height: 750 });
    await page.goto(`${fixtureRoute('page-header')}&zoom-heading=1`);
    await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
    await expect(page.locator('html')).toHaveCSS('color-scheme', colorScheme);
    const section = page.getByTestId('enlarged-heading');
    const title = section.getByRole('heading', { name: 'Namespaces', exact: true });
    await expect(title).toBeVisible();
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const fragments = () =>
      title.evaluate((element) => {
        const text = document.createTreeWalker(element, NodeFilter.SHOW_TEXT).nextNode();
        if (!(text instanceof Text)) throw new Error('Expected a text heading.');
        const rows = new Map<number, string>();
        const box = element.getBoundingClientRect();
        const range = new Range();
        let outsideInline = false;
        for (let index = 0; index < text.length; index += 1) {
          range.setStart(text, index);
          range.setEnd(text, index + 1);
          const rect = range.getBoundingClientRect();
          rows.set(rect.top, (rows.get(rect.top) ?? '') + text.data[index]);
          outsideInline ||= rect.left < box.left - 1 || rect.right > box.right + 1;
        }
        const style = getComputedStyle(element);
        return {
          lines: [...rows.values()],
          outsideInline,
          // Some fonts contribute a few pixels of vertical overflow within one visible line.
          // A hidden line adds a full line height to the scroll area.
          hiddenLines:
            element.scrollHeight - element.clientHeight >= parseFloat(style.lineHeight) / 2,
          fontSize: parseFloat(style.fontSize),
        };
      });
    const normal = await fragments();
    expect(normal.lines).toEqual(['Namespaces']);

    await page.addStyleTag({ content: 'html { font-size: 200%; }' });
    await expect(page.locator('html')).toHaveCSS('font-size', '32px');
    const enlargedPath = testInfo.outputPath('enlarged-namespaces.png');
    await section.screenshot({ path: enlargedPath });
    await testInfo.attach('320px at 200 percent', { path: enlargedPath, contentType: 'image/png' });
    const enlarged = await fragments();
    expect(enlarged).toMatchObject({
      lines: ['Namespaces'],
      outsideInline: false,
      hiddenLines: false,
    });
    expect(enlarged.fontSize).toBe(2 * normal.fontSize);
    const longTitle = section.getByRole('heading', { name: /^unbrokenIdentifier/ });
    await expect(longTitle).toBeVisible();
    expect(await longTitle.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(
      0,
    );
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
    await resizeAndSettle(page, { width: 1280, height: 900 });
    const desktop = await fragments();
    expect(desktop.lines).toEqual(['Namespaces']);
    expect(desktop.fontSize).toBe(48);
    const desktopPath = testInfo.outputPath('desktop-namespaces.png');
    await section.screenshot({ path: desktopPath });
    await testInfo.attach('1280px control', { path: desktopPath, contentType: 'image/png' });
  });
}

test('spacing utilities resolve scoped theme values', async ({ page }) => {
  await page.goto(fixtureRoute('page-header'), { waitUntil: 'load' });
  const largeTitle = page.getByTestId('large-title-rest');
  const hero = page.getByTestId('hero-accent');
  await expect(largeTitle).toHaveCSS('margin-block-start', '16px');
  await page.addStyleTag({
    content: '[data-testid="large-title-rest"] { --cinder-space-4: 27px; }',
  });
  await expect(largeTitle).toHaveCSS('margin-block-start', '27px');
  await expect(hero).toHaveCSS('margin-block-start', '16px');
});

test('a narrow header puts its actions beside the status only when asked, and is shorter for it', async ({
  page,
}) => {
  await page.goto(`${fixtureRoute('page-header')}&narrow-actions=1`, { waitUntil: 'load' });
  await page.locator('[data-testid="narrow-beside-status"]').waitFor({ state: 'visible' });
  const read = await page.evaluate(() => {
    const measure = (placement: string) => {
      const root = document.querySelector(`[data-testid="narrow-${placement}"]`);
      const box = (selector: string) => {
        const element = root?.querySelector(selector);
        if (!element) return null;
        const { top, bottom, left, right } = element.getBoundingClientRect();
        return { top, bottom, left, right };
      };
      return {
        header: box('.cinder-page-header'),
        title: box('.cinder-page-header__title'),
        status: box('.cinder-page-header__status'),
        actions: box('.cinder-page-header__actions'),
      };
    };
    return { ownRow: measure('own-row'), besideStatus: measure('beside-status') };
  });
  const { ownRow, besideStatus } = read;
  // The default: the actions start under the status, at the header's start edge.
  expect(ownRow.actions!.top).toBeGreaterThanOrEqual(ownRow.status!.bottom - 1);
  expect(Math.abs(ownRow.actions!.left - ownRow.header!.left)).toBeLessThanOrEqual(1);
  // Beside the status: under the title, on the status's row, at the inline end.
  expect(besideStatus.actions!.top).toBeGreaterThanOrEqual(besideStatus.title!.bottom - 1);
  expect(besideStatus.actions!.top).toBeLessThan(besideStatus.status!.bottom);
  expect(besideStatus.actions!.bottom).toBeGreaterThan(besideStatus.status!.top);
  expect(besideStatus.actions!.left).toBeGreaterThanOrEqual(besideStatus.status!.right - 1);
  expect(Math.abs(besideStatus.actions!.right - besideStatus.header!.right)).toBeLessThanOrEqual(1);
  // And the header is shorter by about the row the actions no longer take.
  const ownHeight = ownRow.header!.bottom - ownRow.header!.top;
  const besideHeight = besideStatus.header!.bottom - besideStatus.header!.top;
  expect(ownHeight - besideHeight).toBeGreaterThan(20);
});

test('a narrow header with no status puts its actions beside the title, not alone on a second row', async ({
  page,
}) => {
  await page.goto(`${fixtureRoute('page-header')}&narrow-actions=1`, { waitUntil: 'load' });
  const root = page.locator('[data-testid="narrow-beside-status-no-status"]');
  await root.waitFor({ state: 'visible' });
  const read = await root.evaluate((element) => {
    const box = (selector: string) => {
      const found = element.querySelector(selector);
      if (!found) return null;
      const { top, bottom, left, right } = found.getBoundingClientRect();
      return { top, bottom, left, right };
    };
    return {
      header: box('.cinder-page-header'),
      title: box('.cinder-page-header__title'),
      status: box('.cinder-page-header__status'),
      actions: box('.cinder-page-header__actions'),
    };
  });
  expect(read.status).toBeNull();
  const { header, title, actions } = read;
  // On the title's line: the two boxes overlap vertically, the actions after the title, at the
  // inline end.
  expect(actions!.top).toBeLessThan(title!.bottom);
  expect(actions!.bottom).toBeGreaterThan(title!.top);
  expect(actions!.left).toBeGreaterThanOrEqual(title!.right - 1);
  expect(Math.abs(actions!.right - header!.right)).toBeLessThanOrEqual(1);
  // And the header is no taller than its tallest part, so there is no second row.
  const headerHeight = header!.bottom - header!.top;
  expect(headerHeight).toBeLessThanOrEqual(
    Math.max(title!.bottom - title!.top, actions!.bottom - actions!.top) + 1,
  );
});

test('regular header actions follow their own size tokens', async ({ page }) => {
  await page.goto(`${fixtureRoute('page-header')}&action-sizes=1`, { waitUntil: 'load' });
  const compact = page.getByTestId('compact-actions');
  const regular = page.getByTestId('regular-actions');
  const heights = await regular.evaluate((element) => {
    const probe = document.createElement('div');
    element.append(probe);
    const resolve = (token: string) => {
      probe.style.height = `var(${token})`;
      return getComputedStyle(probe).height;
    };
    const values = {
      medium: resolve('--cinder-button-height-md'),
      large: resolve('--cinder-button-height-lg'),
    };
    probe.remove();
    return values;
  });

  // A narrow header raises its compact actions to the small control height, so the compact height
  // is read where those actions sit, not beside the regular ones.
  const compactHeight = await compact
    .getByRole('button', { name: 'Publish' })
    .evaluate((button) => {
      const probe = document.createElement('div');
      button.parentElement!.append(probe);
      probe.style.height = 'var(--_cinder-compact-control-height)';
      const height = getComputedStyle(probe).height;
      probe.remove();
      return height;
    });
  for (const label of ['Publish', 'New release', 'More actions']) {
    await expect(compact.getByRole('button', { name: label })).toHaveCSS('height', compactHeight);
  }

  await expect(regular.getByRole('button', { name: 'Publish' })).toHaveCSS('height', heights.large);
  await expect(regular.getByRole('button', { name: 'New release' })).toHaveCSS(
    'height',
    heights.medium,
  );
  await expect(regular.getByRole('button', { name: 'More actions' })).toHaveCSS(
    'height',
    heights.medium,
  );
});
