import { describe, expect, test } from 'bun:test';

import type { ChatgptSignInError } from './errors.ts';
import { createHarness, rejection } from './harness.test-support.ts';

async function signedIn() {
  const harness = await createHarness();
  const session = await harness.signInNewAccount();
  return { harness, clientId: session.clientId };
}

describe('AC9: sign-out', () => {
  test('posts the refresh token for revocation, clears the tokens and reports confirmed', async () => {
    const { harness, clientId } = await signedIn();
    const before = await harness.readRecord(clientId);
    const result = await harness.signIn.signOut(clientId);
    expect(result).toEqual({ revocation: 'confirmed', clearedLocally: true });
    const [request] = harness.issuer.requestsTo('/oauth/revoke');
    expect(request?.form.get('token')).toBe(before.tokens?.refreshToken ?? '');
    expect(request?.form.get('token_type_hint')).toBe('refresh_token');
    expect(request?.form.get('client_id')).toBe(clientId);
    const after = await harness.readRecord(clientId);
    expect(after.tokens).toBeNull();
    expect(after.clientId).toBe(before.clientId);
    expect(after.hostId).toBe(before.hostId);
    const awaited1 = await harness.signIn.getSession(clientId);
    expect(awaited1?.signedIn).toBe(false);
  });

  test('clears the tokens locally when revocation fails, and says it was not confirmed', async () => {
    const { harness, clientId } = await signedIn();
    harness.issuer.state.onRevocation = () => new Response('', { status: 503 });
    const result = await harness.signIn.signOut(clientId);
    expect(result).toEqual({ revocation: 'not_confirmed', clearedLocally: true });
    const awaited2 = await harness.readRecord(clientId);
    expect(awaited2.tokens).toBeNull();
  });

  test('an already-retired token is answered with an empty 200 and reported as confirmed', async () => {
    const { harness, clientId } = await signedIn();
    const record = await harness.readRecord(clientId);
    harness.issuer.retire(record.tokens?.refreshToken ?? '');
    const result = await harness.signIn.signOut(clientId);
    expect(result).toEqual({ revocation: 'confirmed', clearedLocally: true });
    const awaited3 = await harness.readRecord(clientId);
    expect(awaited3.tokens).toBeNull();
  });

  test('reports a token the issuer refuses as already invalid', async () => {
    const { harness, clientId } = await signedIn();
    harness.issuer.state.onRevocation = () =>
      new Response(JSON.stringify({ error: 'invalid_token' }), { status: 400 });
    const result = await harness.signIn.signOut(clientId);
    expect(result).toEqual({ revocation: 'already_invalid', clearedLocally: true });
    const awaited4 = await harness.readRecord(clientId);
    expect(awaited4.tokens).toBeNull();
  });

  test('a second sign-out has nothing to revoke and posts no request', async () => {
    const { harness, clientId } = await signedIn();
    await harness.signIn.signOut(clientId);
    const result = await harness.signIn.signOut(clientId);
    expect(result.revocation).toBe('already_invalid');
    expect(harness.issuer.requestsTo('/oauth/revoke')).toHaveLength(1);
  });

  test('revokes the held renewed token when its save had failed', async () => {
    const { harness, clientId } = await signedIn();
    harness.clock.time += 58 * 60_000;
    harness.flaky.behavior.failWrites = true;
    const token = await harness.signIn.getAccessToken(clientId);
    harness.flaky.behavior.failWrites = false;
    await harness.signIn.signOut(clientId);
    const [revocation] = harness.issuer.requestsTo('/oauth/revoke');
    expect(revocation?.form.get('token')).toMatch(/^refresh-token-/);
    expect(revocation?.form.get('token')).not.toBe('');
    expect(token.accessToken).toBeTruthy();
    const refused = await rejection(harness.signIn.getAccessToken(clientId));
    expect(refused).toMatchObject({ code: 'sign_in_again' });
  });
});

describe('AC10: malformed input', () => {
  async function exchange(
    respond: () => Response,
  ): Promise<{ error: ChatgptSignInError; saved: boolean }> {
    const harness = await createHarness();
    harness.issuer.state.onToken = respond;
    const error = (await rejection(harness.signInNewAccount())) as ChatgptSignInError;
    return { error, saved: (await harness.flaky.inner.read('issued-client-1')) !== undefined };
  }

  const good = {
    access_token: 'SECRET-ACCESS',
    refresh_token: 'SECRET-REFRESH',
    id_token: 'SECRET-ID',
    expires_in: 3600,
  };

  test('a token response missing access_token', async () => {
    const { access_token: _omitted, ...body } = good;
    const { error, saved } = await exchange(() => new Response(JSON.stringify(body)));
    expect(error.code).toBe('response_malformed');
    expect(saved).toBe(false);
  });

  test('a token response with a non-numeric expires_in', async () => {
    const { error, saved } = await exchange(
      () => new Response(JSON.stringify({ ...good, expires_in: 'soon' })),
    );
    expect(error.code).toBe('response_malformed');
    expect(saved).toBe(false);
  });

  test('a token response that is not JSON', async () => {
    const { error, saved } = await exchange(() => new Response('<html>SECRET-ACCESS</html>'));
    expect(error.code).toBe('response_malformed');
    expect(saved).toBe(false);
  });

  test('a renewal response that is not JSON leaves the record unchanged', async () => {
    const harness = await createHarness();
    const session = await harness.signInNewAccount();
    const before = await harness.flaky.inner.read(session.clientId);
    harness.clock.time += 58 * 60_000;
    harness.issuer.state.onToken = () => new Response('not json');
    const error = (await rejection(
      harness.signIn.getAccessToken(session.clientId),
    )) as ChatgptSignInError;
    expect(error.code).toBe('response_malformed');
    const awaited5 = await harness.flaky.inner.read(session.clientId);
    expect(awaited5?.revision).toBe(before?.revision ?? '');
  });

  async function storedRecordRead(mutate: (record: Record<string, unknown>) => unknown) {
    const harness = await createHarness();
    const session = await harness.signInNewAccount();
    const stored = await harness.flaky.inner.read(session.clientId);
    await harness.flaky.inner.write(
      session.clientId,
      mutate({ ...(stored?.value as Record<string, unknown>) }),
      stored?.revision,
    );
    return (await rejection(harness.signIn.getAccessToken(session.clientId))) as ChatgptSignInError;
  }

  test('a stored record with an unknown version', async () => {
    const error = await storedRecordRead((record) => ({ ...record, version: 2 }));
    expect(error.code).toBe('sign_in_again');
    expect(error.reason).toBe('record_version_unsupported');
  });

  test.each(['clientId', 'hostId', 'subject', 'idToken', 'scopes', 'tokens', 'savedAt'])(
    'a stored record missing %s',
    async (field) => {
      const error = await storedRecordRead((record) => {
        delete record[field];
        return record;
      });
      expect(error.code).toBe('sign_in_again');
      expect(error.reason).toBe('record_malformed');
    },
  );

  test('a stored record that is not an object', async () => {
    const error = await storedRecordRead(() => 'garbage');
    expect(error.code).toBe('sign_in_again');
    expect(error.reason).toBe('record_malformed');
  });

  test('a stored host record with an unknown version is replaced and reported, never thrown', async () => {
    const diagnostics: unknown[] = [];
    const harness = await createHarness({ onDiagnostic: (event) => diagnostics.push(event) });
    await harness.flaky.inner.write('chatgpt-sign-in-host', { version: 9, hostId: 'x' }, undefined);
    const session = await harness.signInNewAccount();
    expect(session.signedIn).toBe(true);
    expect(diagnostics).toEqual([
      { kind: 'host_record_replaced', reason: 'record_version_unsupported' },
    ]);
  });

  test('a malformed stored host record is replaced and reported', async () => {
    const diagnostics: unknown[] = [];
    const harness = await createHarness({ onDiagnostic: (event) => diagnostics.push(event) });
    await harness.flaky.inner.write('chatgpt-sign-in-host', 'garbage', undefined);
    const { authorizationUrl } = await harness.signIn.begin({ redirectPort: 45_000 });
    expect(authorizationUrl.searchParams.get('client_id')).toBe('dynamic_agent_client');
    expect(diagnostics).toEqual([{ kind: 'host_record_replaced', reason: 'record_malformed' }]);
  });

  test('a new sign-in replaces a bad account record', async () => {
    const harness = await createHarness();
    const session = await harness.signInNewAccount();
    const stored = await harness.flaky.inner.read(session.clientId);
    await harness.flaky.inner.write(
      session.clientId,
      { ...(stored?.value as object), version: 2 },
      stored?.revision,
    );
    const { authorizationUrl } = await harness.signIn.begin({
      redirectPort: 45_000,
      clientId: session.clientId,
    });
    expect(authorizationUrl.searchParams.get('client_id')).toBe(session.clientId);
    expect(authorizationUrl.searchParams.has('id_token_hint')).toBe(false);
    const replaced = await harness.signIn.complete(harness.issuer.authorize(authorizationUrl));
    expect(replaced.signedIn).toBe(true);
    const resolved2 = await harness.readRecord(session.clientId);
    expect(resolved2.tokens).not.toBeNull();
    const resolved3 = await harness.signIn.getAccessToken(session.clientId);
    expect(resolved3.accessToken).toBeTruthy();
  });
});

describe('AC12: no failure prints a token value', () => {
  const secrets = ['SECRET-ACCESS', 'SECRET-REFRESH', 'SECRET-ID', 'SECRET-CODE'];

  function expectClean(error: unknown, extra: string[] = []) {
    const chain: unknown[] = [];
    for (let link: unknown = error; link !== undefined && chain.length < 10;) {
      chain.push(link);
      link = link instanceof Error ? link.cause : undefined;
    }
    const shown = chain
      .flatMap((link) =>
        link instanceof Error
          ? [
              String(link),
              link.message,
              link.stack ?? '',
              JSON.stringify(link),
              JSON.stringify(link, Object.getOwnPropertyNames(link)),
              Object.keys(link).join(' '),
            ]
          : [JSON.stringify(link) ?? String(link)],
      )
      .join('\n');
    for (const secret of [...secrets, ...extra]) expect(shown).not.toContain(secret);
  }

  const leakyBody = JSON.stringify({
    error: 'SECRET-REFRESH leaked',
    error_description: 'SECRET-ACCESS',
    access_token: 'SECRET-ACCESS',
    refresh_token: 'SECRET-REFRESH',
    id_token: 'SECRET-ID',
    expires_in: 'SECRET-ACCESS',
  });

  test('the exchange paths', async () => {
    for (const respond of [
      () => new Response(leakyBody, { status: 200 }),
      () => new Response(leakyBody, { status: 400 }),
      () => new Response(leakyBody, { status: 503 }),
      () => new Response(`SECRET-ACCESS ${leakyBody}`, { status: 200 }),
      () => new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 }),
    ]) {
      const harness = await createHarness();
      harness.issuer.state.onToken = respond;
      expectClean(await rejection(harness.signInNewAccount()));
    }
  });

  test('the callback and ID token paths', async () => {
    const harness = await createHarness();
    const { authorizationUrl } = await harness.signIn.begin({ redirectPort: 45_000 });
    const query = harness.issuer.authorize(authorizationUrl);
    const code = query.get('code') ?? '';
    const refused = new URLSearchParams(query);
    refused.set('state', 'SECRET-CODE');
    expectClean(await rejection(harness.signIn.complete(refused)), [code]);
    harness.issuer.state.idToken = { nonce: 'SECRET-ID' };
    const failed = await rejection(harness.signIn.complete(query));
    expectClean(failed, [code, ...harness.issuer.issuedTokens]);
    expect(harness.issuer.issuedTokens.length).toBeGreaterThan(0);
  });

  test('the renewal paths, with the real stored tokens', async () => {
    for (const respond of [
      () => new Response(leakyBody, { status: 400 }),
      () => new Response(leakyBody, { status: 503 }),
      () => new Response(leakyBody, { status: 200 }),
      () => new Response(JSON.stringify({ error: 'invalid_client' }), { status: 401 }),
      () => new Response(JSON.stringify({ error: 'refresh_token_reused' }), { status: 400 }),
    ]) {
      const harness = await createHarness();
      const session = await harness.signInNewAccount();
      const record = await harness.readRecord(session.clientId);
      harness.clock.time += 58 * 60_000;
      harness.issuer.state.onToken = respond;
      const error = await rejection(harness.signIn.getAccessToken(session.clientId));
      expectClean(error, [
        record.tokens?.accessToken ?? '',
        record.tokens?.refreshToken ?? '',
        record.idToken,
      ]);
    }
  });

  test('the stored record and sign-out paths', async () => {
    const harness = await createHarness();
    const session = await harness.signInNewAccount();
    const record = await harness.readRecord(session.clientId);
    const tokens = [
      record.tokens?.accessToken ?? '',
      record.tokens?.refreshToken ?? '',
      record.idToken,
    ];
    const stored = await harness.flaky.inner.read(session.clientId);
    await harness.flaky.inner.write(session.clientId, { ...record, version: 2 }, stored?.revision);
    expectClean(await rejection(harness.signIn.getAccessToken(session.clientId)), tokens);
    expectClean(await rejection(harness.signIn.signOut(session.clientId)), tokens);
    const unknown = await harness.signIn.getSession('unknown');
    expect(unknown).toBeUndefined();
  });
});
