/// <reference lib="dom" />
/**
 * Fixtures served with a `Content-Security-Policy` that loads no images, and a check that a drawn
 * mark still paints there. Only a browser enforces the policy or paints.
 */
import type { Locator, Page } from '@playwright/test';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';

const POLICY =
  "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; font-src 'self'";

/** Serves every fixture page under the policy. Returns the violations, as they are reported. */
export async function serveWithStrictContentPolicy(
  page: Page,
  colorScheme: 'light' | 'dark',
): Promise<string[]> {
  // The fixture host takes its theme from storage, not from the media query.
  await page.addInitScript((theme) => {
    localStorage.setItem('browser-fixture-theme', theme);
  }, colorScheme);
  await page.route('**/page/**', async (intercepted) => {
    const response = await intercepted.fetch();
    await intercepted.fulfill({
      response,
      headers: { ...response.headers(), 'content-security-policy': POLICY },
    });
  });
  const violations: string[] = [];
  page.on('console', (message) => {
    if (/Content Security Policy/i.test(message.text())) violations.push(message.text());
  });
  return violations;
}

/**
 * Whether hiding the mark visibly changes the element that holds it. Hiding it also re-rasterizes
 * what is behind, so anti-aliasing and near-identical colours are not counted as a change.
 */
export async function paints(mark: Locator): Promise<boolean> {
  await mark.page().mouse.move(0, 0);
  // A Popover's wrapper around its trigger is `display: contents`, so it has no box to capture.
  const owner = mark.locator(
    'xpath=ancestor::*[not(contains(@class, "cinder-popover__trigger"))][1]',
  );
  const shown = await owner.screenshot({ animations: 'disabled' });
  const style = await mark.evaluate((element) => {
    const before = element.getAttribute('style');
    element.setAttribute('style', `${before ?? ''};visibility:hidden`);
    return before;
  });
  const hidden = await owner.screenshot({ animations: 'disabled' });
  await mark.evaluate((element, before) => {
    if (before === null) element.removeAttribute('style');
    else element.setAttribute('style', before);
  }, style);
  const before = PNG.sync.read(shown);
  const after = PNG.sync.read(hidden);
  const changed = pixelmatch(before.data, after.data, undefined, before.width, before.height, {
    threshold: 0.1,
  });
  return changed > 0;
}
