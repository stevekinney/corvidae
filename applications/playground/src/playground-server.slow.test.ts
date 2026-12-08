import { describe, expect, it } from 'bun:test';

import { PORT, handleRequest } from './playground-server.ts';

// Warm the shared Velveteen generation outside test bodies before checking Chat's CSS.
const manifestWarmup = await handleRequest(new Request(`http://localhost:${PORT}/api/manifest`));
if (!manifestWarmup.ok) {
  throw new Error(`[server.slow.test] manifest warmup returned ${manifestWarmup.status}`);
}

function req(path: string, options?: RequestInit): Request {
  return new Request(`http://localhost:${PORT}${path}`, options);
}

describe('/page/:name for extracted Chat pages', () => {
  it('loads package-owned component CSS for extracted Chat pages', async () => {
    const response = await handleRequest(req('/page/chat'));
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('href="/package-components/chat/chat/chat.css"');

    const stylesheet = await handleRequest(req('/package-components/chat/chat/chat.css'));
    expect(stylesheet.status).toBe(200);
    expect(stylesheet.headers.get('Content-Type')).toBe('text/css');
    expect(await stylesheet.text()).toContain('.cinder-chat');
  });
});
