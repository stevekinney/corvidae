import { expect, test } from '@playwright/test';

import worker from '../scripts/cloudflare-worker.ts';

const origin = 'https://policy.example.invalid';
const beacon = 'https://static.cloudflareinsights.com/beacon.min.js';

for (const path of ['/', '/theme-builder/preview']) {
  test(`enforces the Worker analytics policy on ${path}`, async ({ page }) => {
    const url = new URL(path, origin).href;
    const allowed = [beacon, `${beacon}/v123`, `${origin}/local.js`];
    const denied = [
      `${beacon}.other`,
      'https://static.cloudflareinsights.com/unrelated.js',
      'https://other.example.invalid/beacon.min.js/v123',
    ];
    const scripts = [...allowed, ...denied].map((src) => `<script src="${src}"></script>`).join('');
    const documentResponse = await worker.fetch(new Request(url), {
      ASSETS: {
        fetch: async () =>
          new Response(
            `<!doctype html><body><script>document.body.dataset.inline = 'executed'</script>${scripts}`,
            { headers: { 'content-type': 'text/html' } },
          ),
      },
    });

    // Serve every probe successfully so only the browser's policy can block it.
    await page.route('**/*', async (route) => {
      const request = route.request();
      if (request.url() === url) {
        await route.fulfill({
          status: documentResponse.status,
          headers: Object.fromEntries(documentResponse.headers),
          body: await documentResponse.text(),
        });
      } else if (request.resourceType() === 'script') {
        await route.fulfill({
          contentType: 'application/javascript',
          body: "document.body.append(Object.assign(document.createElement('span'), { textContent: document.currentScript.src }))",
        });
      } else {
        await route.fulfill({ headers: { 'access-control-allow-origin': '*' }, body: 'ok' });
      }
    });

    await page.goto(url);
    expect(await page.locator('body').getAttribute('data-inline')).toBe('executed');
    expect(await page.locator('body > span').allTextContents()).toEqual(allowed);
    const connections = await page.evaluate(async () => {
      const results = await Promise.allSettled([
        fetch('/cdn-cgi/rum'),
        fetch('https://cloudflareinsights.com/cdn-cgi/rum'),
        fetch('https://static.cloudflareinsights.com/cdn-cgi/rum'),
      ]);
      return results.map((result) => result.status);
    });
    expect(connections).toEqual(['fulfilled', 'rejected', 'rejected']);
  });
}
