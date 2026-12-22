import type { Frame, Page } from '@playwright/test';

/**
 * Loads a fixture page in an `allow-scripts` sandboxed frame, so it runs with an opaque origin as
 * an embedded app does. Such an origin loads module scripts only with CORS, which the fixture
 * server does not send, so every response gains the header here.
 */
export async function sandboxedFixtureFrame(page: Page, url: string): Promise<Frame> {
  // The fixture host remembers the theme in `localStorage`, which an opaque origin refuses.
  await page.addInitScript(() => {
    try {
      void window.localStorage;
    } catch {
      const entries = new Map<string, string>();
      Object.defineProperty(window, 'localStorage', {
        value: {
          getItem: (key: string) => entries.get(key) ?? null,
          setItem: (key: string, value: string) => void entries.set(key, value),
          removeItem: (key: string) => void entries.delete(key),
        },
      });
    }
  });
  await page.route('**/*', async (intercepted) => {
    const response = await intercepted.fetch();
    await intercepted.fulfill({
      response,
      headers: { ...response.headers(), 'access-control-allow-origin': '*' },
    });
  });
  const source = url.replaceAll('&', '&amp;');
  await page.setContent(
    `<iframe sandbox="allow-scripts" title="fixture" src="${source}" style="width:640px;height:480px"></iframe>`,
  );
  const handle = await page.locator('iframe').elementHandle();
  const frame = await handle?.contentFrame();
  if (!frame) throw new Error('Expected the sandboxed fixture frame.');
  await frame.waitForLoadState('load');
  return frame;
}
