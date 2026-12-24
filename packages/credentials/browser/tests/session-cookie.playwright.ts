import { expect, test } from '@playwright/test';

test('the browser sends a session cookie for http://localhost back', async ({ page, baseURL }) => {
  const origin = `http://localhost:${new URL(baseURL!).port}`;
  await page.goto(`${origin}/who`);
  await expect(page.locator('body')).toHaveText('nobody');
  await page.goto(`${origin}/sign-in`);
  await page.goto(`${origin}/who`);
  await expect(page.locator('body')).toHaveText('person');
});
