import { PostgresStorage } from '@lostgradient/storage-postgres';
import { createPostgresTestServer } from '@lostgradient/testing/postgres-server';
import { afterAll, expect, spyOn, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { createProtectedHttpHandler } from './http.ts';
import { OAuthStore } from './oauth-store.ts';
import { hostedOAuth } from './oauth/issuer.ts';
import { createPostgresGrantRevocationChannel } from './oauth/postgres.ts';

/** Approves a consent and activates its grant, as the issuer does around its second look. */
async function approved(
  store: OAuthStore,
  ...[id, bound, approval]: Parameters<OAuthStore['approveConsent']>
): Promise<boolean> {
  const written = await store.approveConsent(id, bound, approval);
  if (written) await store.activateGrant(approval.grantId);
  return written;
}

const database = await createPostgresTestServer();
afterAll(async () => {
  await database[Symbol.asyncDispose]();
});

test('Postgres notices target the grant and issuer across independent connections', async () => {
  await using first = await createPostgresGrantRevocationChannel({
    url: database.url,
    issuer: 'https://issuer.test',
  });
  await using second = await createPostgresGrantRevocationChannel({
    url: database.url,
    issuer: 'https://issuer.test',
  });
  await using other = await createPostgresGrantRevocationChannel({
    url: database.url,
    issuer: 'https://other.test',
  });
  let otherCalls = 0;
  let delivered!: () => void;
  const noticed = new Promise<void>((resolve) => {
    delivered = resolve;
  });
  second.subscribe('grant', delivered);
  second.subscribe('other-grant', () => {
    otherCalls++;
  });
  other.subscribe('grant', () => {
    otherCalls++;
  });
  await first.publish('grant');
  await noticed;
  expect(otherCalls).toBe(0);
});

test('consent, exchange, rotation and revocation survive separate PostgreSQL pools', async () => {
  const configuration = { url: database.url, table: 'oauth_contract' };
  const verifier = 'a'.repeat(43);
  const binding = {
    issuer: 'https://issuer.test',
    client: 'client',
    csrf: 'csrf',
    binding: 'session',
    subject: 'subject',
  };
  const consent = {
    ...binding,
    tenant: 'tenant',
    resource: 'https://resource.test',
    scopes: ['read'],
    state: '',
    redirect: 'https://client.test/callback',
    challenge: createHash('sha256').update(verifier).digest('base64url'),
    expiresAt: Date.now() + 60_000,
  };
  const approval = {
    grantId: 'grant',
    code: 'code',
    tenant: 'tenant',
    subject: 'subject',
    resource: 'https://resource.test',
    scopes: ['read'],
  };
  const expiresAt = Date.now() + 60_000;
  const exchange = {
    code: 'code',
    issuer: 'https://issuer.test',
    client: 'client',
    redirect: consent.redirect,
    verifier,
    resource: approval.resource,
    access: 'access',
    refresh: 'refresh',
    accessExpiresAt: expiresAt,
    refreshExpiresAt: expiresAt,
  };
  {
    await using storage = new PostgresStorage(configuration);
    const store = new OAuthStore(storage);
    expect(await store.createConsent('consent', consent)).toBe(true);
    expect(await approved(store, 'consent', binding, approval)).toBe(true);
  }
  {
    await using firstStorage = new PostgresStorage(configuration);
    await using secondStorage = new PostgresStorage(configuration);
    const first = new OAuthStore(firstStorage);
    const second = new OAuthStore(secondStorage);
    const results = await Promise.all([
      first.exchange(exchange),
      second.exchange({ ...exchange, access: 'access-two', refresh: 'refresh-two' }),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    const winner = results[0]
      ? exchange
      : { ...exchange, access: 'access-two', refresh: 'refresh-two' };
    expect(await second.getAccess(winner.access)).toEqual(
      expect.objectContaining({
        subject: 'subject',
        tenant: 'tenant',
        issuer: 'https://issuer.test',
        client: 'client',
        resource: approval.resource,
        scopes: ['read'],
      }),
    );
    expect(
      await first.rotate({
        refresh: winner.refresh,
        issuer: 'https://issuer.test',
        client: 'client',
        resource: approval.resource,
        access: 'rotated',
        nextRefresh: 'next',
        accessExpiresAt: expiresAt,
        refreshExpiresAt: expiresAt,
        scopes: ['read'],
      }),
    ).toBe('rotated');
    expect(await first.createConsent('consent-race', consent)).toBe(true);
    const consentResults = await Promise.all([
      first.approveConsent('consent-race', binding, {
        ...approval,
        grantId: 'consent-race-grant',
        code: 'consent-race-code',
      }),
      second.denyConsent('consent-race', binding),
    ]);
    expect(consentResults.filter(Boolean)).toHaveLength(1);
    expect(await second.getGrant('consent-race-grant')).toEqual(
      consentResults[0] ? expect.objectContaining({ subject: 'subject' }) : null,
    );
    expect(await second.getCode('consent-race-code')).toEqual(
      consentResults[0] ? expect.objectContaining({ grantId: 'consent-race-grant' }) : null,
    );
    expect(await first.createConsent('replay', consent)).toBe(true);
    expect(
      await approved(first, 'replay', binding, {
        ...approval,
        grantId: 'replay-grant',
        code: 'replay-code',
      }),
    ).toBe(true);
    expect(
      await second.exchange({
        ...exchange,
        code: 'replay-code',
        access: 'replay-access',
        refresh: 'replay-refresh',
      }),
    ).toBe(true);
    const rotation = {
      issuer: 'https://issuer.test',
      client: 'client',
      resource: approval.resource,
      refresh: 'replay-refresh',
      access: 'replay-next-access',
      nextRefresh: 'replay-next-refresh',
      accessExpiresAt: expiresAt,
      refreshExpiresAt: expiresAt,
      scopes: ['read'],
    };
    expect(await first.rotate(rotation)).toBe('rotated');
    expect(await second.rotate({ ...rotation, client: 'other' })).toBe('invalid');
    expect(await second.rotate({ ...rotation, resource: 'https://other.test' })).toBe('invalid');
    expect(await second.getAccess('replay-next-access')).not.toBeNull();
    expect(await second.rotate(rotation)).toBe('replay_revoked');
    expect(await first.getAccess('replay-next-access')).toBeNull();
    expect(await first.getAccess('rotated')).not.toBeNull();
    expect(await first.createConsent('collision', consent)).toBe(true);
    expect(
      await approved(first, 'collision', binding, {
        ...approval,
        grantId: 'collision-grant',
        code: 'collision-code',
      }),
    ).toBe(true);
    expect(
      await second.exchange({
        ...exchange,
        code: 'collision-code',
        access: 'rotated',
        refresh: 'collision-refresh',
      }),
    ).toBe(false);
    expect(
      await first.exchange({
        ...exchange,
        code: 'collision-code',
        access: 'collision-access',
        refresh: 'collision-refresh',
      }),
    ).toBe(true);
    expect(await first.createConsent('race', consent)).toBe(true);
    expect(
      await approved(first, 'race', binding, {
        ...approval,
        grantId: 'race-grant',
        code: 'race-code',
      }),
    ).toBe(true);
    await Promise.all([
      first.exchange({
        ...exchange,
        code: 'race-code',
        access: 'race-access',
        refresh: 'race-refresh',
      }),
      second.revokeGrant('race-grant'),
    ]);
    expect(await second.getAccess('race-access')).toBeNull();
    expect(
      await second.rotate({
        refresh: 'race-refresh',
        issuer: 'https://issuer.test',
        client: 'client',
        resource: approval.resource,
        access: 'race-next-access',
        nextRefresh: 'race-next-refresh',
        accessExpiresAt: expiresAt,
        refreshExpiresAt: expiresAt,
        scopes: ['read'],
      }),
    ).toBe('invalid');
    expect(await first.createConsent('revoked', consent)).toBe(true);
    expect(
      await approved(first, 'revoked', binding, {
        ...approval,
        grantId: 'revoked-grant',
        code: 'revoked-code',
      }),
    ).toBe(true);
    expect(await second.revokeGrant('revoked-grant')).toBe(true);
    expect(
      await first.exchange({
        ...exchange,
        code: 'revoked-code',
        access: 'revoked-access',
        refresh: 'revoked-refresh',
      }),
    ).toBe(false);
  }
  {
    await using storage = new PostgresStorage(configuration);
    const store = new OAuthStore(storage);
    expect(await store.getAccess('rotated')).not.toBeNull();
    expect(await store.revokeGrant('grant')).toBe(true);
    expect(await store.getAccess('rotated')).toBeNull();
    expect(
      await store.rotate({
        refresh: 'next',
        issuer: 'https://issuer.test',
        client: 'client',
        resource: approval.resource,
        access: 'later',
        nextRefresh: 'later-refresh',
        accessExpiresAt: expiresAt,
        refreshExpiresAt: expiresAt,
        scopes: ['read'],
      }),
    ).toBe('invalid');
  }
});

test('separate live issuers enforce grant and current authority across restart', async () => {
  const configuration = { url: database.url, table: 'oauth_issuer_contract' };
  await using firstStorage = new PostgresStorage(configuration);
  await using secondStorage = new PostgresStorage(configuration);
  let allowed = true;
  let delegableScopes = ['read'];
  let reached!: () => void;
  let release!: () => void;
  const reachedPause = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const resume = new Promise<void>((resolve) => {
    release = resolve;
  });
  const makeIssuer = (storage: PostgresStorage, onAuthority = async () => {}) =>
    hostedOAuth({
      issuer: 'https://issuer.test',
      resource: 'https://issuer.test/mcp',
      scopes: ['read'],
      startingScopes: ['read'],
      scopeDescriptions: { read: 'Read' },
      store: new OAuthStore(storage),
      identity: {
        session: async () => ({
          subject: 'subject',
          tenant: 'tenant',
          binding: 'session',
          stillSignedIn: async () => true,
        }),
        signIn: async () => new Response(null, { status: 401 }),
        principalForGrant: async () => {
          await onAuthority();
          return allowed ? { delegableScopes } : null;
        },
      },
    });
  const first = makeIssuer(firstStorage);
  const second = makeIssuer(secondStorage);
  const request = (issuer: ReturnType<typeof makeIssuer>, path: string, init?: RequestInit) =>
    issuer.handle(new Request(`https://issuer.test${path}`, init));
  const headers = { 'content-type': 'application/x-www-form-urlencoded' };
  const registration = await request(first, '/oauth/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      client_name: 'Claude',
      redirect_uris: ['https://client.test/callback'],
      token_endpoint_auth_method: 'none',
    }),
  });
  expect(registration.status).toBe(201);
  const client = await registration.json();
  const chatRegistration = await request(first, '/oauth/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      client_name: 'ChatGPT',
      redirect_uris: ['https://client.test/callback'],
      token_endpoint_auth_method: 'none',
    }),
  });
  const chatClient = await chatRegistration.json();
  const verifier = 'a'.repeat(43);
  const authorize = new URLSearchParams({
    client_id: client.client_id,
    redirect_uri: 'https://client.test/callback',
    response_type: 'code',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    resource: 'https://issuer.test/mcp',
  });
  const issueCode = async (clientId: string = client.client_id) => {
    const query = new URLSearchParams(authorize);
    query.set('client_id', clientId);
    const page = await request(first, `/oauth/authorize?${query}`);
    const html = await page.text();
    const transaction = /name="transaction" value="([^"]+)"/.exec(html)![1]!;
    const csrf = /name="csrf" value="([^"]+)"/.exec(html)![1]!;
    const response = await request(second, '/oauth/authorize', {
      method: 'POST',
      headers,
      body: new URLSearchParams({
        transaction,
        csrf,
        client_id: clientId,
        decision: 'approve',
      }),
    });
    expect(response.status).toBe(302);
    return new URL(response.headers.get('location')!).searchParams.get('code')!;
  };
  const exchange = (code: string, clientId: string = client.client_id) =>
    request(second, '/oauth/token', {
      method: 'POST',
      headers,
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: clientId,
        code,
        redirect_uri: 'https://client.test/callback',
        code_verifier: verifier,
        resource: 'https://issuer.test/mcp',
      }),
    });
  const code = await issueCode();
  const independentCode = await issueCode();
  const chatCode = await issueCode(chatClient.client_id);
  const pendingCode = await issueCode();
  await firstStorage[Symbol.asyncDispose]();
  const exchanged = await exchange(code);
  expect(exchanged.status).toBe(200);
  const tokens = await exchanged.json();
  const independentResponse = await exchange(independentCode);
  const independent = await independentResponse.json();
  const chatResponse = await exchange(chatCode, chatClient.client_id);
  const chat = await chatResponse.json();
  await secondStorage[Symbol.asyncDispose]();
  await using restartedStorage = new PostgresStorage(configuration);
  await using peerStorage = new PostgresStorage(configuration);
  const restarted = makeIssuer(restartedStorage);
  const peer = makeIssuer(peerStorage);
  const originalGrant = await restarted.verifyAccessToken(tokens.access_token);
  const independentGrant = await restarted.verifyAccessToken(independent.access_token);
  const pendingGrant = await new OAuthStore(restartedStorage).getCode(pendingCode);
  expect(
    await restarted.revokeConnectedApp(
      { subject: 'subject', tenant: 'tenant' },
      pendingGrant!.grantId,
    ),
  ).toBe(true);
  const refusedExchange = await request(restarted, '/oauth/token', {
    method: 'POST',
    headers,
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: client.client_id,
      code: pendingCode,
      redirect_uri: 'https://client.test/callback',
      code_verifier: verifier,
      resource: 'https://issuer.test/mcp',
    }),
  });
  expect(await refusedExchange.json()).toEqual({ error: 'invalid_grant' });
  expect(originalGrant).toEqual(
    expect.objectContaining({ tenant: 'tenant', clientId: client.client_id, subject: 'subject' }),
  );
  expect(independentGrant).toEqual(
    expect.objectContaining({ tenant: 'tenant', clientId: client.client_id, subject: 'subject' }),
  );
  expect(originalGrant?.grantId).toMatch(/^[0-9a-f-]{36}$/);
  expect(independentGrant?.grantId).toMatch(/^[0-9a-f-]{36}$/);
  expect(independentGrant?.grantId).not.toBe(originalGrant?.grantId);
  const refresh = await request(restarted, '/oauth/token', {
    method: 'POST',
    headers,
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: client.client_id,
      refresh_token: tokens.refresh_token,
      resource: 'https://issuer.test/mcp',
    }),
  });
  expect(refresh.status).toBe(200);
  const rotated = await refresh.json();
  expect(await peer.verifyAccessToken(rotated.access_token)).toEqual(
    expect.objectContaining({
      grantId: originalGrant?.grantId,
      tenant: 'tenant',
      clientId: client.client_id,
      subject: 'subject',
    }),
  );
  let dispatches = 0;
  const protectedHttp = createProtectedHttpHandler({
    origin: 'https://issuer.test',
    resourcePath: '/mcp',
    issuer: 'https://issuer.test',
    scopes: ['read'],
    verifyAccessToken: peer.verifyAccessToken,
    resolvePrincipal: async () => ({ delegableScopes: ['read'] }),
    dispatch: async () => {
      dispatches++;
      return new Response('ok');
    },
  });
  const protectedRequest = () =>
    protectedHttp(
      new Request('https://issuer.test/mcp', {
        headers: { authorization: `Bearer ${rotated.access_token}` },
      }),
    );
  const beforeRevoke = await protectedRequest();
  expect(beforeRevoke.status).toBe(200);
  expect(await beforeRevoke.text()).toBe('ok');
  expect(dispatches).toBe(1);
  let streamController!: ReadableStreamDefaultController<Uint8Array>;
  const streamHandler = createProtectedHttpHandler({
    origin: 'https://issuer.test',
    resourcePath: '/mcp',
    issuer: 'https://issuer.test',
    scopes: ['read'],
    verifyAccessToken: peer.verifyAccessToken,
    resolvePrincipal: async () => ({ delegableScopes: ['read'] }),
    dispatch: async (_request, context) => {
      const decision = await context.requireScopes(['read']);
      if (!decision.ok) return decision.response;
      return new Response(
        new ReadableStream({
          start(controller) {
            streamController = controller;
            controller.enqueue(new TextEncoder().encode('first'));
          },
        }),
      );
    },
  });
  const streamResponse = await streamHandler(
    new Request('https://issuer.test/mcp', {
      headers: { authorization: `Bearer ${rotated.access_token}` },
    }),
  );
  const streamReader = streamResponse.body!.getReader();
  const firstEvent = await streamReader.read();
  expect(new TextDecoder().decode(firstEvent.value)).toBe('first');
  // The open stream revalidates in the background, so the racing request gets an issuer of its own:
  // only its authority checks are counted, and the revocation lands inside its second one.
  let racingChecks = 0;
  const racer = makeIssuer(peerStorage, async () => {
    if (++racingChecks !== 2) return;
    reached();
    await resume;
  });
  const racingAccess = createProtectedHttpHandler({
    origin: 'https://issuer.test',
    resourcePath: '/mcp',
    issuer: 'https://issuer.test',
    scopes: ['read'],
    verifyAccessToken: racer.verifyAccessToken,
    resolvePrincipal: async () => ({ delegableScopes: ['read'] }),
    dispatch: async () => {
      dispatches++;
      return new Response('ok');
    },
  })(
    new Request('https://issuer.test/mcp', {
      headers: { authorization: `Bearer ${rotated.access_token}` },
    }),
  );
  await reachedPause;
  expect(
    await restarted.revokeConnectedApp(
      { subject: 'subject', tenant: 'tenant' },
      originalGrant!.grantId,
    ),
  ).toBe(true);
  release();
  streamController.enqueue(new TextEncoder().encode('private-after-revoke'));
  const closedStream = await streamReader.read();
  expect(closedStream.done).toBe(true);
  expect(await new OAuthStore(restartedStorage).getAccess(rotated.access_token)).toBeNull();
  const afterRevoke = await racingAccess;
  expect(afterRevoke.status).toBe(401);
  expect(dispatches).toBe(1);
  expect(await restarted.verifyAccessToken(rotated.access_token)).toBeNull();
  expect(await restarted.verifyAccessToken(independent.access_token)).not.toBeNull();
  expect(await restarted.verifyAccessToken(chat.access_token)).not.toBeNull();
  for (const accessToken of [independent.access_token, chat.access_token]) {
    const response = await protectedHttp(
      new Request('https://issuer.test/mcp', {
        headers: { authorization: `Bearer ${accessToken}` },
      }),
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('ok');
  }
  const revokedRefresh = await request(peer, '/oauth/token', {
    method: 'POST',
    headers,
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: client.client_id,
      refresh_token: rotated.refresh_token,
      resource: 'https://issuer.test/mcp',
    }),
  });
  expect(await revokedRefresh.json()).toEqual({ error: 'invalid_grant' });
  const deniedRequest = await protectedRequest();
  expect(deniedRequest.status).toBe(401);
  const stillSignedIn = await request(peer, `/oauth/authorize?${authorize}`);
  expect(stillSignedIn.status).toBe(200);
  delegableScopes = [];
  expect(await restarted.verifyAccessToken(independent.access_token)).toBeNull();
  const deniedDelegation = await request(peer, '/oauth/token', {
    method: 'POST',
    headers,
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: client.client_id,
      refresh_token: independent.refresh_token,
      resource: 'https://issuer.test/mcp',
    }),
  });
  expect(deniedDelegation.status).toBe(400);
  delegableScopes = ['read'];
  expect(await peer.verifyAccessToken(independent.access_token)).not.toBeNull();
  allowed = false;
  expect(await peer.verifyAccessToken(independent.access_token)).toBeNull();
  const deniedRefresh = await request(restarted, '/oauth/token', {
    method: 'POST',
    headers,
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: client.client_id,
      refresh_token: independent.refresh_token,
      resource: 'https://issuer.test/mcp',
    }),
  });
  expect(deniedRefresh.status).toBe(400);
});

test('bounded PostgreSQL cleanup removes 1,000 expired records per OAuth family and preserves live controls', async () => {
  const expiredRows = 1_000;
  const liveRows = 200;
  const totalRows = expiredRows + liveRows;
  const seedBatchSize = 10;
  const cleanupPageSize = 100;
  const expiredAt = 2_000;
  const liveUntil = 4_000;
  await using storage = new PostgresStorage({ url: database.url, table: 'oauth_cleanup_scale' });
  const store = new OAuthStore(storage);
  const clock = spyOn(Date, 'now').mockReturnValue(1_000);
  const verifier = 'a'.repeat(43);
  const binding = {
    issuer: 'https://cleanup-issuer.test',
    client: 'cleanup-client',
    csrf: 'cleanup-csrf',
    binding: 'cleanup-session',
    subject: 'cleanup-subject',
  };
  const consent = {
    ...binding,
    tenant: 'cleanup-tenant',
    resource: 'https://cleanup-resource.test',
    scopes: ['read'],
    state: '',
    redirect: 'https://cleanup-client.test/callback',
    challenge: createHash('sha256').update(verifier).digest('base64url'),
  };
  async function approve(identifier: string, expiresAt: number) {
    expect(await store.createConsent(identifier, { ...consent, expiresAt })).toBe(true);
    expect(
      await approved(store, identifier, binding, {
        grantId: identifier,
        code: identifier,
        tenant: consent.tenant,
        subject: consent.subject,
        resource: consent.resource,
        scopes: consent.scopes,
      }),
    ).toBe(true);
  }
  async function seed(index: number) {
    const expiresAt = index < expiredRows ? expiredAt : liveUntil;
    // Pending consent, unredeemed code, and exchanged credentials are separate
    // flows: approval consumes its consent and exchange consumes its code.
    expect(await store.createConsent(`pending-${index}`, { ...consent, expiresAt })).toBe(true);
    await approve(`code-${index}`, expiresAt);
    await approve(`token-${index}`, expiresAt);
    expect(
      await store.exchange({
        issuer: binding.issuer,
        code: `token-${index}`,
        client: binding.client,
        redirect: consent.redirect,
        verifier,
        resource: consent.resource,
        access: `access-${index}`,
        refresh: `refresh-${index}`,
        accessExpiresAt: expiresAt,
        refreshExpiresAt: expiresAt,
      }),
    ).toBe(true);
  }
  function* batches(first: number) {
    for (let start = first; start < totalRows; start += seedBatchSize) {
      yield Array.from(
        { length: Math.min(seedBatchSize, totalRows - start) },
        (_, offset) => start + offset,
      );
    }
  }
  async function settleBatch(operations: Promise<void>[]) {
    // Do not restore the clock or close storage while sibling writes/reads are
    // still running when one assertion or database operation rejects.
    const results = await Promise.allSettled(operations);
    for (const result of results) {
      if (result.status === 'rejected') throw result.reason;
    }
  }
  async function sweep() {
    let cursor: string | undefined;
    let scanned = 0;
    let deleted = 0;
    const cursors = new Set<string>();
    // Every family must advance past every primary record, plus a final empty
    // page when the last populated page ends exactly at its bound.
    const maximumPages = Math.ceil((totalRows * 4) / cleanupPageSize) + 1;
    do {
      const result = await store.purgeExpired({
        maximumEntries: cleanupPageSize,
        ...(cursor ? { cursor } : {}),
      });
      expect(result.scanned).toBeLessThanOrEqual(cleanupPageSize);
      scanned += result.scanned;
      deleted += result.deleted;
      cursor = result.cursor;
      if (!cursor) break;
      expect(result.scanned).toBeGreaterThan(0);
      expect(cursors.has(cursor)).toBe(false);
      cursors.add(cursor);
      expect(cursors.size).toBeLessThan(maximumPages);
    } while (cursor);
    return { scanned, deleted };
  }
  try {
    expect(
      await store.registerClient({
        issuer: binding.issuer,
        clientId: binding.client,
        name: 'Cleanup scale client',
        redirectUris: [consent.redirect],
        grantTypes: ['authorization_code', 'refresh_token'],
        authentication: 'none',
        secretHash: null,
        secretExpiresAt: null,
      }),
    ).toBe(true);
    for (const batch of batches(0)) await settleBatch(batch.map(seed));
    for (const family of ['consent', 'code', 'access', 'refresh']) {
      expect(await storage.count(`oauth:${family}:`)).toBe(totalRows);
    }
    clock.mockReturnValue(3_000);
    expect(await sweep()).toEqual({ scanned: totalRows * 4, deleted: expiredRows * 4 });
    for (const family of ['consent', 'code', 'access', 'refresh']) {
      expect(await storage.count(`oauth:${family}:`)).toBe(liveRows);
    }
    for (const batch of batches(expiredRows)) {
      await settleBatch(
        batch.map(async (index) => {
          expect(await store.getConsent(`pending-${index}`, binding)).toMatchObject({
            expiresAt: liveUntil,
          });
          expect(await store.getCode(`code-${index}`)).toMatchObject({ expiresAt: liveUntil });
          expect(await store.getAccess(`access-${index}`)).toMatchObject({
            active: true,
            expiresAt: liveUntil,
          });
          expect(await store.getRefreshGrant(`refresh-${index}`)).toMatchObject({
            active: true,
            grantId: `token-${index}`,
          });
        }),
      );
    }
    expect(await sweep()).toEqual({ scanned: liveRows * 4, deleted: 0 });
  } finally {
    clock.mockRestore();
  }
});
