/// <reference lib="dom" />
import { E2E_SHOWCASE_URL } from './e2e-constants.ts';
import { expect, test } from './fixtures.ts';

test.use({
  baseURL: E2E_SHOWCASE_URL,
  viewport: { width: 375, height: 900 },
  hasTouch: true,
  isMobile: true,
});

test('record the existing Schedule Workflow picker with no code face', async ({ page }, info) => {
  await page.goto('/schedules/new');
  const picker = page.getByRole('combobox', { name: /^Workflow/ });
  await expect(picker).toContainText('Pick a workflow');
  await expect(picker).not.toHaveAttribute('aria-busy', 'true');
  await page.evaluate(() => document.fonts.ready);
  const closed = await picker.evaluate((trigger) => {
    const placeholder = trigger.querySelector<HTMLElement>('.cinder-combobox__trigger-value');
    const chevron = trigger.parentElement?.querySelector('.cinder-combobox__chevron');
    if (!placeholder || !chevron) throw new Error('Missing Schedule Workflow picker parts');
    const range = document.createRange();
    range.selectNodeContents(placeholder);
    const text = range.getBoundingClientRect();
    const arrow = chevron.getBoundingClientRect();
    const field = trigger.getBoundingClientRect();
    return {
      placeholder: placeholder.textContent?.trim(),
      offset: (text.top + text.bottom - arrow.top - arrow.bottom) / 2,
      fieldHeight: field.height,
      touch: matchMedia('(any-pointer: coarse)').matches,
      viewport: document.documentElement.clientWidth,
    };
  });
  expect(closed.touch).toBe(true);
  expect(closed.viewport).toBe(375);
  await info.attach('closed Schedule Workflow picker', {
    body: await page.screenshot({ animations: 'disabled' }),
    contentType: 'image/png',
  });

  await picker.tap();
  await expect(picker).toHaveAttribute('aria-expanded', 'true');
  const target = await picker.getAttribute('aria-controls');
  if (!target) throw new Error('Workflow picker has no associated panel.');
  const list = page.locator(`[id=${JSON.stringify(target)}]`);
  await expect(list).toHaveAttribute('role', 'listbox');
  const panel = page.locator('.cinder-combobox__panel').filter({ has: list });
  await expect(panel).toBeVisible();
  const option = panel.getByRole('option').first();
  await expect(option).toBeVisible();
  const open = await panel.evaluate((element) => {
    const firstOption = element.querySelector('[role=option]');
    if (!firstOption) throw new Error('Missing Schedule Workflow option');
    const rect = element.getBoundingClientRect();
    return {
      docked: element.getAttribute('data-cinder-sheet'),
      left: rect.left,
      right: rect.right,
      width: rect.width,
      optionHeight: firstOption.getBoundingClientRect().height,
    };
  });
  console.log('COR-2805 closed Schedule picker ' + JSON.stringify(closed));
  console.log('COR-2805 open Schedule picker ' + JSON.stringify(open));
  expect(open.docked).toBe('docked');
  await info.attach('open Schedule Workflow picker', {
    body: await page.screenshot({ animations: 'disabled' }),
    contentType: 'image/png',
  });
});
