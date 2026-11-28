import { withWorker } from '@lostgradient/workerd-testing';
import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';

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

test('authorizes a metadata document client on an ephemeral loopback port', async () => {
  await withWorker(
    {
      entry,
      outboundService: () =>
        Response.json(metadataDocument(['http://localhost/callback', 'http://127.0.0.1/callback'])),
    },
    async ({ dispatchFetch }) => {
      const request = (path: string, init?: Parameters<typeof dispatchFetch>[1]) =>
        dispatchFetch(`${issuer}${path}`, init);
      const redirect = 'http://localhost:59375/callback';
      const verifier = 'a'.repeat(43);
      const page = await request(
        `/oauth/authorize?${new URLSearchParams({
          client_id: metadataUrl,
          redirect_uri: redirect,
          response_type: 'code',
          code_challenge: createHash('sha256').update(verifier).digest('base64url'),
          code_challenge_method: 'S256',
          resource: `${issuer}/protected`,
        })}`,
      );
      expect(page.status).toBe(200);
      const html = await page.text();
      const approval = await request('/oauth/authorize', {
        method: 'POST',
        redirect: 'manual',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          transaction: /name="transaction" value="([^"]+)"/.exec(html)![1]!,
          csrf: /name="csrf" value="([^"]+)"/.exec(html)![1]!,
          client_id: metadataUrl,
          decision: 'approve',
        }),
      });
      const location = approval.headers.get('location')!;
      expect(location.startsWith(`${redirect}?`)).toBe(true);
      const token = await request('/oauth/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          client_id: metadataUrl,
          code: new URL(location).searchParams.get('code')!,
          redirect_uri: redirect,
          code_verifier: verifier,
          resource: `${issuer}/protected`,
        }),
      });
      expect(token.status).toBe(200);
    },
  );
});
