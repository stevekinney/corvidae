import { openFixture } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test } from '@playwright/test';

test('records the RTL fixture mount and all part readiness', async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') errors.push(message.text());
  });
  await openFixture(page, 'rtl-logical-insets');
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const observed = await page.evaluate(() => ({
    pathname: location.pathname,
    heading: document.querySelector('h1')?.innerText,
    body: document.body.innerText.slice(0, 900),
    controls: Array.from(document.querySelectorAll('[data-part]'), (element) => ({
      part: element.getAttribute('data-part'),
      direction: element.getAttribute('data-direction'),
      children: Array.from(element.children, child => child.className).slice(0, 3),
    })),
  }));
  console.log(JSON.stringify({ observed, errors }));
  await testInfo.attach('fixture-mount', { body: JSON.stringify({ observed, errors }), contentType:'application/json' });
  expect(observed.controls.length).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});
