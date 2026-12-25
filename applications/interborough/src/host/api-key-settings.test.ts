import { expect, test } from 'bun:test';

import { desktopSettingsServerHooks } from './api-key-settings.ts';

test('forwards a Settings read over the plain loopback listener from an HTTPS page', async () => {
  const listener = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: (request) => new Response(new URL(request.url).pathname),
  });
  try {
    const port = () => listener.port!;
    const { handleFetch } = desktopSettingsServerHooks({} as never, port);
    // Hosted mode's public origin is HTTPS, so the page and its own read are too.
    const url = new URL('https://interborough.example/api/v1/principal');
    const response = await handleFetch!({
      event: { url, signal: new AbortController().signal },
      request: new Request(url),
    } as never);
    expect(await response.text()).toBe('/api/v1/principal');
  } finally {
    await listener.stop(true);
  }
});
