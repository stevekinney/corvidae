import { describe, expect, test } from 'bun:test';

import { hostRecordKey } from './client.ts';
import { ChatgptSignInError } from './errors.ts';
import { createHarness, redirectPort, rejection } from './harness.test-support.ts';

async function refusal(promise: Promise<unknown>): Promise<string> {
  const error = await rejection(promise);
  expect(error).toBeInstanceOf(ChatgptSignInError);
  return (error as ChatgptSignInError).code;
}

describe('starting and completing a sign-in', () => {
  test('AC1: returns the authorization URL and saves one record keyed by the issued client identifier', async () => {
    const harness = await createHarness();
    const { authorizationUrl, attempt } = await harness.signIn.begin({ redirectPort });
    const parameters = authorizationUrl.searchParams;
    expect(authorizationUrl.origin + authorizationUrl.pathname).toBe(
      'https://auth.openai.com/api/accounts/authorize',
    );
    expect(parameters.get('redirect_uri')).toBe(`http://127.0.0.1:${redirectPort}/auth/callback`);
    expect(parameters.get('code_challenge_method')).toBe('S256');
    expect(parameters.get('scope')).toBe(
      'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct',
    );
    expect(parameters.get('resource')).toBe('https://api.openai.com/v1');
    expect(parameters.get('state')).toBe(attempt.state);
    expect(attempt.clientId).toBeUndefined();

    const session = await harness.signIn.complete(harness.issuer.authorize(authorizationUrl));
    expect(session.clientId).toBe('issued-client-1');
    expect(session.signedIn).toBe(true);
    expect(session.planUse).toBe('granted');
    const record = await harness.readRecord('issued-client-1');
    expect(record.version).toBe(1);
    expect(record.tokens?.refreshToken).toMatch(/^refresh-token-/);
    expect(record.clientId).not.toBe('dynamic_agent_client');
    const code = harness.issuer.requestsTo('/oauth/token')[0]?.form;
    expect(code?.get('redirect_uri')).toBe(`http://127.0.0.1:${redirectPort}/auth/callback`);
    expect(code?.get('code_verifier')).toBeTruthy();
  });

  test('AC1: the session shows no token value', async () => {
    const harness = await createHarness();
    const session = await harness.signInNewAccount();
    expect(JSON.stringify(session)).not.toContain('token-');
  });

  test('AC2: saves the host identifier once, and names the account only on a new registration', async () => {
    const harness = await createHarness();
    const requests: URLSearchParams[] = [];

    const first = await harness.signIn.begin({ redirectPort });
    requests.push(first.authorizationUrl.searchParams);
    const hostRecord = await harness.flaky.inner.read(hostRecordKey);
    expect(hostRecord).toBeDefined();
    const writesAfterFirst = harness.flaky.behavior.writes;
    expect(writesAfterFirst).toBe(1);
    const session = await harness.signIn.complete(harness.issuer.authorize(first.authorizationUrl));

    const again = await harness.signIn.begin({ redirectPort, clientId: session.clientId });
    requests.push(again.authorizationUrl.searchParams);
    harness.issuer.authorize(again.authorizationUrl);

    const second = await harness.signIn.begin({ redirectPort });
    requests.push(second.authorizationUrl.searchParams);

    const [firstRequest, againRequest, secondRequest] = requests;
    expect(firstRequest?.get('client_id')).toBe('dynamic_agent_client');
    expect(firstRequest?.get('agent_name_hint')).toBe('Test Application');
    expect(againRequest?.get('client_id')).toBe(session.clientId);
    expect(againRequest?.has('agent_name_hint')).toBe(false);
    expect(secondRequest?.get('client_id')).toBe('dynamic_agent_client');
    expect(secondRequest?.get('agent_name_hint')).toBe('Test Application');
    const hostIdentifier = firstRequest?.get('ext_agent_host_id');
    expect(hostIdentifier).toMatch(/^urn:uuid:[0-9a-f-]{36}$/);
    expect(againRequest?.get('ext_agent_host_id')).toBe(hostIdentifier ?? '');
    expect(secondRequest?.get('ext_agent_host_id')).toBe(hostIdentifier ?? '');
    const awaited1 = await harness.flaky.inner.read(hostRecordKey);
    const hostIdOf = (stored: unknown) => (stored as { value: { hostId: string } }).value.hostId;
    expect(hostIdOf(awaited1)).toBe(hostIdOf(hostRecord));
  });

  test('AC15: a sign-in that names a saved account sends its kept ID token as id_token_hint', async () => {
    const harness = await createHarness();
    const session = await harness.signInNewAccount();
    const record = await harness.readRecord(session.clientId);
    const { authorizationUrl } = await harness.signIn.begin({
      redirectPort,
      clientId: session.clientId,
    });
    expect(authorizationUrl.searchParams.get('id_token_hint')).toBe(record.idToken);
    const fresh = await harness.signIn.begin({ redirectPort });
    expect(fresh.authorizationUrl.searchParams.has('id_token_hint')).toBe(false);
  });

  test('AC16: a reauthorization callback that omits client_id completes with the attempt identifier', async () => {
    const harness = await createHarness();
    const session = await harness.signInNewAccount();
    const { authorizationUrl } = await harness.signIn.begin({
      redirectPort,
      clientId: session.clientId,
    });
    const again = await harness.signIn.complete(
      harness.issuer.authorize(authorizationUrl, {
        omitClientId: true,
        subject: `subject-${session.clientId}`,
      }),
    );
    expect(again.clientId).toBe(session.clientId);
  });

  test('refuses a redirect port that is not a port, and an unknown saved account', async () => {
    const harness = await createHarness();
    expect(await refusal(harness.signIn.begin({ redirectPort: 0 }))).toBe('redirect_port_invalid');
    expect(await refusal(harness.signIn.begin({ redirectPort, clientId: 'nobody' }))).toBe(
      'account_unknown',
    );
  });
});

describe('AC3: a callback that must be refused saves no record', () => {
  async function started() {
    const harness = await createHarness();
    const { authorizationUrl, attempt } = await harness.signIn.begin({ redirectPort });
    return { harness, authorizationUrl, attempt };
  }

  async function nothingSaved(harness: Awaited<ReturnType<typeof createHarness>>) {
    expect(await harness.flaky.inner.read('issued-client-1')).toBeUndefined();
  }

  test('a wrong state', async () => {
    const { harness, authorizationUrl } = await started();
    const query = harness.issuer.authorize(authorizationUrl);
    query.set('state', 'not-the-state');
    expect(await refusal(harness.signIn.complete(query))).toBe('state_unknown');
    await nothingSaved(harness);
  });

  test('a reused state', async () => {
    const { harness, authorizationUrl } = await started();
    const query = harness.issuer.authorize(authorizationUrl);
    await harness.signIn.complete(query);
    expect(await refusal(harness.signIn.complete(query))).toBe('state_unknown');
    expect(harness.issuer.requestsTo('/oauth/token')).toHaveLength(1);
  });

  test('an expired state', async () => {
    const { harness, authorizationUrl } = await started();
    const query = harness.issuer.authorize(authorizationUrl);
    harness.clock.time += 10 * 60_000;
    expect(await refusal(harness.signIn.complete(query))).toBe('state_expired');
    await nothingSaved(harness);
    expect(harness.issuer.requestsTo('/oauth/token')).toHaveLength(0);
  });

  test('a missing code', async () => {
    const { harness, authorizationUrl } = await started();
    const query = harness.issuer.authorize(authorizationUrl);
    query.delete('code');
    expect(await refusal(harness.signIn.complete(query))).toBe('code_missing');
    await nothingSaved(harness);
  });

  test('an error parameter', async () => {
    const { harness, attempt } = await started();
    const query = new URLSearchParams({ error: 'access_denied', state: attempt.state });
    expect(await refusal(harness.signIn.complete(query))).toBe('authorization_denied');
    await nothingSaved(harness);
  });

  test('an issued client identifier that differs from the one the sign-in named', async () => {
    const harness = await createHarness();
    const session = await harness.signInNewAccount();
    const { authorizationUrl } = await harness.signIn.begin({
      redirectPort,
      clientId: session.clientId,
    });
    const before = await harness.flaky.inner.read(session.clientId);
    const query = harness.issuer.authorize(authorizationUrl, { clientId: 'another-client' });
    expect(await refusal(harness.signIn.complete(query))).toBe('client_mismatch');
    const awaited2 = await harness.flaky.inner.read(session.clientId);
    expect(awaited2?.revision).toBe(before?.revision);
    expect(await harness.flaky.inner.read('another-client')).toBeUndefined();
  });

  test('a new registration whose callback issued no client identifier', async () => {
    const { harness, authorizationUrl } = await started();
    const query = harness.issuer.authorize(authorizationUrl, { omitClientId: true });
    expect(await refusal(harness.signIn.complete(query))).toBe('registration_incomplete');
    await nothingSaved(harness);
  });

  test('a reauthorization that signs in a different account', async () => {
    const harness = await createHarness();
    const session = await harness.signInNewAccount();
    const { authorizationUrl } = await harness.signIn.begin({
      redirectPort,
      clientId: session.clientId,
    });
    const query = harness.issuer.authorize(authorizationUrl, { subject: 'someone-else' });
    expect(await refusal(harness.signIn.complete(query))).toBe('account_mismatch');
  });
});

describe('AC14: an ID token that fails verification saves no record', () => {
  async function attempt(setup: (harness: Awaited<ReturnType<typeof createHarness>>) => void) {
    const harness = await createHarness();
    setup(harness);
    const { authorizationUrl } = await harness.signIn.begin({ redirectPort });
    const code = await refusal(harness.signIn.complete(harness.issuer.authorize(authorizationUrl)));
    expect(await harness.flaky.inner.read('issued-client-1')).toBeUndefined();
    return code;
  }

  test('a signature that does not match a published key', async () => {
    expect(await attempt((h) => (h.issuer.state.idToken = { signWithOtherKey: true }))).toBe(
      'id_token_invalid',
    );
  });
  test('a wrong issuer', async () => {
    expect(await attempt((h) => (h.issuer.state.idToken = { iss: 'https://evil.example' }))).toBe(
      'id_token_invalid',
    );
  });
  test('a wrong audience', async () => {
    expect(await attempt((h) => (h.issuer.state.idToken = { aud: 'someone-elses-client' }))).toBe(
      'id_token_invalid',
    );
  });
  test('an expired token', async () => {
    expect(await attempt((h) => (h.issuer.state.idToken = { exp: 1000 }))).toBe('id_token_invalid');
  });
  test('a wrong nonce', async () => {
    expect(await attempt((h) => (h.issuer.state.idToken = { nonce: 'replayed' }))).toBe(
      'id_token_invalid',
    );
  });
});
