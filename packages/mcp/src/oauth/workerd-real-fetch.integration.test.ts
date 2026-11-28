import { withWorker } from '@lostgradient/workerd-testing';
import { expect, test } from 'bun:test';

const entry = new URL('./workerd-real-fetch-fixture.ts', import.meta.url).pathname;
const issuer = 'https://issuer.test';
const metadataUrl = 'https://upstream.test/metadata';

function metadataDocument(redirectUris: string[]) {
  return {
    client_id: metadataUrl,
    client_name: 'Metadata client',
    redirect_uris: redirectUris,
    token_endpoint_auth_method: 'none',
  };
}

test('fetches a client metadata document with the real workerd fetch', async () => {
  const requests: { url: string; redirect: string }[] = [];
  await withWorker(
    {
      entry,
      outboundService: (request) => {
        requests.push({ url: request.url, redirect: request.redirect });
        return Response.json(metadataDocument(['https://issuer.test/callback']));
      },
    },
    async ({ dispatchFetch }) => {
      const response = await dispatchFetch(
        `${issuer}/safe-fetch?${new URLSearchParams({ url: metadataUrl })}`,
      );
      const result = (await response.json()) as { status?: number; body?: string; reason?: string };
      expect(result.reason).toBeUndefined();
      expect(result.status).toBe(200);
      expect(JSON.parse(result.body!).client_id).toBe(metadataUrl);
      expect(requests.map((request) => request.url)).toEqual([metadataUrl]);
    },
  );
});

test('refuses a 302 from the metadata URL under workerd', async () => {
  await withWorker(
    {
      entry,
      outboundService: () =>
        new Response(null, { status: 302, headers: { location: 'https://elsewhere.test/' } }),
    },
    async ({ dispatchFetch }) => {
      const response = await dispatchFetch(
        `${issuer}/safe-fetch?${new URLSearchParams({ url: metadataUrl })}`,
      );
      expect(await response.json()).toEqual({ reason: 'redirect_refused' });
    },
  );
});
