/**
 * An address no route serves answers 404 with the playground's own page: what happened, a search
 * of the components, and a link home. The search hands its words to the home page, which opens
 * its component palette with them already typed (Loupe UI-068).
 */

import { expect, test } from '@playwright/test';

test('an unknown address explains itself, links home and searches the components', async ({
  page,
}) => {
  const response = await page.goto('/no-such-page');
  expect(response?.status()).toBe(404);
  await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
  await expect(page.getByText('Nothing lives at this address.')).toBeVisible();
  const home = page.getByRole('link', { name: 'Go to the component library' });
  await expect(home).toHaveAttribute('href', '/');
  // A document navigation: a client-side one paints the home page before its stylesheet.
  await expect(home).toHaveAttribute('data-velveteen-reload');

  const search = page.getByRole('search').getByRole('searchbox', { name: 'Search the components' });
  await search.fill('modal');
  await search.press('Enter');

  await expect(page).toHaveURL(/\/\?search=modal$/);
  const palette = page.getByRole('dialog', { name: 'Search components' });
  await expect(palette).toBeVisible();
  await expect(palette.getByRole('combobox')).toHaveValue('modal');
  await expect(palette.getByRole('option', { name: 'Modal', exact: true })).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(palette).toBeHidden();
});
