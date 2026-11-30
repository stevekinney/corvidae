import { withWorker } from '@lostgradient/workerd-testing';
import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';

const entry = new URL('./workerd-default-lookup-fixture.ts', import.meta.url).pathname;
const issuer = 'https://issuer.test';
const metadataUrl = 'https://upstream.test/metadata';
const publicIpv4 = '93.184.216.34';
const publicIpv6 = '2606:2800:220:1:248:1893:25c8:1946';

type Answer = { name: string; type: number; TTL: number; data: string };
type DnsReply = Response | { status?: number; answers?: Answer[] };

const answer = (type: number, data: string): Answer => ({
  name: 'upstream.test',
  type,
  TTL: 60,
  data,
});

function dnsResponse(host: string, type: number, reply: DnsReply): Response {
  if (reply instanceof Response) return reply;
  return Response.json({
    Status: reply.status ?? 0,
    Question: [{ name: host, type }],
    ...(reply.answers ? { Answer: reply.answers } : {}),
  });
}

/** Records every outbound request in order and answers DNS queries and the metadata document. */
function outbound(replies: { A: DnsReply; AAAA: DnsReply }) {
  const seen: string[] = [];
  const service = (request: Request) => {
    const url = new URL(request.url);
    if (url.hostname === 'cloudflare-dns.com') {
      const type = url.searchParams.get('type') as 'A' | 'AAAA';
      seen.push(type);
      return dnsResponse(url.searchParams.get('name')!, type === 'A' ? 1 : 28, replies[type]);
    }
    seen.push(request.url);
    return Response.json({
      client_id: metadataUrl,
      client_name: 'Metadata client',
      redirect_uris: ['https://issuer.test/callback'],
      token_endpoint_auth_method: 'none',
    });
  };
  return { seen, service };
}

const goodReplies = {
  A: { answers: [answer(1, publicIpv4)] },
  AAAA: { answers: [answer(28, publicIpv6)] },
};

function authorizeUrl(verifier: string) {
  return `${issuer}/oauth/authorize?${new URLSearchParams({
    client_id: metadataUrl,
    redirect_uri: 'https://issuer.test/callback',
    response_type: 'code',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    resource: `${issuer}/protected`,
  })}`;
}

async function safeFetchReason(replies: { A: DnsReply; AAAA: DnsReply }) {
  const { seen, service } = outbound(replies);
  let result: { status?: number; reason?: string } = {};
  await withWorker({ entry, outboundService: service }, async ({ dispatchFetch }) => {
    const response = await dispatchFetch(
      `${issuer}/safe-fetch?${new URLSearchParams({ url: metadataUrl })}`,
    );
    result = (await response.json()) as typeof result;
  });
  return { seen, result };
}

test('authorizes a metadata document client with the default lookup and no lookupImpl', async () => {
  const { seen, service } = outbound(goodReplies);
  await withWorker({ entry, outboundService: service }, async ({ dispatchFetch }) => {
    const verifier = 'a'.repeat(43);
    const page = await dispatchFetch(authorizeUrl(verifier));
    expect(page.status).toBe(200);
    const html = await page.text();
    const approval = await dispatchFetch(`${issuer}/oauth/authorize`, {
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
    const code = new URL(approval.headers.get('location')!).searchParams.get('code');
    expect(code).toBeTruthy();
    const token = await dispatchFetch(`${issuer}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: metadataUrl,
        code: code!,
        redirect_uri: 'https://issuer.test/callback',
        code_verifier: verifier,
        resource: `${issuer}/protected`,
      }),
    });
    expect(token.status).toBe(200);
  });
  const metadataIndex = seen.indexOf(metadataUrl);
  expect(metadataIndex).toBeGreaterThanOrEqual(2);
  expect(seen.slice(0, metadataIndex).toSorted((left, right) => left.localeCompare(right))).toEqual(
    ['A', 'AAAA'],
  );
});

test('refuses the flow when the A query answers a private address', async () => {
  const { seen, service } = outbound({
    A: { answers: [answer(1, '10.0.0.1')] },
    AAAA: goodReplies.AAAA,
  });
  await withWorker({ entry, outboundService: service }, async ({ dispatchFetch }) => {
    const page = await dispatchFetch(authorizeUrl('a'.repeat(43)));
    expect(page.status).not.toBe(200);
  });
  expect(seen).not.toContain(metadataUrl);
  const direct = await safeFetchReason({
    A: { answers: [answer(1, '10.0.0.1')] },
    AAAA: goodReplies.AAAA,
  });
  expect(direct.result).toEqual({ reason: 'blocked_address' });
  expect(direct.seen).not.toContain(metadataUrl);
});

test('refuses with dns_resolution_failed when a query answers Status 2', async () => {
  const direct = await safeFetchReason({ A: goodReplies.A, AAAA: { status: 2 } });
  expect(direct.result).toEqual({ reason: 'dns_resolution_failed' });
  expect(direct.seen).not.toContain(metadataUrl);
});

test('refuses when public A has an AAAA query answering HTTP 500', async () => {
  // Workerd 1.20260730.1's own node:dns swallows this failure and returns only the A address.
  const { seen, service } = outbound({
    A: goodReplies.A,
    AAAA: new Response('boom', { status: 500 }),
  });
  await withWorker({ entry, outboundService: service }, async ({ dispatchFetch }) => {
    const page = await dispatchFetch(authorizeUrl('a'.repeat(43)));
    expect(page.status).not.toBe(200);
  });
  expect(seen).not.toContain(metadataUrl);
  const direct = await safeFetchReason({
    A: goodReplies.A,
    AAAA: new Response('boom', { status: 500 }),
  });
  expect(direct.result).toEqual({ reason: 'dns_resolution_failed' });
  expect(direct.seen).not.toContain(metadataUrl);
});

test('refuses when public A has an AAAA query answering Status 2', async () => {
  const { seen, service } = outbound({ A: goodReplies.A, AAAA: { status: 2 } });
  await withWorker({ entry, outboundService: service }, async ({ dispatchFetch }) => {
    const page = await dispatchFetch(authorizeUrl('a'.repeat(43)));
    expect(page.status).not.toBe(200);
  });
  expect(seen).not.toContain(metadataUrl);
});

test('skips a CNAME answer instead of turning it into an address', async () => {
  // Workerd's own node:dns would report this CNAME's data as a family-4 address and the guard
  // would then refuse it as a private address. A skipped CNAME leaves only the public records.
  const direct = await safeFetchReason({
    A: { answers: [answer(5, '10.0.0.1'), answer(1, publicIpv4)] },
    AAAA: { answers: [answer(28, publicIpv6)] },
  });
  expect(direct.result).toEqual({ status: 200 });
  expect(direct.seen).toContain(metadataUrl);
});
