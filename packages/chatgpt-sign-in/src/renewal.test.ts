import { describe, expect, test } from 'bun:test';

import { ChatgptSignInError } from './errors.ts';
import type { Harness } from './harness.test-support.ts';
import { createHarness, rejection } from './harness.test-support.ts';
import type { CredentialRecord } from './types.ts';

const minute = 60_000;

function issuerError(status: number, error: string): Response {
  return new Response(JSON.stringify({ error }), { status });
}

function refreshRequests(harness: Harness): URLSearchParams[] {
  return harness.issuer
    .requestsTo('/oauth/token')
    .map((request) => request.form)
    .filter((form) => form.get('grant_type') === 'refresh_token');
}

/** A record another process saved: a fresh token pair the issuer has never heard of. */
function otherProcessRecord(record: CredentialRecord, now: number): CredentialRecord {
  return {
    ...record,
    tokens: {
      accessToken: 'other-process-access-token',
      refreshToken: 'other-process-refresh-token',
      expiresAt: now + 60 * minute,
    },
  };
}

async function signedIn() {
  const harness = await createHarness();
  const session = await harness.signInNewAccount();
  return { harness, clientId: session.clientId };
}

describe('AC4: the access token and its renewal window', () => {
  test('returns the stored token while it is valid, without a token request', async () => {
    const { harness, clientId } = await signedIn();
    const record = await harness.readRecord(clientId);
    harness.clock.time += 30 * minute;
    const token = await harness.signIn.getAccessToken(clientId);
    expect(token.accessToken).toBe(record.tokens?.accessToken ?? '');
    expect(token.planUse).toBe('granted');
    expect(refreshRequests(harness)).toHaveLength(0);
  });

  test('renews inside the window and saves the replacement refresh token before returning', async () => {
    const { harness, clientId } = await signedIn();
    const before = await harness.readRecord(clientId);
    harness.clock.time += 56 * minute + 40_000;
    const token = await harness.signIn.getAccessToken(clientId);
    const after = await harness.readRecord(clientId);
    expect(token.accessToken).not.toBe(before.tokens?.accessToken ?? '');
    expect(after.tokens?.accessToken).toBe(token.accessToken);
    expect(after.tokens?.refreshToken).not.toBe(before.tokens?.refreshToken ?? '');
    expect(after.tokens?.expiresAt).toBe(harness.clock.time + 60 * minute);
    const [request] = refreshRequests(harness);
    expect(request?.get('refresh_token')).toBe(before.tokens?.refreshToken ?? '');
    expect(request?.get('client_id')).toBe(clientId);
    expect(request?.has('scope')).toBe(false);
  });

  test('honors a renewal window the host sets', async () => {
    const harness = await createHarness({ renewalWindowMilliseconds: 30 * minute });
    const { clientId } = await harness.signInNewAccount();
    harness.clock.time += 31 * minute;
    await harness.signIn.getAccessToken(clientId);
    expect(refreshRequests(harness)).toHaveLength(1);
  });
});

describe('AC5: concurrent requests during renewal', () => {
  test('cause one token request and every caller receives the renewed token', async () => {
    const { harness, clientId } = await signedIn();
    harness.clock.time += 58 * minute;
    let release: (response: Response | undefined) => void = () => undefined;
    let reached: () => void = () => undefined;
    const arrived = new Promise<void>((resolve) => (reached = resolve));
    harness.issuer.state.onToken = (form) => {
      if (form.get('grant_type') !== 'refresh_token') return undefined;
      reached();
      return new Promise<Response>((resolve) => {
        release = (response) => resolve(response ?? new Response('', { status: 500 }));
      });
    };
    const callers = [1, 2, 3].map(() => harness.signIn.getAccessToken(clientId));
    await arrived;
    const later = harness.signIn.getAccessToken(clientId);
    harness.issuer.state.onToken = undefined;
    release(
      new Response(
        JSON.stringify({
          access_token: 'renewed-access',
          refresh_token: 'renewed-refresh',
          expires_in: 3600,
          scope: 'openid chatgpt.tokens.use.direct',
        }),
        { status: 200 },
      ),
    );
    const tokens = await Promise.all([...callers, later]);
    expect(new Set(tokens.map((token) => token.accessToken))).toEqual(new Set(['renewed-access']));
    expect(refreshRequests(harness)).toHaveLength(1);
  });
});

describe('AC6: interleavings of renewal and storage', () => {
  test('the token request fails before a response: the record is unchanged and the error retryable', async () => {
    const { harness, clientId } = await signedIn();
    const before = await harness.flaky.inner.read(clientId);
    harness.clock.time += 58 * minute;
    harness.issuer.state.onToken = (form) =>
      form.get('grant_type') === 'refresh_token'
        ? Promise.reject(new TypeError('connection reset'))
        : undefined;
    const error = await rejection(harness.signIn.getAccessToken(clientId));
    expect(error).toBeInstanceOf(ChatgptSignInError);
    expect((error as ChatgptSignInError).retryable).toBe(true);
    const awaited1 = await harness.flaky.inner.read(clientId);
    expect(awaited1?.revision).toBe(before?.revision ?? '');
    harness.issuer.state.onToken = undefined;
    const awaited2 = await harness.signIn.getAccessToken(clientId);
    expect(awaited2.accessToken).toBeTruthy();
    expect(harness.issuer.retiredSends).toEqual([]);
  });

  test('the conditional write loses to another process: the newer stored record is adopted', async () => {
    const { harness, clientId } = await signedIn();
    harness.clock.time += 58 * minute;
    harness.issuer.state.onToken = async (form) => {
      if (form.get('grant_type') !== 'refresh_token') return undefined;
      await harness.saveFromAnotherProcess(
        otherProcessRecord(await harness.readRecord(clientId), harness.clock.time),
      );
      return undefined;
    };
    const token = await harness.signIn.getAccessToken(clientId);
    expect(token.accessToken).toBe('other-process-access-token');
    const awaited3 = await harness.readRecord(clientId);
    expect(awaited3.tokens?.refreshToken).toBe('other-process-refresh-token');
    expect(refreshRequests(harness)).toHaveLength(1);
    expect(harness.issuer.retiredSends).toEqual([]);
  });

  test('the write fails for another reason: the token is returned, held, and saved on the next call', async () => {
    const { harness, clientId } = await signedIn();
    const before = await harness.readRecord(clientId);
    harness.clock.time += 58 * minute;
    harness.flaky.behavior.failWrites = true;
    const token = await harness.signIn.getAccessToken(clientId);
    expect(token.accessToken).not.toBe(before.tokens?.accessToken ?? '');
    const awaited4 = await harness.readRecord(clientId);
    expect(awaited4.tokens?.refreshToken).toBe(before.tokens?.refreshToken ?? '');
    expect(refreshRequests(harness)).toHaveLength(1);

    harness.flaky.behavior.failWrites = false;
    const next = await harness.signIn.getAccessToken(clientId);
    expect(next.accessToken).toBe(token.accessToken);
    expect(refreshRequests(harness)).toHaveLength(1);
    const saved = await harness.readRecord(clientId);
    expect(saved.tokens?.accessToken).toBe(token.accessToken);
    expect(saved.tokens?.refreshToken).not.toBe(before.tokens?.refreshToken ?? '');
    expect(harness.issuer.retiredSends).toEqual([]);
  });

  test('a held renewal that is itself due is renewed from the held refresh token, never the retired one', async () => {
    const { harness, clientId } = await signedIn();
    const original = await harness.readRecord(clientId);
    harness.clock.time += 58 * minute;
    harness.flaky.behavior.failWrites = true;
    await harness.signIn.getAccessToken(clientId);
    harness.clock.time += 58 * minute;
    await harness.signIn.getAccessToken(clientId);
    const sent = refreshRequests(harness).map((form) => form.get('refresh_token'));
    expect(sent).toHaveLength(2);
    expect(sent[1]).not.toBe(original.tokens?.refreshToken ?? '');
    expect(sent[0]).not.toBe(sent[1]);
    expect(harness.issuer.retiredSends).toEqual([]);
  });

  test('refresh_token_reused while the store holds a newer record: the newer record is adopted', async () => {
    const { harness, clientId } = await signedIn();
    harness.clock.time += 58 * minute;
    harness.issuer.state.onToken = async (form) => {
      if (form.get('grant_type') !== 'refresh_token') return undefined;
      await harness.saveFromAnotherProcess(
        otherProcessRecord(await harness.readRecord(clientId), harness.clock.time),
      );
      harness.issuer.retire(form.get('refresh_token') ?? '');
      return issuerError(400, 'refresh_token_reused');
    };
    const token = await harness.signIn.getAccessToken(clientId);
    expect(token.accessToken).toBe('other-process-access-token');
    expect(refreshRequests(harness)).toHaveLength(1);
    const awaited5 = await harness.readRecord(clientId);
    expect(awaited5.tokens).not.toBeNull();
    expect(harness.issuer.retiredSends).toEqual([]);
  });

  test('refresh_token_reused while the store holds the same record: the sign-in is over', async () => {
    const { harness, clientId } = await signedIn();
    harness.clock.time += 58 * minute;
    harness.issuer.state.onToken = (form) =>
      form.get('grant_type') === 'refresh_token'
        ? issuerError(400, 'refresh_token_reused')
        : undefined;
    const error = await rejection(harness.signIn.getAccessToken(clientId));
    expect((error as ChatgptSignInError).code).toBe('sign_in_again');
    const awaited6 = await harness.readRecord(clientId);
    expect(awaited6.tokens).toBeNull();
    expect(harness.issuer.retiredSends).toEqual([]);
  });
});

describe('AC7 and AC13: renewal errors', () => {
  test.each([
    'invalid_grant',
    'refresh_token_expired',
    'refresh_token_invalidated',
    'refresh_token_reused',
    'invalid_refresh_token',
    'token_expired',
  ])('%s clears the tokens, keeps the identifiers and reports sign in again', async (code) => {
    const { harness, clientId } = await signedIn();
    const before = await harness.readRecord(clientId);
    harness.clock.time += 58 * minute;
    harness.issuer.state.onToken = (form) =>
      form.get('grant_type') === 'refresh_token' ? issuerError(400, code) : undefined;
    const error = await rejection(harness.signIn.getAccessToken(clientId));
    expect(error).toBeInstanceOf(ChatgptSignInError);
    expect((error as ChatgptSignInError).code).toBe('sign_in_again');
    expect((error as ChatgptSignInError).retryable).toBe(false);
    const after = await harness.readRecord(clientId);
    expect(after.tokens).toBeNull();
    expect(after.clientId).toBe(before.clientId);
    expect(after.hostId).toBe(before.hostId);
    const awaited7 = await harness.signIn.getSession(clientId);
    expect(awaited7?.signedIn).toBe(false);
    expect(refreshRequests(harness)).toHaveLength(1);
    expect(
      ((await rejection(harness.signIn.getAccessToken(clientId))) as ChatgptSignInError).code,
    ).toBe('sign_in_again');
    expect(refreshRequests(harness)).toHaveLength(1);
  });

  test('a network failure keeps the record and reports a retryable error', async () => {
    const { harness, clientId } = await signedIn();
    const before = await harness.flaky.inner.read(clientId);
    harness.clock.time += 58 * minute;
    harness.issuer.state.onToken = () => Promise.reject(new TypeError('offline'));
    const error = (await rejection(harness.signIn.getAccessToken(clientId))) as ChatgptSignInError;
    expect(error.code).toBe('retryable');
    expect(error.retryable).toBe(true);
    const awaited8 = await harness.flaky.inner.read(clientId);
    expect(awaited8?.revision).toBe(before?.revision ?? '');
  });

  test('a 5xx keeps the record and reports a retryable error', async () => {
    const { harness, clientId } = await signedIn();
    const before = await harness.flaky.inner.read(clientId);
    harness.clock.time += 58 * minute;
    harness.issuer.state.onToken = () => issuerError(503, 'invalid_grant');
    const error = (await rejection(harness.signIn.getAccessToken(clientId))) as ChatgptSignInError;
    expect(error.code).toBe('retryable');
    expect(error.retryable).toBe(true);
    const awaited9 = await harness.flaky.inner.read(clientId);
    expect(awaited9?.revision).toBe(before?.revision ?? '');
  });

  test('invalid_client is a configuration error that keeps the record', async () => {
    const { harness, clientId } = await signedIn();
    const before = await harness.flaky.inner.read(clientId);
    harness.clock.time += 58 * minute;
    harness.issuer.state.onToken = () => issuerError(401, 'invalid_client');
    const error = (await rejection(harness.signIn.getAccessToken(clientId))) as ChatgptSignInError;
    expect(error.code).toBe('configuration');
    const awaited10 = await harness.flaky.inner.read(clientId);
    expect(awaited10?.revision).toBe(before?.revision ?? '');
  });
});

describe('AC8: a session without plan use', () => {
  test('is kept and reported as plan use not granted', async () => {
    const harness = await createHarness();
    harness.issuer.state.scope = 'openid profile email offline_access resource.invoke';
    const session = await harness.signInNewAccount();
    expect(session.planUse).toBe('not_granted');
    expect(session.signedIn).toBe(true);
    const token = await harness.signIn.getAccessToken(session.clientId);
    expect(token.planUse).toBe('not_granted');
    const awaited11 = await harness.readRecord(session.clientId);
    expect(awaited11.scopes).not.toContain('chatgpt.tokens.use.direct');
  });
});
