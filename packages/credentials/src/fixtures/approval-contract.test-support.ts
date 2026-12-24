/**
 * An MCP approval against a session that ends around the second look, run over both stores for the
 * browser and the device flow. The issuer's own OAuth storage is memory in every run.
 */
import { beforeEach, describe, expect, test } from 'bun:test';

import { hostedOAuth, OAuthStore } from '@lostgradient/mcp/oauth';
import { MemoryStorage } from '@lostgradient/storage';

import type { IssuedSession, Sessions } from '../sessions.ts';
import { contractClock, type StoreUnderTest } from './session-contract.test-support.ts';

type Api = typeof import('../sessions.ts');

const origin = 'https://app.test';
const redirect = 'https://client.test/callback';
const verifier = 'a'.repeat(43);
const deviceGrant = 'urn:ietf:params:oauth:grant-type:device_code';
const day = 24 * 60 * 60_000;

async function challenge(): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return btoa(String.fromCharCode(...new Uint8Array(hash)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
}

/** What happens around the issuer's second look at the session. */
interface Hooks {
  before?: () => Promise<unknown>;
  after?: () => Promise<unknown>;
}

function setUp(sessions: Sessions, hooks: Hooks) {
  const storage = new MemoryStorage();
  const identityOf = async (request: Request) => {
    const session = await sessions.issuerSession(request);
    if (!session) return null;
    return {
      ...session,
      async stillSignedIn() {
        await hooks.before?.();
        const live = await session.stillSignedIn();
        await hooks.after?.();
        return live;
      },
    };
  };
  const issuer = hostedOAuth({
    issuer: origin,
    resource: `${origin}/mcp`,
    scopes: ['read'],
    startingScopes: ['read'],
    scopeDescriptions: { read: 'Read' },
    store: new OAuthStore(storage),
    deviceAuthorization: { verificationUri: `${origin}/device`, permittedScopes: ['read'] },
    identity: {
      session: identityOf,
      signIn: async () => new Response(null, { status: 401 }),
      principalForGrant: async () => ({ delegableScopes: ['read'] }),
    },
  });
  const post = (path: string, fields: Record<string, string>, cookie?: string) =>
    issuer.handle(
      new Request(`${origin}${path}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          ...(cookie === undefined ? {} : { cookie }),
        },
        body: new URLSearchParams(fields),
      }),
    );
  const register = async () => {
    const response = await issuer.handle(
      new Request(`${origin}/oauth/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          client_name: 'Connector',
          redirect_uris: [redirect],
          grant_types: ['authorization_code', 'refresh_token', deviceGrant],
          token_endpoint_auth_method: 'none',
        }),
      }),
    );
    const registered = (await response.json()) as { client_id: string };
    return registered.client_id;
  };
  const grants = async () => {
    const found = await Array.fromAsync(storage.scan('oauth:grant:'));
    return found.map(
      ([, bytes]) => JSON.parse(new TextDecoder().decode(bytes)) as { active: boolean },
    );
  };
  return { issuer, post, register, grants, identityOf };
}

/** One approval in progress: `approve` decides it and `redeem` asks for tokens. */
interface Approval {
  approve(): Promise<boolean>;
  redeem(): Promise<number>;
  grants(): Promise<{ active: boolean }[]>;
}

async function browserApproval(
  sessions: Sessions,
  hooks: Hooks,
  signedIn: IssuedSession,
): Promise<Approval> {
  const { issuer, post, register, grants } = setUp(sessions, hooks);
  const cookie = signedIn.setCookie.split(';', 1)[0]!;
  const client = await register();
  const parameters = new URLSearchParams({
    client_id: client,
    redirect_uri: redirect,
    response_type: 'code',
    code_challenge: await challenge(),
    code_challenge_method: 'S256',
    resource: `${origin}/mcp`,
    scope: 'read',
  });
  const page = await issuer.handle(
    new Request(`${origin}/oauth/authorize?${parameters}`, { headers: { cookie } }),
  );
  const html = await page.text();
  const field = (name: string) => new RegExp(`name="${name}" value="([^"]+)"`).exec(html)![1]!;
  const form = { transaction: field('transaction'), csrf: field('csrf'), client_id: client };
  let code = '';
  return {
    grants,
    async approve() {
      const response = await post('/oauth/authorize', { ...form, decision: 'approve' }, cookie);
      if (response.status >= 500) throw new Error('The approval failed');
      if (response.status !== 302) return false;
      code = new URL(response.headers.get('location')!).searchParams.get('code')!;
      return true;
    },
    async redeem() {
      const response = await post('/oauth/token', {
        grant_type: 'authorization_code',
        client_id: client,
        code,
        redirect_uri: redirect,
        code_verifier: verifier,
        resource: `${origin}/mcp`,
      });
      return response.status;
    },
  };
}

async function deviceApproval(
  sessions: Sessions,
  hooks: Hooks,
  signedIn: IssuedSession,
): Promise<Approval> {
  const { issuer, post, register, grants, identityOf } = setUp(sessions, hooks);
  const client = await register();
  const response = await post('/oauth/device_authorization', { client_id: client });
  const started = (await response.json()) as { device_code: string; user_code: string };
  // The application's page reads the identity, then the person presses approve.
  const identity = (await identityOf(
    new Request(origin, { headers: { cookie: signedIn.setCookie.split(';', 1)[0]! } }),
  ))!;
  return {
    grants,
    async approve() {
      return (await issuer.approveDeviceCode(started.user_code, identity)) === 'approved';
    },
    async redeem() {
      const poll = await post('/oauth/token', {
        grant_type: deviceGrant,
        client_id: client,
        device_code: started.device_code,
      });
      return poll.status;
    },
  };
}

/** Cases for both approval flows over one session store. */
export function describeApprovalContract(
  api: Api,
  storeName: string,
  open: () => Promise<StoreUnderTest>,
): void {
  for (const [flow, begin] of [
    ['browser', browserApproval],
    ['device', deviceApproval],
  ] as const)
    describe(`a ${flow} approval over ${storeName}`, () => {
      let under: StoreUnderTest;
      let sessions: Sessions;
      let person: string;
      let signedIn: IssuedSession;
      let hooks: Hooks;

      beforeEach(async () => {
        contractClock.reset();
        under = await open();
        person = `approval-${crypto.randomUUID()}`;
        sessions = api.createSessions({
          publicOrigin: origin,
          cookieName: 'app',
          store: under.store,
          now: contractClock.now,
        });
        signedIn = await sessions.start(person, 'passkey');
        hooks = {};
      });

      const end = () => sessions.end(person, signedIn.session.id);

      test('by a live session is redeemed', async () => {
        const approval = await begin(sessions, hooks, signedIn);
        expect(await approval.approve()).toBe(true);
        expect(await approval.redeem()).toBe(200);
      });

      test('by a session already ended grants nothing', async () => {
        const approval = await begin(sessions, hooks, signedIn);
        await end();
        expect(await approval.approve()).toBe(false);
        expect(await approval.grants()).toEqual([]);
        expect(await approval.redeem()).toBe(400);
      });

      for (const [ending, run] of [
        ['end', () => end()],
        ['endOthers', () => sessions.endOthers(person, 'none')],
        ['endAll', () => sessions.endAll(person)],
        [
          'expiry',
          async () => {
            contractClock.advance(31 * day);
          },
        ],
      ] as const)
        test(`with ${ending} before the second look grants nothing`, async () => {
          const approval = await begin(sessions, hooks, signedIn);
          hooks.before = run;
          expect(await approval.approve()).toBe(false);
          expect(await approval.grants()).toEqual([]);
          expect(await approval.redeem()).toBe(400);
        });

      test('stands when the session ends after the second look', async () => {
        const approval = await begin(sessions, hooks, signedIn);
        hooks.after = end;
        expect(await approval.approve()).toBe(true);
        expect(await approval.redeem()).toBe(200);
      });

      test('grants nothing when the second look cannot read', async () => {
        const approval = await begin(sessions, hooks, signedIn);
        hooks.before = async () => under.faults.failReads();
        expect(
          await approval.approve().then(
            () => 'resolved',
            () => 'rejected',
          ),
        ).toBe('rejected');
        expect(await approval.grants()).toEqual([]);
      });

      test('goes on through a new session, a renewal and a proof', async () => {
        const approval = await begin(sessions, hooks, signedIn);
        hooks.before = async () => {
          await sessions.start(person, 'passkey');
          contractClock.advance(2 * 60 * 60_000);
          const request = new Request(origin, {
            headers: { cookie: signedIn.setCookie.split(';', 1)[0]! },
          });
          await sessions.lookup(request);
          await sessions.proveAgain(request, person, 'passkey');
        };
        expect(await approval.approve()).toBe(true);
        expect(await approval.redeem()).toBe(200);
      });
    });
}
