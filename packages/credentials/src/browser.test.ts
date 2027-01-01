/** The browser functions against the real routes, with the browser's own part played by a stand-in. */
import { MemoryStorage } from '@lostgradient/storage';
import { afterEach, expect, spyOn, test } from 'bun:test';

import { addPasskey, joinWithPasskey, passkeyRemoved, signInWithPasskey } from './browser.ts';
import { createWorld, meeting, ORIGIN } from './fixtures/passkey-world.test-support.ts';
import { createSoftwarePasskey } from './fixtures/software-authenticator.test-support.ts';
import { sqliteBinding } from './fixtures/sqlite-binding.test-support.ts';
import type { PasskeyRoute } from './passkeys.ts';
import { d1Database } from './sql/d1.ts';

const MOUNT = '/members/access';
const actions = (route: '/passkey' | '/passkey/join' | '/passkey/add') => ({
  optionsAction: `${MOUNT}${route}/options`,
  verifyAction: `${MOUNT}${route}/verify`,
});
const text = (buffer: BufferSource) => Buffer.from(buffer as ArrayBuffer).toString('base64url');
const bytes = (encoded: string) => new Uint8Array(Buffer.from(encoded, 'base64url')).buffer;

type Handler = (options: CredentialRequestOptions & CredentialCreationOptions) => Promise<unknown>;

const ownFetch = globalThis.fetch;
const restores: (() => void)[] = [];
afterEach(() => {
  // The last first: a case that defines a global twice kept its own first stand-in to put back.
  for (const restore of restores.splice(0).toReversed()) restore();
  // A stand-in left behind would fail the files that run after this one.
  expect(globalThis.fetch).toBe(ownFetch);
});
/** Defines a global for one case. */
function define(name: 'fetch' | 'navigator' | 'PublicKeyCredential', value: unknown) {
  const original = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  restores.push(() => {
    if (original) Object.defineProperty(globalThis, name, original);
    else Reflect.deleteProperty(globalThis, name);
  });
}

/** A credential as the browser gives it, from the JSON of the software authenticator. */
const asCredential = (json: { id: string; type: string; response: Record<string, unknown> }) => ({
  id: json.id,
  rawId: bytes(json.id),
  type: json.type,
  authenticatorAttachment: null,
  response: {
    ...Object.fromEntries(
      Object.entries(json.response)
        .filter(([, value]) => typeof value === 'string')
        .map(([name, value]) => [name, bytes(value as string)]),
    ),
    getTransports: () => json.response['transports'],
  },
});

/** A page on the application with one passkey in reach. `create` and `get` can be replaced. */
async function openPage(conditional = true) {
  const world = await createWorld(async () => ({
    database: d1Database(sqliteBinding()),
    storage: new MemoryStorage(),
  }));
  const browser = world.browser();
  const passkey = await createSoftwarePasskey();
  const place = { origin: ORIGIN, relyingPartyId: 'app.example' };
  const sent: string[] = [];
  const page = {
    world,
    browser,
    passkey,
    sent,
    /** Runs before each request is handled. */
    onRequest: undefined as ((route: string) => Promise<void> | void) | undefined,
    create: (async ({ publicKey }) =>
      asCredential(
        await passkey.register(
          { ...place, challenge: text(publicKey!.challenge) },
          text((publicKey as PublicKeyCredentialCreationOptions).user.id),
        ),
      )) as Handler,
    get: (async ({ publicKey }) =>
      asCredential(
        await passkey.sign({ ...place, challenge: text(publicKey!.challenge) }),
      )) as Handler,
  };
  define('navigator', {
    credentials: {
      create: (options: Parameters<Handler>[0]) => page.create(options),
      get: (options: Parameters<Handler>[0]) => page.get(options),
    },
  });
  define('PublicKeyCredential', { isConditionalMediationAvailable: async () => conditional });
  define(
    'fetch',
    async (address: string, options: { body: string; signal: AbortSignal | null }) => {
      options.signal?.throwIfAborted();
      const route = address.slice(MOUNT.length) as PasskeyRoute;
      sent.push(route);
      await page.onRequest?.(route);
      options.signal?.throwIfAborted();
      const answer = await browser.post(route, JSON.parse(options.body) as object);
      return Response.json(answer.body, { status: answer.status });
    },
  );
  return page;
}
type Page = Awaited<ReturnType<typeof openPage>>;
const join = async (page: Page) =>
  joinWithPasskey({ ...actions('/passkey/join'), inviteCode: await page.world.invite() });

/** Waits like a browser that nobody answers, until its signal ends. */
const waiting: Handler = ({ signal }) =>
  new Promise((_resolve, reject) => {
    signal!.throwIfAborted();
    signal!.addEventListener('abort', () => reject(signal!.reason as Error));
  });
const denied: Handler = () => Promise.reject(new DOMException('closed', 'NotAllowedError'));

test('AC14: joins, signs in, confirms and adds through the addresses it is given', async () => {
  const page = await openPage();
  expect(await join(page)).toEqual({
    status: 'ok',
    recoveryCode: expect.stringMatching(/^\w{4}(-\w{4}){3}$/),
  });
  expect(await signInWithPasskey(actions('/passkey'))).toEqual({ status: 'ok' });
  expect(await signInWithPasskey({ ...actions('/passkey'), purpose: 'confirm' })).toEqual({
    status: 'ok',
  });
  const second = await createSoftwarePasskey();
  page.create = async ({ publicKey }) => {
    const options = publicKey as PublicKeyCredentialCreationOptions;
    expect(options.excludeCredentials!.map(({ id }) => text(id))).toEqual([page.passkey.id]);
    const challenge = text(options.challenge);
    return asCredential(
      await second.register(
        { challenge, origin: ORIGIN, relyingPartyId: 'app.example' },
        text(options.user.id),
      ),
    );
  };
  expect(await addPasskey(actions('/passkey/add'))).toEqual({ status: 'ok' });
});

test("AC14: a refusal gives the server's error name, before any prompt when it can", async () => {
  const page = await openPage();
  expect(await signInWithPasskey(actions('/passkey'))).toEqual({ error: 'passkey-failed' });
  page.create = () => Promise.reject(new Error('prompted'));
  expect(await joinWithPasskey({ ...actions('/passkey/join'), inviteCode: 'wrong' })).toEqual({
    error: 'invalid-code',
  });
  expect(await addPasskey(actions('/passkey/add'))).toEqual({ error: 'recent-sign-in-required' });
});

test('AC14: a device that already holds a passkey of the person says so', async () => {
  const page = await openPage();
  await join(page);
  page.create = () => Promise.reject(new DOMException('held', 'InvalidStateError'));
  expect(await addPasskey(actions('/passkey/add'))).toEqual({ error: 'passkey-failed' });
});

test('AC14: a cancelled prompt sends nothing and is not shown again', async () => {
  const page = await openPage();
  await join(page);
  page.sent.length = 0;
  page.get = denied;
  for (const autofill of [false, true])
    expect(await signInWithPasskey({ ...actions('/passkey'), autofill })).toEqual({
      status: 'cancelled',
    });
  expect(page.sent).toEqual(['/passkey/options', '/passkey/options']);
});

test('AC14: autofill waits in the background and gives way to the button', async () => {
  const page = await openPage();
  await join(page);
  const usual = page.get;
  const asked = Promise.withResolvers<unknown>();
  page.get = (options) => {
    asked.resolve(options.mediation);
    return waiting(options);
  };
  const offered = signInWithPasskey({ ...actions('/passkey'), autofill: true });
  expect(await asked.promise).toBe('conditional');
  page.get = usual;
  expect(await signInWithPasskey(actions('/passkey'))).toEqual({ status: 'ok' });
  expect(await offered).toEqual({ status: 'cancelled' });
});

test('AC14: autofill asks for new options before the old ones expire', async () => {
  const page = await openPage();
  await join(page);
  const usual = page.get;
  const refresh = new AbortController();
  const timers = spyOn(AbortSignal, 'timeout').mockImplementation(() => refresh.signal);
  restores.push(() => timers.mockRestore());
  page.sent.length = 0;
  page.get = (options) => {
    page.get = usual;
    const stopped = waiting(options);
    timers.mockImplementation(() => new AbortController().signal);
    refresh.abort(new DOMException('late', 'TimeoutError'));
    return stopped;
  };
  expect(await signInWithPasskey({ ...actions('/passkey'), autofill: true })).toEqual({
    status: 'ok',
  });
  expect(timers.mock.calls).toEqual([[240_000], [240_000]]);
  expect(page.sent).toEqual(['/passkey/options', '/passkey/options', '/passkey/verify']);
});

test('AC14: autofill in a browser without it asks the server nothing', async () => {
  const page = await openPage(false);
  const result = await signInWithPasskey({ ...actions('/passkey'), autofill: true });
  expect(result).toEqual({ status: 'cancelled' });
  expect(page.sent).toEqual([]);
});

test('AC14: a slow autofill check does not end the button that was pressed meanwhile', async () => {
  const page = await openPage();
  await join(page);
  const check = Promise.withResolvers<boolean>();
  define('PublicKeyCredential', { isConditionalMediationAvailable: () => check.promise });
  const offered = signInWithPasskey({ ...actions('/passkey'), autofill: true });
  const pressed = signInWithPasskey(actions('/passkey'));
  check.resolve(true);
  expect(await pressed).toEqual({ status: 'ok' });
  expect(await offered).toEqual({ status: 'cancelled' });
});

test("AC14: the caller's signal ends an attempt, whatever its reason", async () => {
  const page = await openPage();
  await join(page);
  page.get = waiting;
  const ending = new AbortController();
  const attempt = signInWithPasskey({ ...actions('/passkey'), signal: ending.signal });
  ending.abort(new Error('the page changed'));
  expect(await attempt).toEqual({ status: 'cancelled' });
});

test('AC5: a join ended after the passkey was sent still hands over the recovery code', async () => {
  const page = await openPage();
  const arrive = meeting(2);
  page.onRequest = (route) => (route === '/passkey/join/verify' ? arrive() : undefined);
  const ending = new AbortController();
  const joining = joinWithPasskey({
    ...actions('/passkey/join'),
    inviteCode: await page.world.invite(),
    signal: ending.signal,
  });
  const usual = page.create;
  page.create = async (options) => {
    const credential = await usual(options);
    queueMicrotask(() => {
      ending.abort();
      void arrive();
    });
    return credential;
  };
  expect(await joining).toMatchObject({ status: 'ok', recoveryCode: expect.any(String) });
});

test('a server that cannot be reached is an error, not a cancelled prompt', async () => {
  await openPage();
  define('fetch', () => Promise.reject(new TypeError('Failed to fetch')));
  const failure = await signInWithPasskey(actions('/passkey')).catch((error: unknown) => error);
  expect(failure).toEqual(new TypeError('Failed to fetch'));
});

test('AC14: passkeyRemoved tells a browser that can be told, and no other', async () => {
  const removed = { relyingPartyId: 'app.example', id: 'AQID' };
  const told: object[] = [];
  define('PublicKeyCredential', {
    signalUnknownCredential: async (options: object) => void told.push(options),
  });
  await passkeyRemoved(removed);
  expect(told).toEqual([{ rpId: 'app.example', credentialId: 'AQID' }]);
  define('PublicKeyCredential', {});
  await passkeyRemoved(removed);
  define('PublicKeyCredential', undefined);
  await passkeyRemoved(removed);
  expect(told).toHaveLength(1);
});

test('AC14: passkeyRemoved never throws, whatever the browser does', async () => {
  const removed = { relyingPartyId: 'app.example', id: 'AQID' };
  const refusals = [
    async () => Promise.reject(new DOMException('no', 'SecurityError')),
    () => {
      throw new TypeError('no');
    },
  ];
  for (const signalUnknownCredential of refusals) {
    define('PublicKeyCredential', { signalUnknownCredential });
    expect(await passkeyRemoved(removed)).toBeUndefined();
  }
});
