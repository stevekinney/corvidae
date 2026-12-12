/**
 * What the audit specs share about the Audit log's address. On a fresh visit at a desktop width the
 * page opens the newest event and adds `?record=<key>` (a replace), so the bare `/health/audit` is
 * only a passing moment. Other specifications share the host, so no record key is pinned.
 */
import type { Page } from '@playwright/test';

import { VIEW_COPY } from '~/src/application/copy/view-pages.ts';
import { expect } from './fixtures.ts';

/** The width below which the three filters are in the Filter sheet instead of in the row. */
const PHONE_WIDTH = 640;

/** Whether the page is a phone, where Who, the period and the action live in the Filter sheet. */
function isPhone(page: Page): boolean {
  return (page.viewportSize()?.width ?? PHONE_WIDTH) < PHONE_WIDTH;
}

/** Opens the phone's Filter sheet on the row named `label`, which lists that filter's options. */
async function openPhoneFilter(page: Page, label: string): Promise<void> {
  const row = page.locator('.cinder-filter-bar__menu-row', {
    hasText: new RegExp(`^\\s*${label}`),
  });
  if (!(await row.isVisible())) {
    await page
      .locator('main')
      .getByRole('button', { name: /^Filter/ })
      .click();
  }
  await expect(row).toBeVisible();
  if ((await row.getAttribute('aria-expanded')) !== 'true') await row.click();
  await expect(row).toHaveAttribute('aria-expanded', 'true');
}

/** Closes the phone's Filter sheet, which would otherwise cover the page. */
async function closePhoneFilter(page: Page): Promise<void> {
  await page.locator('.cinder-filter-bar__menu-done').click();
  await expect(page.locator('.cinder-filter-bar__menu-done')).toBeHidden();
}

/**
 * Chooses an Audit filter. At a desktop width it is the row's listbox; on a phone it is the radio
 * in the Filter sheet, which is then closed.
 */
export async function chooseAuditFilter(page: Page, label: string, option: string): Promise<void> {
  if (isPhone(page)) {
    await openPhoneFilter(page, label);
    await page.getByRole('radio', { name: option, exact: true }).check();
    await closePhoneFilter(page);
    return;
  }
  await page.getByRole('combobox', { name: label, exact: true }).click();
  await page.getByRole('option', { name: option, exact: true }).click();
}

/** Requires an Audit filter to read `value`: the select's face, or the checked radio in the sheet. */
export async function expectAuditFilter(page: Page, label: string, value: string): Promise<void> {
  if (isPhone(page)) {
    await openPhoneFilter(page, label);
    await expect(page.getByRole('radio', { name: value, exact: true })).toBeChecked();
    await closePhoneFilter(page);
    return;
  }
  await expect(page.locator('main').getByLabel(label, { exact: true })).toHaveText(value);
}

/**
 * Requires the audit path, with or without a record, then waits for the first audit row or the
 * empty state. The path comes first: another page can hold a table row too, so a row alone does not
 * say the Audit log opened, and a wrong page then fails on its address.
 */
export async function expectAuditSettled(page: Page): Promise<void> {
  await expect(page).toHaveURL(
    (url) =>
      url.pathname === '/health/audit' &&
      [...url.searchParams.keys()].every((key) => key === 'record'),
  );
  const firstRow = page.locator('main tbody tr[data-cinder-row-id]').first();
  const emptyState = page.getByRole('heading', { name: VIEW_COPY.audit.empty?.title ?? '' });
  await expect(firstRow.or(emptyState)).toBeVisible();
}
