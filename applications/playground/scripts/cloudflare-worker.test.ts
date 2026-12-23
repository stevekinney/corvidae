import { expect, test } from 'bun:test';

import worker from './cloudflare-worker.ts';

const origin = 'https://example.com';

test('redirects legacy links before fetching an asset and preserves their query', async () => {
  const response = await worker.fetch(new Request(`${origin}/c/button?view=playground`), {
    ASSETS: {
      fetch: () => {
        throw new Error('Legacy link reached the asset binding');
      },
    },
  });
  expect(response.status).toBe(301);
  expect(response.headers.get('location')).toBe('/page/button?view=playground');
});

test('overrides the static asset MIME type for Velveteen page data', async () => {
  const response = await worker.fetch(new Request(`${origin}/_page-data/route.data`), {
    ASSETS: {
      fetch: async () =>
        new Response('route data', {
          headers: { 'content-type': 'application/octet-stream', etag: '"asset"' },
        }),
    },
  });
  expect(response.headers.get('content-type')).toBe('application/x-velveteen-data; charset=utf-8');
  expect(response.headers.get('etag')).toBe('"asset"');
  expect(await response.text()).toBe('route data');
});

test('preserves the preview framing exception and the asset binding’s 404 status', async () => {
  const env = {
    ASSETS: {
      fetch: async (request: Request) =>
        new URL(request.url).pathname === '/theme-builder/preview'
          ? new Response('preview')
          : new Response('missing', { status: 404 }),
    },
  };
  const preview = await worker.fetch(new Request(`${origin}/theme-builder/preview`), env);
  expect(preview.headers.get('content-security-policy')).toContain("frame-ancestors 'self'");
  const missing = await worker.fetch(new Request(`${origin}/theme-builder/preview/missing`), env);
  expect(missing.status).toBe(404);
  expect(missing.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
});

test('never lets a missing asset be stored, so a deploy still rolling out cannot stick', async () => {
  const answer = (status: number) =>
    worker.fetch(new Request(`${origin}/assets/digest/chunk.js`), {
      ASSETS: { fetch: async () => new Response('asset', { status }) },
    });
  const missing = await answer(404);
  expect(missing.headers.get('cache-control')).toBe('no-store');
  const found = await answer(200);
  expect(found.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
});

test('answers /mcp and its server card itself, and sends every other path to the assets', async () => {
  const paths: string[] = [];
  const env = {
    ASSETS: {
      fetch: async (request: Request) => {
        paths.push(new URL(request.url).pathname);
        return new Response('asset');
      },
    },
  };
  const get = await worker.fetch(new Request(`${origin}/mcp`), env);
  expect(get.status).toBe(405);
  const card = await worker.fetch(new Request(`${origin}/mcp/server-card`), env);
  expect(card.status).toBe(200);
  expect(await card.json()).toMatchObject({ name: 'cinder' });
  const refused = await worker.fetch(
    new Request(`${origin}/mcp`, { method: 'POST', headers: { origin: 'null' } }),
    env,
  );
  expect(refused.status).toBe(403);
  expect(paths).toEqual([]);
  const other = await worker.fetch(new Request(`${origin}/mcpx`), env);
  expect(await other.text()).toBe('asset');
  expect(paths).toEqual(['/mcpx']);
});
