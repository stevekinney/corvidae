import { describe, expect, test } from 'bun:test';

import { quietFor, waitUntil } from '@lostgradient/testing';

import type { AccountPointer, ChatgptAccount } from './account.ts';
import { ChatgptAccountError, parseAccountAuthority, parseAccountPointer } from './account.ts';
import type { ExampleHost } from './example-host.ts';
import { createExampleHost } from './example-host.ts';
import { parseCredentialRecord } from './records.ts';
import type { CredentialRecord } from './types.ts';

const minute = 60_000;

type Account = ChatgptAccount<string>;

/** Begins a sign-in and plays the browser: the redirect lands on the newest listener. */
async function signInThrough(
  host: ExampleHost,
  account: Account,
  callback?: Parameters<ExampleHost['redirect']>[1],
) {
  const begun = await account.begin();
  const listener = host.listeners.at(-1);
  if (listener === undefined) throw new Error('no listener');
  listener.deliver(host.redirect(begun.authorizationUrl, callback));
  return { begun, outcome: await begun.completion };
}

async function pointerOf(host: ExampleHost) {
  const stored = await host.store.read('chatgpt-account');
  return stored === undefined ? undefined : parseAccountPointer(stored.value);
}

async function recordOf(host: ExampleHost, clientId: string): Promise<CredentialRecord> {
  const stored = await host.store.read(clientId);
  if (stored === undefined) throw new Error('no record');
  return parseCredentialRecord(stored.value);
}

function refreshGrants(host: ExampleHost): URLSearchParams[] {
  return host.issuer
    .requestsTo('/oauth/token')
    .map((request) => request.form)
    .filter((form) => form.get('grant_type') === 'refresh_token');
}

/** Everything the host could have seen or logged: it must hold no token the issuer handed out. */
function expectNoToken(host: ExampleHost, ...seen: unknown[]): void {
  expect(host.issuer.issuedTokens.length).toBeGreaterThan(0);
  const text = JSON.stringify([seen, host.transitions]);
  for (const token of host.issuer.issuedTokens) expect(text).not.toContain(token);
}

async function rejectionOf(promise: Promise<unknown>): Promise<ChatgptAccountError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ChatgptAccountError) return error;
    throw error;
  }
  throw new Error('expected a ChatgptAccountError');
}

async function stateOf(account: Account) {
  const view = await account.active();
  return view.state;
}

async function reasonOfRefusal(promise: Promise<unknown>) {
  const refusal = await rejectionOf(promise);
  return refusal.reason;
}

async function tokensOf(host: ExampleHost, clientId = 'issued-client-1') {
  const record = await recordOf(host, clientId);
  return record.tokens;
}

async function statusOf(host: ExampleHost, account: Account) {
  const { outcome } = await signInThrough(host, account);
  return outcome.status;
}

/** A record in the persisted format, built from the real type: tokens nested, nullable. */
function recordFixture(
  clientId: string,
  overrides: Partial<CredentialRecord> = {},
): CredentialRecord {
  return {
    version: 1,
    clientId,
    hostId: 'urn:uuid:11111111-1111-4111-8111-111111111111',
    issuer: 'https://auth.openai.com',
    subject: `subject-${clientId}`,
    email: `${clientId}@example.test`,
    idToken: 'id-token-fixture',
    tokenType: 'Bearer',
    scopes: ['openid', 'offline_access', 'chatgpt.tokens.use.direct'],
    tokens: {
      accessToken: 'saved-access-token',
      refreshToken: 'saved-refresh-token',
      expiresAt: Date.UTC(2026, 11, 12, 12, 0, 0) + 60 * minute,
    },
    savedAt: Date.UTC(2026, 11, 12, 11, 0, 0),
    ...overrides,
  };
}

async function seed(host: ExampleHost, record: CredentialRecord, pointer: AccountPointer) {
  await host.store.write(record.clientId, record, undefined);
  await host.store.write('chatgpt-account', pointer, undefined);
}

describe('characterization: the formats an earlier host saved', () => {
  test('a preexisting pointer and a saved record are the same account after a restart', async () => {
    const host = await createExampleHost();
    await seed(host, recordFixture('saved-client'), { version: 1, clientId: 'saved-client' });
    const account = host.startSession();
    expect(await account.active()).toEqual({
      state: 'signed-in',
      email: 'saved-client@example.test',
      accountId: 'subject-saved-client',
      pending: false,
    });
    // The saved access token is still valid, so no token request is made.
    expect(await account.accessToken()).toBe('saved-access-token');
    expect(host.issuer.requestsTo('/oauth/token')).toHaveLength(0);
  });

  test('a record whose tokens are null needs a new sign-in, and the pointer is kept', async () => {
    const host = await createExampleHost();
    await seed(host, recordFixture('saved-client', { tokens: null }), {
      version: 1,
      clientId: 'saved-client',
    });
    const account = host.startSession();
    expect(await stateOf(account)).toBe('reauthorize');
    expect(await reasonOfRefusal(account.accessToken())).toBe('reauthorize');
    expect(host.transitions).toEqual([{ kind: 'reauthorize', epoch: '1' }]);
  });

  test('a pointer marked signed out, or carrying an old catalog, is read past', async () => {
    const signedOut = await createExampleHost();
    await seed(signedOut, recordFixture('saved-client'), {
      version: 1,
      clientId: 'saved-client',
      signedOut: true,
    });
    expect(await stateOf(signedOut.startSession())).toBe('signed-out');

    const cached = await createExampleHost();
    // The shape Interborough's plan writes: subject, an ISO `freshness`, and rows of `slug` and
    // `displayName` (`cachedPlanCatalog` in `chatgpt-plan.ts` rejects a row without both).
    await seed(cached, recordFixture('saved-client'), {
      version: 1,
      clientId: 'saved-client',
      catalog: {
        subject: 'subject-saved-client',
        freshness: new Date(Date.UTC(2026, 11, 12, 11, 30, 0)).toISOString(),
        models: [{ slug: 'gpt-5', displayName: 'GPT-5' }],
      },
    });
    const session = cached.startSession();
    expect(await stateOf(session)).toBe('signed-in');
    await session.signOut();
    // The next write drops the cached catalog: it is the host's cache, not part of the pointer.
    const stored = await cached.store.read('chatgpt-account');
    expect(stored?.value).toEqual({ version: 1, clientId: 'saved-client', signedOut: true });
  });

  test('a sign-in with a saved pointer reauthorizes that account: its client identifier, a hint, no registration', async () => {
    const host = await createExampleHost();
    await seed(host, recordFixture('saved-client'), { version: 1, clientId: 'saved-client' });
    const account = host.startSession();
    const begun = await account.begin();
    const url = new URL(begun.authorizationUrl);
    expect(url.searchParams.get('client_id')).toBe('saved-client');
    expect(url.searchParams.get('id_token_hint')).toBe('id-token-fixture');
    host.listeners.at(-1)?.deliver(host.redirect(begun.authorizationUrl));
    expect(await begun.completion).toEqual({ status: 'completed' });
    expect(await pointerOf(host)).toEqual({ ok: true, clientId: 'saved-client', signedOut: false });
  });

  test('a pointer whose record is gone starts a new registration', async () => {
    const host = await createExampleHost();
    await host.store.write('chatgpt-account', { version: 1, clientId: 'gone' }, undefined);
    const { outcome } = await signInThrough(host, host.startSession());
    expect(outcome).toEqual({ status: 'completed' });
    const pointer = await pointerOf(host);
    expect(pointer).toEqual({ ok: true, clientId: 'issued-client-1', signedOut: false });
  });
});

describe('the public parsers refuse malformed, truncated and contradictory input', () => {
  const rejected: [string, unknown][] = [
    ['not an object', 'chatgpt'],
    ['null', null],
    ['an array', [{ version: 1, clientId: 'a' }]],
    ['no version', { clientId: 'a' }],
    ['a version that is text', { version: '1', clientId: 'a' }],
    ['no client identifier', { version: 1 }],
    ['an empty client identifier', { version: 1, clientId: '' }],
    ['a client identifier that is a number', { version: 1, clientId: 4 }],
    ['signedOut as text', { version: 1, clientId: 'a', signedOut: 'false' }],
    ['signedOut as null', { version: 1, clientId: 'a', signedOut: null }],
    ['an inherited client identifier', Object.create({ version: 1, clientId: 'a' })],
  ];
  for (const [name, value] of rejected)
    test(`the pointer parser refuses ${name}`, () => {
      expect(parseAccountPointer(value).ok).toBe(false);
    });

  test('a pointer with a newer version is named as unsupported, not malformed', () => {
    expect(parseAccountPointer({ version: 2, clientId: 'a' })).toEqual({
      ok: false,
      reason: 'unsupported_version',
    });
  });

  test('a truncated pointer in the store is no account, and a new sign-in replaces it', async () => {
    const host = await createExampleHost();
    await host.store.write('chatgpt-account', { version: 1 }, undefined);
    const account = host.startSession();
    expect(await stateOf(account)).toBe('none');
    const { outcome } = await signInThrough(host, account);
    expect(outcome).toEqual({ status: 'completed' });
    expect(await pointerOf(host)).toEqual({
      ok: true,
      clientId: 'issued-client-1',
      signedOut: false,
    });
  });

  const authority = {
    owner: 'o',
    installation: 'i',
    epoch: 'e-1',
    revoked: false,
    deploymentAvailable: true,
  };
  const badAuthority: [string, unknown][] = [
    ['null', null],
    ['no owner', { ...authority, owner: undefined }],
    ['an empty installation', { ...authority, installation: '' }],
    ['an epoch that is a number', { ...authority, epoch: 1 }],
    ['an empty epoch', { ...authority, epoch: '' }],
    ['an epoch that is an object', { ...authority, epoch: {} }],
    ['revoked as text', { ...authority, revoked: 'no' }],
    ['no deployment availability', { ...authority, deploymentAvailable: undefined }],
    [
      'the old eligible field alone',
      { ...authority, deploymentAvailable: undefined, eligible: true },
    ],
    ['inherited fields', Object.create(authority)],
  ];
  for (const [name, value] of badAuthority)
    test(`the authority parser refuses ${name}`, () => {
      expect(parseAccountAuthority(value).ok).toBe(false);
    });

  test('a malformed or failing authority refuses the call before any listener starts', async () => {
    const host = await createExampleHost();
    const malformed = host.startSession({ authority: () => Promise.resolve({ owner: 'x' }) });
    expect(await reasonOfRefusal(malformed.begin())).toBe('authority_malformed');
    const failing = host.startSession({ authority: () => Promise.reject(new Error('down')) });
    const failure = await rejectionOf(failing.begin());
    expect(failure.reason).toBe('authority_unavailable');
    expect(failure.retryable).toBe(true);
    expect(host.listeners).toHaveLength(0);
    expect(host.writes).toEqual([]);
  });
});

describe('AC1: sign in, restart, renew once, sign out', () => {
  test('completes a fake sign-in and tells the host only the sanitized transition', async () => {
    const host = await createExampleHost();
    const account = host.startSession();
    const { begun, outcome } = await signInThrough(host, account);
    expect(outcome).toEqual({ status: 'completed' });
    expect(host.transitions).toEqual([{ kind: 'signed-in', epoch: '1' }]);
    const view = await account.active();
    expect(view).toEqual({
      state: 'signed-in',
      email: 'subject-issued-client-1@example.test',
      accountId: 'subject-issued-client-1',
      pending: false,
    });
    expect(host.listeners.at(-1)?.closed).toBe(true);
    expectNoToken(host, view, begun.attemptId);
  });

  test('a restarted host reuses the saved account and signs in to it again without registering', async () => {
    const host = await createExampleHost();
    const first = host.startSession();
    await signInThrough(host, first);
    await first.close();
    const second = host.startSession();
    expect(await stateOf(second)).toBe('signed-in');
    const { outcome } = await signInThrough(host, second);
    expect(outcome).toEqual({ status: 'completed' });
    expect(await pointerOf(host)).toEqual({
      ok: true,
      clientId: 'issued-client-1',
      signedOut: false,
    });
    // One registration only: the second session named the saved client identifier.
    const authorizations = host.issuer.requestsTo('/oauth/token').length;
    expect(authorizations).toBe(2);
  });

  test('concurrent callers inside the renewal window share one token request', async () => {
    const host = await createExampleHost();
    const account = host.startSession();
    await signInThrough(host, account);
    host.clock.time += 56 * minute + 40_000;
    const reached = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    host.issuer.state.onToken = async (form) => {
      if (form.get('grant_type') !== 'refresh_token') return undefined;
      reached.resolve();
      await release.promise;
      return undefined;
    };
    const callers = Array.from({ length: 5 }, () => account.accessToken());
    await reached.promise;
    release.resolve();
    const tokens = await Promise.all(callers);
    expect(new Set(tokens).size).toBe(1);
    expect(refreshGrants(host)).toHaveLength(1);
    expect(await account.accessToken()).toBe(tokens[0] ?? '');
    expect(refreshGrants(host)).toHaveLength(1);
  });

  test('signs out: revokes at the issuer, clears the tokens, and a later token is refused', async () => {
    const host = await createExampleHost();
    const account = host.startSession();
    await signInThrough(host, account);
    const before = await recordOf(host, 'issued-client-1');
    const result = await account.signOut();
    expect(result).toEqual({ revocation: 'confirmed', clearedLocally: true });
    expect(host.issuer.revokedTokens).toContain(before.tokens?.refreshToken ?? '');
    expect(await tokensOf(host)).toBeNull();
    expect(await stateOf(account)).toBe('signed-out');
    const refusal = await rejectionOf(account.accessToken());
    expect(refusal.reason).toBe('signed_out');
    expect(host.transitions.at(-1)).toEqual({ kind: 'signed-out', epoch: '1' });
    expectNoToken(host, refusal.message, refusal.reason);
    // A restart still sees the account signed out: the pointer is durable.
    expect(await stateOf(host.startSession())).toBe('signed-out');
  });

  test('a fresh sign-in after revocation never reuses the pending verifier', async () => {
    const host = await createExampleHost();
    const account = host.startSession();
    const stale = await account.begin();
    const staleState = host.listeners.at(-1)?.expectedState ?? '';
    expect(host.pending.has(staleState)).toBe(true);
    const staleQuery = host.redirect(stale.authorizationUrl);
    // The host revokes the connection and later re-admits it under a new epoch.
    host.authority.revoked = true;
    host.authority.epoch = '2';
    host.listeners.at(-1)?.deliver(staleQuery);
    expect(await stale.completion).toEqual({ status: 'refused', reason: 'revoked' });
    expect(host.pending.has(staleState)).toBe(false);
    expect(host.takenPending).toContain(staleState);
    host.authority.revoked = false;
    host.authority.epoch = '3';
    const fresh = await account.begin();
    const freshState = host.listeners.at(-1)?.expectedState ?? '';
    expect(freshState).not.toBe(staleState);
    // The old redirect, replayed into the new attempt, completes nothing.
    host.listeners.at(-1)?.deliver(staleQuery);
    expect(await fresh.completion).toEqual({ status: 'refused', reason: 'state_unknown' });
    expect(await pointerOf(host)).toBeUndefined();
    const again = await signInThrough(host, account);
    expect(again.outcome).toEqual({ status: 'completed' });
    expect(host.transitions.at(-1)).toEqual({ kind: 'signed-in', epoch: '3' });
  });
});

describe('AC2: refusals write no active credential', () => {
  async function expectNothingActive(
    host: ExampleHost,
    account: Account,
    state: 'none' | 'unavailable' = 'none',
  ) {
    expect(await pointerOf(host)).toBeUndefined();
    expect(host.writes.filter((key) => key !== 'chatgpt-sign-in-host')).toEqual([]);
    expect(await stateOf(account)).toBe(state);
    expect(host.listeners.at(-1)?.closed).toBe(true);
  }

  test('a replayed callback is refused and changes nothing', async () => {
    const host = await createExampleHost();
    const account = host.startSession();
    const first = await account.begin();
    const query = host.redirect(first.authorizationUrl);
    host.listeners.at(-1)?.deliver(query);
    expect(await first.completion).toEqual({ status: 'completed' });
    const writesBefore = host.writes.length;
    const second = await account.begin();
    host.listeners.at(-1)?.deliver(query);
    expect(await second.completion).toEqual({ status: 'refused', reason: 'state_unknown' });
    expect(host.writes).toHaveLength(writesBefore);
    expect(await stateOf(account)).toBe('signed-in');
  });

  test('an expired state is refused', async () => {
    const host = await createExampleHost();
    const account = host.startSession();
    const begun = await account.begin();
    const query = host.redirect(begun.authorizationUrl);
    host.clock.time += 11 * minute;
    host.listeners.at(-1)?.deliver(query);
    expect(await begun.completion).toEqual({ status: 'refused', reason: 'state_expired' });
    await expectNothingActive(host, account);
  });

  test('a callback after the owner changed is refused and the verifier is discarded', async () => {
    const host = await createExampleHost();
    const account = host.startSession();
    const begun = await account.begin();
    const state = host.listeners.at(-1)?.expectedState ?? '';
    const query = host.redirect(begun.authorizationUrl);
    host.authority.owner = 'owner-2';
    host.listeners.at(-1)?.deliver(query);
    expect(await begun.completion).toEqual({ status: 'refused', reason: 'owner_mismatch' });
    expect(host.pending.has(state)).toBe(false);
    await expectNothingActive(host, account, 'unavailable');
  });

  test('a callback after the installation changed is refused', async () => {
    const host = await createExampleHost();
    const account = host.startSession();
    const begun = await account.begin();
    const query = host.redirect(begun.authorizationUrl);
    host.authority.installation = 'installation-2';
    host.listeners.at(-1)?.deliver(query);
    expect(await begun.completion).toEqual({ status: 'refused', reason: 'owner_mismatch' });
    await expectNothingActive(host, account, 'unavailable');
  });

  test('a callback after the epoch moved is refused', async () => {
    const host = await createExampleHost();
    const account = host.startSession();
    const begun = await account.begin();
    const query = host.redirect(begun.authorizationUrl);
    host.authority.epoch = '2';
    host.listeners.at(-1)?.deliver(query);
    expect(await begun.completion).toEqual({ status: 'refused', reason: 'epoch_changed' });
    await expectNothingActive(host, account);
  });

  test('an ID token from a stale issuer is refused', async () => {
    const host = await createExampleHost();
    host.issuer.state.idToken = { iss: 'https://stale-issuer.example' };
    const account = host.startSession();
    const { outcome } = await signInThrough(host, account);
    expect(outcome).toEqual({ status: 'refused', reason: 'issuer_invalid' });
    await expectNothingActive(host, account);
    expect(host.transitions).toEqual([{ kind: 'refused', reason: 'issuer_invalid', epoch: '1' }]);
  });

  test('a denial at the issuer is refused', async () => {
    const host = await createExampleHost();
    const account = host.startSession();
    const begun = await account.begin();
    const state = host.listeners.at(-1)?.expectedState ?? '';
    host.listeners.at(-1)?.deliver(new URLSearchParams({ error: 'access_denied', state }));
    expect(await begun.completion).toEqual({ status: 'refused', reason: 'authorization_denied' });
    await expectNothingActive(host, account);
  });

  test('a callback for another state is refused without reaching the issuer', async () => {
    const host = await createExampleHost();
    const account = host.startSession();
    const begun = await account.begin();
    host.listeners.at(-1)?.deliver('code=x&state=other');
    expect(await begun.completion).toEqual({ status: 'refused', reason: 'state_unknown' });
    expect(host.issuer.requestsTo('/oauth/token')).toHaveLength(0);
    await expectNothingActive(host, account);
  });

  test('an epoch that moves while a sign-in begins discards its verifier and closes its listener', async () => {
    const host = await createExampleHost();
    let reads = 0;
    const account = host.startSession({
      authority: () => {
        reads += 1;
        return Promise.resolve({ ...host.authority, epoch: reads === 1 ? '1' : '2' });
      },
    });
    expect(await reasonOfRefusal(account.begin())).toBe('epoch_changed');
    expect(host.pending.size).toBe(0);
    expect(host.listeners.at(-1)?.closed).toBe(true);
    expect(host.transitions).toEqual([
      { kind: 'refused', reason: 'epoch_changed', epoch: undefined },
    ]);
  });

  test('a callback that belongs to another attempt is refused and does not consume that attempt', async () => {
    const host = await createExampleHost();
    const first = host.startSession();
    const second = host.startSession();
    const mine = await first.begin();
    const firstListener = host.listeners.at(-1);
    const theirs = await second.begin();
    const secondListener = host.listeners.at(-1);
    const theirState = secondListener?.expectedState ?? '';
    firstListener?.deliver(host.redirect(theirs.authorizationUrl));
    expect(await mine.completion).toEqual({ status: 'refused', reason: 'state_unknown' });
    expect(host.pending.has(theirState)).toBe(true);
    secondListener?.deliver(host.redirect(theirs.authorizationUrl));
    expect(await theirs.completion).toEqual({ status: 'completed' });
  });

  test('cancelling a waiting sign-in closes its listener, discards its verifier and completes nothing', async () => {
    const host = await createExampleHost();
    const account = host.startSession();
    const begun = await account.begin();
    const listener = host.listeners.at(-1);
    const state = listener?.expectedState ?? '';
    await account.cancel(begun.attemptId);
    expect(await begun.completion).toEqual({ status: 'refused', reason: 'cancelled' });
    expect(listener?.closed).toBe(true);
    expect(host.pending.has(state)).toBe(false);
    expect(host.transitions).toEqual([{ kind: 'cancelled', epoch: '1' }]);
    await expectNothingActive(host, account);
    // A later sign-in is unaffected.
    expect(await statusOf(host, account)).toBe('completed');
  });

  test('a second start cancels the first and discards its verifier', async () => {
    const host = await createExampleHost();
    const account = host.startSession();
    const first = await account.begin();
    const firstState = host.listeners.at(-1)?.expectedState ?? '';
    const second = await account.begin();
    expect(await first.completion).toEqual({ status: 'refused', reason: 'cancelled' });
    expect(host.pending.has(firstState)).toBe(false);
    host.listeners.at(-1)?.deliver(host.redirect(second.authorizationUrl));
    expect(await second.completion).toEqual({ status: 'completed' });
  });

  test('a revocation during the code exchange takes the new credential back and saves no pointer', async () => {
    const host = await createExampleHost();
    const account = host.startSession();
    host.issuer.state.onToken = (form) => {
      if (form.get('grant_type') === 'authorization_code') {
        host.authority.revoked = true;
        host.authority.epoch = '2';
      }
      return undefined;
    };
    const { outcome } = await signInThrough(host, account);
    expect(outcome).toEqual({ status: 'refused', reason: 'revoked' });
    expect(await pointerOf(host)).toBeUndefined();
    const record = await recordOf(host, 'issued-client-1');
    expect(record.tokens).toBeNull();
    expect(host.issuer.revokedTokens).toHaveLength(1);
    expect(host.transitions).toEqual([{ kind: 'refused', reason: 'revoked', epoch: '1' }]);
  });

  test('an epoch that moves during the code exchange takes the new credential back', async () => {
    const host = await createExampleHost();
    const account = host.startSession();
    host.issuer.state.onToken = (form) => {
      if (form.get('grant_type') === 'authorization_code') host.authority.epoch = '2';
      return undefined;
    };
    const { outcome } = await signInThrough(host, account);
    expect(outcome).toEqual({ status: 'refused', reason: 'epoch_changed' });
    expect(await pointerOf(host)).toBeUndefined();
    expect(await tokensOf(host)).toBeNull();
  });

  test('an epoch that moves while the pointer is saved leaves the account signed out', async () => {
    const host = await createExampleHost();
    const account = host.startSession();
    const write = host.store.write.bind(host.store);
    let moved = false;
    host.store.write = async (key, value, expected) => {
      const result = await write(key, value, expected);
      if (key === 'chatgpt-account' && !moved) {
        moved = true;
        host.authority.epoch = '2';
      }
      return result;
    };
    const { outcome } = await signInThrough(host, account);
    expect(outcome).toEqual({ status: 'refused', reason: 'epoch_changed' });
    expect(await pointerOf(host)).toEqual({
      ok: true,
      clientId: 'issued-client-1',
      signedOut: true,
    });
    expect(await tokensOf(host)).toBeNull();
    expect(host.transitions).toEqual([{ kind: 'refused', reason: 'epoch_changed', epoch: '2' }]);
  });

  test('a late refresh reply after sign-out cannot restore the account', async () => {
    const host = await createExampleHost();
    const account = host.startSession();
    await signInThrough(host, account);
    host.clock.time += 56 * minute + 40_000;
    const reached = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    host.issuer.state.onToken = async (form) => {
      if (form.get('grant_type') !== 'refresh_token') return undefined;
      reached.resolve();
      await release.promise;
      return undefined;
    };
    const renewal = rejectionOf(account.accessToken());
    await reached.promise;
    const signOut = account.signOut();
    await waitUntil(async () => {
      const pointer = await pointerOf(host);
      return pointer?.ok === true && pointer.signedOut;
    });
    release.resolve();
    const refusal = await renewal;
    expect(refusal.reason).toBe('signed_out');
    expect(await signOut).toEqual({ revocation: 'confirmed', clearedLocally: true });
    expect(await stateOf(account)).toBe('signed-out');
    expect(await tokensOf(host)).toBeNull();
    expectNoToken(host, refusal.message);
  });

  test('a refresh reply that lands after the epoch moved is refused and returns no token', async () => {
    const host = await createExampleHost();
    const account = host.startSession();
    await signInThrough(host, account);
    host.clock.time += 56 * minute + 40_000;
    const reached = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    host.issuer.state.onToken = async (form) => {
      if (form.get('grant_type') !== 'refresh_token') return undefined;
      reached.resolve();
      await release.promise;
      return undefined;
    };
    const renewal = rejectionOf(account.accessToken());
    await reached.promise;
    host.authority.epoch = '2';
    release.resolve();
    const refusal = await renewal;
    expect(refusal.reason).toBe('epoch_changed');
    expectNoToken(host, refusal.message);
  });

  test('a late catalog reply after sign-out is dropped', async () => {
    const reached = Promise.withResolvers<void>();
    const reply = Promise.withResolvers<string>();
    const host = await createExampleHost({
      fetchCatalog: async (token) => {
        expect(token).not.toBe('');
        reached.resolve();
        return reply.promise;
      },
    });
    const account = host.startSession();
    await signInThrough(host, account);
    const refresh = account.refreshCatalog();
    await reached.promise;
    await account.signOut();
    reply.resolve('models');
    expect(await refresh).toEqual({ ok: false, reason: 'signed_out' });
    expect(await stateOf(account)).toBe('signed-out');
  });

  test('a late catalog reply after the epoch moved is dropped, and a timely one is returned', async () => {
    const reached = Promise.withResolvers<void>();
    const reply = Promise.withResolvers<string>();
    let calls = 0;
    const host = await createExampleHost({
      fetchCatalog: async () => {
        calls += 1;
        if (calls === 1) return 'timely';
        reached.resolve();
        return reply.promise;
      },
    });
    const account = host.startSession();
    await signInThrough(host, account);
    expect(await account.refreshCatalog()).toEqual({ ok: true, catalog: 'timely' });
    const refresh = account.refreshCatalog();
    await reached.promise;
    host.authority.epoch = '2';
    reply.resolve('stale');
    expect(await refresh).toEqual({ ok: false, reason: 'epoch_changed' });
  });

  test('a catalog fetch that throws reports a fixed reason and nothing of the error', async () => {
    const host = await createExampleHost({
      fetchCatalog: () => Promise.reject(new Error('Bearer secret-sentinel')),
    });
    const account = host.startSession();
    await signInThrough(host, account);
    const result = await account.refreshCatalog();
    expect(result).toEqual({ ok: false, reason: 'catalog_failed' });
    expect(JSON.stringify([result, host.transitions])).not.toContain('secret-sentinel');
  });

  test('a revocation by the host refuses a renewal, an active lookup and a catalog read', async () => {
    const host = await createExampleHost({ fetchCatalog: () => Promise.resolve('models') });
    const account = host.startSession();
    await signInThrough(host, account);
    host.authority.revoked = true;
    expect(await reasonOfRefusal(account.accessToken())).toBe('revoked');
    expect(await account.refreshCatalog()).toEqual({ ok: false, reason: 'revoked' });
    expect(await account.active()).toEqual({
      state: 'unavailable',
      reason: 'revoked',
      pending: false,
    });
    // Sign-out still works for a revoked connection: the issuer is told.
    expect(await account.signOut()).toEqual({ revocation: 'confirmed', clearedLocally: true });
  });

  test('a closed workflow refuses new work and leaves nothing pending', async () => {
    const host = await createExampleHost();
    const account = host.startSession();
    const begun = await account.begin();
    await account.close();
    expect(await begun.completion).toEqual({ status: 'refused', reason: 'cancelled' });
    expect(await reasonOfRefusal(account.begin())).toBe('closed');
    expect(host.pending.size).toBe(0);
  });
});

describe('AC3: ineligible homes and authorized local homes', () => {
  test('an ineligible remote home starts no listener, writes nothing and reads no issuer', async () => {
    const host = await createExampleHost({
      environment: 'remote',
      fetchCatalog: () => Promise.resolve('models'),
    });
    const account = host.startSession();
    expect(await reasonOfRefusal(account.begin())).toBe('ineligible');
    expect(await reasonOfRefusal(account.signOut())).toBe('ineligible');
    expect(await reasonOfRefusal(account.accessToken())).toBe('ineligible');
    expect(await account.active()).toEqual({
      state: 'unavailable',
      reason: 'ineligible',
      pending: false,
    });
    expect(await account.refreshCatalog()).toEqual({ ok: false, reason: 'ineligible' });
    expect(host.listeners).toHaveLength(0);
    expect(host.writes).toEqual([]);
    expect(host.entries.size).toBe(0);
    expect(host.pending.size).toBe(0);
    expect(host.issuer.requests).toHaveLength(0);
  });

  test('a call for another owner is refused before anything starts', async () => {
    const host = await createExampleHost();
    host.authority.owner = 'someone-else';
    const account = host.startSession();
    expect(await reasonOfRefusal(account.begin())).toBe('owner_mismatch');
    expect(host.listeners).toHaveLength(0);
    expect(host.writes).toEqual([]);
  });

  test('two sequential sessions share one account: sign in, restart, sign out, sign in again', async () => {
    const host = await createExampleHost();
    const first = host.startSession();
    expect(await statusOf(host, first)).toBe('completed');
    await first.close();
    const second = host.startSession();
    expect(await stateOf(second)).toBe('signed-in');
    expect(await second.signOut()).toEqual({ revocation: 'confirmed', clearedLocally: true });
    await second.close();
    const third = host.startSession();
    expect(await stateOf(third)).toBe('signed-out');
    expect(await statusOf(host, third)).toBe('completed');
    expect(await pointerOf(host)).toEqual({
      ok: true,
      clientId: 'issued-client-1',
      signedOut: false,
    });
    expect(host.transitions.map((transition) => transition.kind)).toEqual([
      'signed-in',
      'signed-out',
      'signed-in',
    ]);
    expect(host.listeners.every((listener) => listener.closed)).toBe(true);
  });
});

describe('guards of the account workflow', () => {
  /** Holds the code exchange of a sign-in at the issuer until the test releases it. */
  function holdCodeExchange(host: ExampleHost) {
    const reached = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    host.issuer.state.onToken = async (form) => {
      if (form.get('grant_type') !== 'authorization_code') return undefined;
      reached.resolve();
      await release.promise;
      return undefined;
    };
    return { reached: reached.promise, release: release.resolve };
  }

  /** Counts the writes of the account pointer and answers the first `conflicts` of them `conflict`. */
  function conflictPointerWrites(host: ExampleHost, conflicts: number) {
    const write = host.store.write.bind(host.store);
    const calls = { pointer: 0 };
    host.store.write = (key, value, expected) => {
      if (key !== 'chatgpt-account') return write(key, value, expected);
      calls.pointer += 1;
      return calls.pointer <= conflicts
        ? Promise.resolve({ ok: false, reason: 'conflict' })
        : write(key, value, expected);
    };
    return calls;
  }

  test('an account that grants no plan use is signed in but refused a token', async () => {
    const host = await createExampleHost();
    host.issuer.state.scope = 'openid profile email offline_access resource.invoke';
    const account = host.startSession();
    await signInThrough(host, account);
    expect(await stateOf(account)).toBe('plan-not-granted');
    expect(await reasonOfRefusal(account.accessToken())).toBe('plan_not_granted');
  });

  test('a sign-out that could not clear locally restores the pointer and announces nothing', async () => {
    const host = await createExampleHost();
    const account = host.startSession();
    await signInThrough(host, account);
    const write = host.store.write.bind(host.store);
    // Another process keeps saving the credential: every conditional clear loses.
    host.store.write = (key, value, expected) =>
      key === 'issued-client-1'
        ? Promise.resolve({ ok: false, reason: 'conflict' })
        : write(key, value, expected);
    const result = await account.signOut();
    expect(result.clearedLocally).toBe(false);
    expect(await pointerOf(host)).toEqual({
      ok: true,
      clientId: 'issued-client-1',
      signedOut: false,
    });
    expect(await stateOf(account)).toBe('signed-in');
    expect(host.transitions.map((transition) => transition.kind)).toEqual(['signed-in']);
  });

  test('a sign-out whose revocation fails on the store restores the pointer and reports a fixed reason', async () => {
    const host = await createExampleHost();
    const account = host.startSession();
    await signInThrough(host, account);
    const read = host.store.read.bind(host.store);
    host.store.read = (key) =>
      key === 'issued-client-1' ? Promise.reject(new Error('disk gone')) : read(key);
    const refusal = await rejectionOf(account.signOut());
    expect(refusal.reason).toBe('store_failed');
    expect(refusal.retryable).toBe(true);
    expect(JSON.stringify(refusal)).not.toContain('disk gone');
    expect(await pointerOf(host)).toEqual({
      ok: true,
      clientId: 'issued-client-1',
      signedOut: false,
    });
    expect(host.transitions.map((transition) => transition.kind)).toEqual(['signed-in']);
  });

  test('a start during a completing sign-in waits for it and reauthorizes the same account', async () => {
    const host = await createExampleHost();
    const account = host.startSession();
    const hold = holdCodeExchange(host);
    const first = await account.begin();
    host.listeners.at(-1)?.deliver(host.redirect(first.authorizationUrl));
    await hold.reached;
    const second = account.begin();
    hold.release();
    expect(await first.completion).toEqual({ status: 'completed' });
    const next = await second;
    const url = new URL(next.authorizationUrl);
    expect(url.searchParams.get('client_id')).toBe('issued-client-1');
    expect(url.searchParams.get('id_token_hint')).not.toBeNull();
    expect(host.listeners).toHaveLength(2);
  });

  test('a callback that lands as the attempt is cancelled completes nothing', async () => {
    const host = await createExampleHost();
    const account = host.startSession();
    const begun = await account.begin();
    host.listeners.at(-1)?.deliver(host.redirect(begun.authorizationUrl));
    await account.cancel(begun.attemptId);
    expect(await begun.completion).toEqual({ status: 'refused', reason: 'cancelled' });
    expect(host.issuer.requestsTo('/oauth/token')).toHaveLength(0);
    expect(await pointerOf(host)).toBeUndefined();
  });

  test('a sign-out discards a waiting sign-in and its verifier', async () => {
    const host = await createExampleHost();
    const account = host.startSession();
    const begun = await account.begin();
    const state = host.listeners.at(-1)?.expectedState ?? '';
    expect(await account.signOut()).toEqual({
      revocation: 'already_invalid',
      clearedLocally: true,
    });
    expect(await begun.completion).toEqual({ status: 'refused', reason: 'cancelled' });
    expect(host.pending.has(state)).toBe(false);
    expect(host.listeners.at(-1)?.closed).toBe(true);
  });

  test('a cancel that names another attempt cancels nothing', async () => {
    const host = await createExampleHost();
    const account = host.startSession();
    const begun = await account.begin();
    await account.cancel('not-an-attempt');
    expect(host.listeners.at(-1)?.closed).toBe(false);
    host.listeners.at(-1)?.deliver(host.redirect(begun.authorizationUrl));
    expect(await begun.completion).toEqual({ status: 'completed' });
  });

  test('a cancel that arrives while the sign-in is completing leaves it to finish', async () => {
    const host = await createExampleHost();
    const account = host.startSession();
    const hold = holdCodeExchange(host);
    const begun = await account.begin();
    host.listeners.at(-1)?.deliver(host.redirect(begun.authorizationUrl));
    await hold.reached;
    await account.cancel(begun.attemptId);
    // The attempt is still the one in flight, so the next start waits for it and reauthorizes.
    const next = account.begin();
    hold.release();
    expect(await begun.completion).toEqual({ status: 'completed' });
    expect(await stateOf(account)).toBe('signed-in');
    const nextBegun = await next;
    const url = new URL(nextBegun.authorizationUrl);
    expect(url.searchParams.get('client_id')).toBe('issued-client-1');
    expect(url.searchParams.get('id_token_hint')).not.toBeNull();
  });

  test('a sign-out for a pointer whose record is gone clears the pointer and reports it invalid', async () => {
    const host = await createExampleHost();
    await host.store.write('chatgpt-account', { version: 1, clientId: 'gone' }, undefined);
    const account = host.startSession();
    expect(await account.signOut()).toEqual({
      revocation: 'already_invalid',
      clearedLocally: true,
    });
    expect(await pointerOf(host)).toEqual({ ok: true, clientId: 'gone', signedOut: true });
    expect(host.transitions).toEqual([{ kind: 'signed-out', epoch: '1' }]);
  });

  test('a pointer write that conflicts twice is retried and lands on the third try', async () => {
    const host = await createExampleHost();
    const calls = conflictPointerWrites(host, 2);
    const { outcome } = await signInThrough(host, host.startSession());
    expect(outcome).toEqual({ status: 'completed' });
    expect(calls.pointer).toBe(3);
  });

  test('a pointer write that keeps conflicting is tried three times, then the credential is taken back', async () => {
    const host = await createExampleHost();
    const calls = conflictPointerWrites(host, Number.POSITIVE_INFINITY);
    const { outcome } = await signInThrough(host, host.startSession());
    expect(outcome).toEqual({ status: 'refused', reason: 'store_failed' });
    expect(calls.pointer).toBe(3);
    expect(await tokensOf(host)).toBeNull();
  });

  test('a notify hook that throws does not break the workflow', async () => {
    const host = await createExampleHost();
    const account = host.startSession({
      notify: () => {
        throw new Error('hook failed');
      },
    });
    expect(await statusOf(host, account)).toBe('completed');
    expect(await stateOf(account)).toBe('signed-in');
    expect(await account.signOut()).toEqual({ revocation: 'confirmed', clearedLocally: true });
  });

  test('after close no sign-in starts a listener or registers a verifier, and no token is read', async () => {
    const host = await createExampleHost();
    const account = host.startSession();
    await signInThrough(host, account);
    const listeners = host.listeners.length;
    await account.close();
    expect(await reasonOfRefusal(account.begin())).toBe('closed');
    expect(await reasonOfRefusal(account.accessToken())).toBe('closed');
    expect(await reasonOfRefusal(account.signOut())).toBe('closed');
    expect(host.listeners).toHaveLength(listeners);
    expect(host.pending.size).toBe(0);
  });

  // A host releases its hold on the store once `close` resolves (COR-3553).
  test('close waits for a renewal in flight to be saved', async () => {
    const host = await createExampleHost();
    const reached = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const account = host.startSession({
      fetch: async (input, init) => {
        if (typeof init?.body === 'string' && init.body.includes('=refresh_token')) {
          reached.resolve();
          await gate.promise;
        }
        return host.issuer.fetch(input, init);
      },
    });
    await signInThrough(host, account);
    const before = await tokensOf(host);
    host.clock.time += 56 * 60_000;
    const token = account.accessToken();
    await reached.promise;

    let closed = false;
    const closing = account.close().then(() => (closed = true));
    await quietFor(50);
    expect(closed).toBe(false);

    gate.resolve();
    await closing;
    expect(await tokensOf(host)).not.toEqual(before);
    await token;
  });

  test('a close that lands while a sign-in is starting discards its verifier and closes its listener', async () => {
    const host = await createExampleHost();
    const reached = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const account = host.startSession({
      listen: async (options) => {
        reached.resolve();
        await gate.promise;
        return host.listen(options);
      },
    });
    const begin = reasonOfRefusal(account.begin());
    await reached.promise;
    const closing = account.close();
    gate.resolve();
    expect(await begin).toBe('closed');
    await closing;
    expect(host.pending.size).toBe(0);
    expect(host.listeners.at(-1)?.closed).toBe(true);
  });
});

describe('the answer is the host and the store of the moment it is given', () => {
  /** Parks the next read of `key` until the test releases it; the read then sees the store as it is. */
  function parkRead(host: ExampleHost, key: string) {
    const read = host.store.read.bind(host.store);
    const reached = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let armed = false;
    host.store.read = async (name) => {
      if (name !== key || !armed) return read(name);
      armed = false;
      reached.resolve();
      await release.promise;
      return read(name);
    };
    return {
      arm: () => {
        armed = true;
      },
      reached: reached.promise,
      release: release.resolve,
    };
  }

  /** Installs another account's pointer the way a concurrent sign-in would. */
  async function installAccount(host: ExampleHost, clientId: string) {
    const stored = await host.store.read('chatgpt-account');
    await host.store.write('chatgpt-account', { version: 1, clientId }, stored?.revision);
  }

  async function signedInWithExpiredToken() {
    const host = await createExampleHost({ fetchCatalog: () => Promise.resolve('models') });
    const account = host.startSession();
    await signInThrough(host, account);
    host.clock.time += 56 * minute + 40_000;
    return { host, account };
  }

  test('a revocation during the pointer read refuses a renewal before the issuer is asked', async () => {
    const { host, account } = await signedInWithExpiredToken();
    const parked = parkRead(host, 'chatgpt-account');
    parked.arm();
    const renewal = rejectionOf(account.accessToken());
    await parked.reached;
    host.authority.revoked = true;
    parked.release();
    const refusal = await renewal;
    expect(refusal.reason).toBe('revoked');
    expect(refreshGrants(host)).toEqual([]);
    expectNoToken(host, refusal.message);
  });

  test('an epoch that moves during the pointer read refuses a renewal before the issuer is asked', async () => {
    const { host, account } = await signedInWithExpiredToken();
    const parked = parkRead(host, 'chatgpt-account');
    parked.arm();
    const renewal = rejectionOf(account.accessToken());
    await parked.reached;
    host.authority.epoch = '2';
    parked.release();
    const refusal = await renewal;
    expect(refusal.reason).toBe('epoch_changed');
    expect(refreshGrants(host)).toEqual([]);
  });

  test('a catalog read refuses when the host revokes during its pointer read', async () => {
    const { host, account } = await signedInWithExpiredToken();
    const parked = parkRead(host, 'chatgpt-account');
    parked.arm();
    const refresh = account.refreshCatalog();
    await parked.reached;
    host.authority.revoked = true;
    parked.release();
    expect(await refresh).toEqual({ ok: false, reason: 'revoked' });
  });

  test('an owner that changes during the session read exposes no saved email', async () => {
    const { host, account } = await signedInWithExpiredToken();
    const parked = parkRead(host, 'issued-client-1');
    parked.arm();
    const view = account.active();
    await parked.reached;
    host.authority.owner = 'another-owner';
    parked.release();
    expect(await view).toEqual({ state: 'unavailable', reason: 'owner_mismatch', pending: false });
  });

  test('an epoch that moves during the session read exposes no saved email', async () => {
    const { host, account } = await signedInWithExpiredToken();
    const parked = parkRead(host, 'issued-client-1');
    parked.arm();
    const view = account.active();
    await parked.reached;
    host.authority.epoch = '2';
    parked.release();
    expect(await view).toEqual({ state: 'unavailable', reason: 'epoch_changed', pending: false });
  });

  test('a failing authority lookup after the session read is reported, not hidden', async () => {
    const { host, account: signedIn } = await signedInWithExpiredToken();
    await signedIn.close();
    let reads = 0;
    const account = host.startSession({
      authority: () => {
        reads += 1;
        return reads === 1
          ? Promise.resolve({ ...host.authority })
          : Promise.reject(new Error('Bearer secret-sentinel'));
      },
    });
    expect(await account.active()).toEqual({
      state: 'unavailable',
      reason: 'authority_unavailable',
      pending: false,
    });
  });

  test('a sign-out cannot overwrite an account another sign-in installed meanwhile', async () => {
    const host = await createExampleHost();
    const account = host.startSession();
    await signInThrough(host, account);
    const write = host.store.write.bind(host.store);
    let installed = false;
    host.store.write = async (key, value, expected) => {
      if (key === 'chatgpt-account' && !installed) {
        installed = true;
        await installAccount(host, 'issued-client-2');
      }
      return write(key, value, expected);
    };
    expect(await reasonOfRefusal(account.signOut())).toBe('account_changed');
    expect(await pointerOf(host)).toEqual({
      ok: true,
      clientId: 'issued-client-2',
      signedOut: false,
    });
    expect(await tokensOf(host)).not.toBeNull();
    expect(host.transitions.map((transition) => transition.kind)).toEqual(['signed-in']);
  });

  test('a rollback cannot overwrite an account another sign-in installed meanwhile', async () => {
    const host = await createExampleHost();
    const account = host.startSession();
    const write = host.store.write.bind(host.store);
    let moved = false;
    host.store.write = async (key, value, expected) => {
      const result = await write(key, value, expected);
      if (key === 'chatgpt-account' && !moved) {
        moved = true;
        host.authority.epoch = '2';
        await installAccount(host, 'issued-client-2');
      }
      return result;
    };
    const { outcome } = await signInThrough(host, account);
    expect(outcome).toEqual({ status: 'refused', reason: 'epoch_changed' });
    expect(await pointerOf(host)).toEqual({
      ok: true,
      clientId: 'issued-client-2',
      signedOut: false,
    });
  });

  test('a sign-in that completes replaces a pointer another account wrote in the meantime', async () => {
    const host = await createExampleHost();
    const account = host.startSession();
    const write = host.store.write.bind(host.store);
    let raced = false;
    host.store.write = async (key, value, expected) => {
      if (key === 'chatgpt-account' && !raced) {
        raced = true;
        await installAccount(host, 'issued-client-9');
      }
      return write(key, value, expected);
    };
    const { outcome } = await signInThrough(host, account);
    expect(outcome).toEqual({ status: 'completed' });
    expect(await pointerOf(host)).toEqual({
      ok: true,
      clientId: 'issued-client-1',
      signedOut: false,
    });
  });

  test('callback parameters changed after delivery change neither the check nor the completion', async () => {
    const host = await createExampleHost();
    const reached = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let armed = false;
    const account = host.startSession({
      authority: async () => {
        if (armed) {
          armed = false;
          reached.resolve();
          await release.promise;
        }
        return { ...host.authority };
      },
    });
    const begun = await account.begin();
    const query = host.redirect(begun.authorizationUrl);
    armed = true;
    host.listeners.at(-1)?.deliver(query);
    await reached.promise;
    query.set('code', 'tampered-code');
    query.set('state', 'forged-state');
    release.resolve();
    expect(await begun.completion).toEqual({ status: 'completed' });
    expect(await stateOf(account)).toBe('signed-in');
  });

  test('a transient store failure while a sign-in begins stays retryable', async () => {
    const host = await createExampleHost();
    const account = host.startSession();
    const read = host.store.read.bind(host.store);
    host.store.read = (key) =>
      key === 'chatgpt-account' ? Promise.reject(new Error('disk')) : read(key);
    const refusal = await rejectionOf(account.begin());
    expect(refusal.reason).toBe('store_failed');
    expect(refusal.retryable).toBe(true);
  });

  test('a failing authority lookup after a sign-in began stays retryable', async () => {
    const host = await createExampleHost();
    let reads = 0;
    const account = host.startSession({
      authority: () => {
        reads += 1;
        return reads === 1
          ? Promise.resolve({ ...host.authority })
          : Promise.reject(new Error('down'));
      },
    });
    const refusal = await rejectionOf(account.begin());
    expect(refusal.reason).toBe('authority_unavailable');
    expect(refusal.retryable).toBe(true);
    expect(host.pending.size).toBe(0);
  });

  test('a failing authority lookup after a renewal stays retryable', async () => {
    const { host, account: signedIn } = await signedInWithExpiredToken();
    await signedIn.close();
    let reads = 0;
    const account = host.startSession({
      authority: () => {
        reads += 1;
        return reads <= 2
          ? Promise.resolve({ ...host.authority })
          : Promise.reject(new Error('down'));
      },
    });
    const refusal = await rejectionOf(account.accessToken());
    expect(refusal.reason).toBe('authority_unavailable');
    expect(refusal.retryable).toBe(true);
  });
});
