import { MemoryStorage } from '@lostgradient/storage';
import { describe, expect, expectTypeOf, spyOn, test } from 'bun:test';
import * as client from 'openid-client';
import * as browserSignIn from './browser-sign-in.ts';
import {
  accessToken,
  githubOrigin,
  githubSetup,
  rejected,
  type GithubFault,
} from './fixtures/github-sign-in.test-support.ts';
import { oauth2Service, openIdService } from './fixtures/sign-in-services.test-support.ts';
import { providerImplementation } from './provider-implementation.ts';
import {
  github,
  GITHUB_ISSUER,
  google,
  GOOGLE_ISSUER,
  normalizeEmail,
  oauth2,
  oidc,
  type GithubContact,
  type GithubEmail,
  type GithubOptions,
  type GoogleOptions,
  type Identity,
  type Oauth2Options,
  type OidcOptions,
  type Provider,
  type Upstream,
} from './providers.ts';

const origin = 'https://app.test';
const credentials = { clientId: 'application', clientSecret: 'secret' };
const issuer = 'https://identity.test';
const service = 'https://service.test';

type Authorize = (authorization: URL) => string;

/** What the provider verified, before `createBrowserSignIn` maps it. */
async function verify(
  provider: Provider,
  authorize: Authorize,
  parameters: Record<string, string> = {},
) {
  const attempt = {
    state: client.randomState(),
    nonce: client.randomNonce(),
    verifier: client.randomPKCECodeVerifier(),
  };
  const callback = new URL('/auth/callback', origin);
  const implementation = provider[providerImplementation];
  const authorization = await implementation.authorizationUrl(attempt, callback.href);
  callback.search = new URLSearchParams({
    code: authorize(authorization),
    state: attempt.state,
    ...parameters,
  }).toString();
  return { authorization, ...(await implementation.identify(callback, attempt)) };
}

/** One sign-in through `createBrowserSignIn`, and the accounts it asked the application about. */
async function signIn(
  provider: Provider,
  authorize: Authorize,
  parameters: Record<string, string> = {},
) {
  using storage = new MemoryStorage();
  const accounts: { issuer: string; subject: string }[] = [];
  const browser = browserSignIn.createBrowserSignIn({
    publicOrigin: origin,
    storage,
    workspaceId: 'workspace',
    cookieName: 'session',
    provider,
    resolveAccount: async (account) => {
      accounts.push(account);
      return 'person';
    },
    resolveMembership: async ({ workspaceId }) => ({ workspaceId }),
  });
  const started = await browser.fetch(new Request(`${origin}/auth/sign-in?returnTo=/next`));
  const authorization = new URL(started.headers.get('location')!);
  const callback = new URL('/auth/callback', origin);
  callback.search = new URLSearchParams({
    code: authorize(authorization),
    state: authorization.searchParams.get('state')!,
    ...parameters,
  }).toString();
  const finished = await browser.fetch(
    new Request(callback, { headers: { cookie: started.headers.getSetCookie()[0].split(';')[0] } }),
  );
  return { authorization, status: finished.status, accounts };
}

/** The sign-in ends in the generic 400, and the application is never asked about an account. */
async function refuses(
  provider: Provider,
  authorize: Authorize,
  parameters: Record<string, string> = {},
) {
  const { status, accounts } = await signIn(provider, authorize, parameters);
  expect({ status, accounts }).toEqual({ status: 400, accounts: [] });
}

/** What the sign-in was refused with, or `undefined` when it went through. */
const failure = (provider: Provider, authorize: Authorize): Promise<unknown> =>
  verify(provider, authorize).then(
    () => undefined,
    (error: unknown) => error,
  );

function googleWith(claims: Record<string, unknown> = {}, metadata: Record<string, unknown> = {}) {
  const { fetch, authorize, requests } = openIdService(GOOGLE_ISSUER, claims, metadata);
  return { provider: google({ ...credentials, fetch }), authorize, requests };
}

function oidcWith(claims: Record<string, unknown> = {}, options: Partial<OidcOptions> = {}) {
  const { fetch, authorize, requests } = openIdService(options.issuer ?? issuer, claims);
  return { provider: oidc({ issuer, ...credentials, fetch, ...options }), authorize, requests };
}

function oauth2With(options: Partial<Oauth2Options> = {}) {
  const { fetch, authorize, requests } = oauth2Service(service);
  const provider = oauth2({
    issuer: service,
    authorizationEndpoint: `${service}/authorize`,
    tokenEndpoint: `${service}/token`,
    ...credentials,
    label: 'Service',
    accountId: async () => 'account-1',
    fetch,
    ...options,
  });
  return { provider, authorize, requests };
}

const mail = { email: ' Ada.Lovelace+Notes@Example.TEST ', email_verified: true };
const address = 'ada.lovelace+notes@example.test';

describe('AC1: the entry', () => {
  test('exports these values, and createBrowserSignIn none of them', async () => {
    const entry: object = await import('@lostgradient/credentials/providers');
    expect(Object.keys(entry).toSorted()).toEqual([
      'GITHUB_ISSUER',
      'GOOGLE_ISSUER',
      'github',
      'google',
      'normalizeEmail',
      'oauth2',
      'oidc',
    ]);
    expect(Object.keys(browserSignIn)).toEqual(['createBrowserSignIn']);
  });

  test('exports these types', () => {
    type Registration = 'clientId' | 'clientSecret' | 'label' | 'fetch';
    expectTypeOf<keyof GoogleOptions>().toEqualTypeOf<Registration>();
    expectTypeOf<keyof GithubOptions>().toEqualTypeOf<Registration | 'email'>();
    expectTypeOf<keyof OidcOptions>().toEqualTypeOf<
      Registration | 'issuer' | 'trustEmail' | 'upstream'
    >();
    expectTypeOf<keyof Upstream>().toEqualTypeOf<'issuers' | 'read'>();
    expectTypeOf<keyof Oauth2Options>().toEqualTypeOf<
      | Registration
      | 'issuer'
      | 'callbackIssuer'
      | 'authorizationEndpoint'
      | 'tokenEndpoint'
      | 'clientAuthentication'
      | 'scopes'
      | 'accountId'
    >();
    expectTypeOf<Identity>().toEqualTypeOf<{
      provider: string;
      accountId: string;
      email?: string;
      emailVerified: boolean;
    }>();
    expectTypeOf<GithubContact>().toEqualTypeOf<{ login?: string; email?: GithubEmail }>();
    // No property of a provider can be read or written by name.
    expectTypeOf<Extract<keyof Provider, string>>().toBeNever();
  });
});

describe('AC2: createBrowserSignIn signs a person in with each provider', () => {
  for (const [name, { provider, authorize }, account] of [
    ['google()', googleWith(), { issuer: 'https://accounts.google.com', subject: 'person' }],
    ['oidc()', oidcWith(), { issuer, subject: 'person' }],
    ['oauth2()', oauth2With(), { issuer: service, subject: 'account-1' }],
  ] as const) {
    test(name, async () => {
      const { authorization, status, accounts } = await signIn(provider, authorize);
      expect(status).toBe(303);
      expect(accounts).toStrictEqual([account]);
      expect(authorization.searchParams.get('code_challenge_method')).toBe('S256');
      expect(authorization.searchParams.has('nonce')).toBe(name !== 'oauth2()');
    });
  }

  test('github()', async () => {
    const accounts: { issuer: string; subject: string }[] = [];
    const { start, finish } = githubSetup({
      resolveAccount: async (account) => {
        accounts.push(account);
        return 'person';
      },
    });
    const attempt = await start();
    const response = await finish(attempt);
    expect(response.status).toBe(303);
    expect(accounts).toStrictEqual([{ issuer: 'https://github.com', subject: '4242' }]);
    expect(attempt.authorization.searchParams.get('code_challenge_method')).toBe('S256');
    expect(attempt.authorization.searchParams.has('nonce')).toBe(false);
  });

  for (const [name, { provider, authorize }] of [
    ['google()', googleWith({ nonce: 'another' })],
    ['oidc()', oidcWith({ nonce: 'another' })],
  ] as const) {
    test(`${name} refuses a token with another nonce`, () => refuses(provider, authorize));
  }
});

describe('AC3: normalizeEmail', () => {
  const name = 'a'.repeat(242);
  for (const [what, text, expected] of [
    ['trims', '  ada@example.com\n', 'ada@example.com'],
    ['lower-cases', 'Ada@Example.COM', 'ada@example.com'],
    ['keeps dots and plus tags', 'a.d.a+notes@example.com', 'a.d.a+notes@example.com'],
    ['accepts 254 characters', `${name}@example.com`, `${name}@example.com`],
    ['refuses 255 characters', `a${name}@example.com`, null],
    ['counts the length after trimming', `  ${name}@example.com  `, `${name}@example.com`],
    ['refuses a text without @', 'example.com', null],
    ['refuses a second @', 'ada@home@example.com', null],
    ['refuses an address without a name', '@example.com', null],
    ['refuses an address without a domain', 'name@', null],
    ['refuses a space inside', 'ada lovelace@example.com', null],
    ['refuses a control character inside', 'ada\u0000@example.com', null],
    ['trims every ASCII space', '\t\n\v\f\r ada@example.com \r\f\v\n\t', 'ada@example.com'],
    ['refuses a no-break space at the start', '\u00a0ada@example.com', null],
    ['refuses a no-break space at the end', 'ada@example.com\u00a0', null],
    ['refuses a byte order mark', '\ufeffada@example.com', null],
    ['keeps a Kelvin sign', '\u212aate@example.com', '\u212aate@example.com'],
    ['keeps a capital letter outside ASCII', '\u00c9va@Example.com', '\u00c9va@example.com'],
    ['keeps a small letter outside ASCII', '\u00e9va@Example.com', '\u00e9va@example.com'],
    ['refuses a text that is not well formed', '\ud800@example.com', null],
  ] as const) {
    test(what, () => expect(normalizeEmail(text)).toBe(expected));
  }
});

describe('AC4: an address needs a trusted provider and email_verified', () => {
  const noAddress = { provider: issuer, accountId: 'person', emailVerified: false };
  const googleNoAddress = { ...noAddress, provider: GOOGLE_ISSUER };

  for (const [name, { provider, authorize }, scope, identity] of [
    [
      'google() with true',
      googleWith(mail),
      'openid email',
      { ...googleNoAddress, email: address, emailVerified: true },
    ],
    [
      'google() with false',
      googleWith({ ...mail, email_verified: false }),
      'openid email',
      googleNoAddress,
    ],
    [
      'google() with the text "true"',
      googleWith({ ...mail, email_verified: 'true' }),
      'openid email',
      googleNoAddress,
    ],
    [
      'google() without the claim',
      googleWith({ email: mail.email }),
      'openid email',
      googleNoAddress,
    ],
    [
      'google() with a verified text that is no address',
      googleWith({ ...mail, email: 'ada' }),
      'openid email',
      googleNoAddress,
    ],
    [
      'google() with an address that is not a text',
      googleWith({ ...mail, email: 42 }),
      'openid email',
      googleNoAddress,
    ],
    ['oidc() without trustEmail', oidcWith(mail), 'openid', noAddress],
    [
      'oidc() with trustEmail set to a text',
      oidcWith(mail, { trustEmail: 'false' as never }),
      'openid',
      noAddress,
    ],
    [
      'oidc() with trustEmail',
      oidcWith(mail, { trustEmail: true }),
      'openid email',
      { ...noAddress, email: address, emailVerified: true },
    ],
  ] as const) {
    test(name, async () => {
      const verified = await verify(provider, authorize);
      expect(verified.authorization.searchParams.get('scope')).toBe(scope);
      expect(verified.identity).toStrictEqual(identity);
      expect(verified.contact).toBeUndefined();
    });
  }
});

/** A `github()` whose person has a verified address. */
function githubWithAddress(options: Partial<GithubOptions> = {}) {
  const fetch: client.CustomFetch = async (url) => {
    if (url === 'https://github.com/login/oauth/access_token')
      return Response.json({ access_token: 'token', token_type: 'bearer', scope: 'user:email' });
    return Response.json(
      url === 'https://api.github.com/user'
        ? { id: 4242, login: 'octocat', email: address }
        : [{ email: address, primary: true, verified: true }],
    );
  };
  return { provider: github({ ...credentials, fetch, ...options }), authorize: () => 'code' };
}

describe('AC5: github() and oauth2() give no address', () => {
  const githubIdentity = { provider: GITHUB_ISSUER, accountId: '4242', emailVerified: false };
  for (const email of [false, true]) {
    test(`github({ email: ${email} })`, async () => {
      const { provider, authorize } = githubWithAddress({ email });
      const { identity, contact } = await verify(provider, authorize);
      expect(identity).toStrictEqual(githubIdentity);
      expect(contact?.email).toEqual(email ? { status: 'verified', address } : undefined);
    });
  }

  test('oauth2()', async () => {
    const { provider, authorize } = oauth2With({ scopes: ['email'] });
    const { authorization, ...verified } = await verify(provider, authorize);
    expect(authorization.searchParams.get('scope')).toBe('email');
    expect(verified).toStrictEqual({
      identity: { provider: service, accountId: 'account-1', emailVerified: false },
    });
  });
});

describe('AC6: the issuers', () => {
  test('are these two', () => {
    expect(GOOGLE_ISSUER).toBe('https://accounts.google.com');
    expect(GITHUB_ISSUER).toBe('https://github.com');
  });

  test('google() reports GOOGLE_ISSUER', async () => {
    const { provider, authorize } = googleWith();
    const { identity } = await verify(provider, authorize);
    expect(identity.provider).toBe('https://accounts.google.com');
  });

  for (const [iss, metadata] of [
    ['accounts.google.com', {}],
    ['accounts.google.com', { issuer: 'accounts.google.com' }],
    ['https://accounts.google.com/', { issuer: 'https://accounts.google.com/' }],
  ] as const) {
    test(`google() refuses a token from ${iss}, discovered as ${JSON.stringify(metadata)}`, async () => {
      const { provider, authorize } = googleWith({ iss }, metadata);
      // A discovery document that names no address at all already fails the start of the sign-in.
      const verified = await verify(provider, authorize).catch((error: unknown) => error);
      expect(verified).toBeInstanceOf(Error);
    });
  }
});

describe('AC7: oauth2()', () => {
  test("signs in with accountId's id, which it reads through the provider's fetch", async () => {
    const { provider, authorize, requests } = oauth2With({
      accountId: async ({ accessToken: token, fetch }) => {
        const response = await fetch(new URL(`${service}/account`), {
          headers: { authorization: `Bearer ${token}` },
        });
        return ((await response.json()) as { id: string }).id;
      },
    });
    const { status, accounts } = await signIn(provider, authorize);
    expect(status).toBe(303);
    expect(accounts).toEqual([{ issuer: service, subject: 'account-1' }]);
    expect(requests.map(({ method, url }) => `${method} ${url}`)).toEqual([
      `POST ${service}/token`,
      `GET ${service}/account`,
    ]);
    expect(requests[1].headers['authorization']).toBe('Bearer oauth2-access-token');
  });

  test('gives accountId the global fetch when the provider has none', async () => {
    const memory = oauth2Service(service);
    const global = spyOn(globalThis, 'fetch').mockImplementation(((url: string, init) =>
      memory.fetch(url, {
        ...init,
        headers: init?.headers ?? {},
      } as client.CustomFetchOptions)) as typeof fetch);
    try {
      const provider = oauth2({
        issuer: service,
        authorizationEndpoint: `${service}/authorize`,
        tokenEndpoint: `${service}/token`,
        ...credentials,
        label: 'Service',
        accountId: async ({ accessToken: token, fetch }) => {
          const response = await fetch(`${service}/account`, {
            headers: { authorization: `Bearer ${token}` },
          });
          return ((await response.json()) as { id: string }).id;
        },
      });
      const { identity } = await verify(provider, memory.authorize);
      expect(identity.accountId).toBe('account-1');
      expect(memory.requests).toHaveLength(2);
    } finally {
      global.mockRestore();
    }
  });

  test('keeps an id exactly as accountId returns it', async () => {
    const id = ' \u212aAccount ';
    const { provider, authorize } = oauth2With({ accountId: async () => id });
    const { identity } = await verify(provider, authorize);
    expect(identity.accountId).toBe(id);
  });

  for (const [asked, sent] of [
    [undefined, 'manual'],
    ['follow', 'follow'],
  ] as const) {
    test(`sends accountId's request with redirect ${sent} when it asks for ${asked}`, async () => {
      const accountId: Oauth2Options['accountId'] = async ({ fetch }) => {
        await fetch(`${service}/account`, asked === undefined ? undefined : { redirect: asked });
        return 'account-1';
      };
      const { provider, authorize, requests } = oauth2With({ accountId });
      await verify(provider, authorize);
      expect(requests.at(-1)?.redirect).toBe(sent);

      const redirects: unknown[] = [];
      const global = spyOn(globalThis, 'fetch').mockImplementation((async (_url, init) => {
        redirects.push(init?.redirect);
        return Response.json({ access_token: 'token', token_type: 'bearer' });
      }) as typeof fetch);
      try {
        const plain = oauth2({
          issuer: service,
          authorizationEndpoint: `${service}/authorize`,
          tokenEndpoint: `${service}/token`,
          ...credentials,
          label: 'Service',
          accountId,
        });
        await verify(plain, () => 'code');
        expect(redirects).toEqual(['manual', sent]);
      } finally {
        global.mockRestore();
      }
    });
  }

  test('accepts an id of 255 characters', async () => {
    const id = 'a'.repeat(255);
    const { provider, authorize } = oauth2With({ accountId: async () => id });
    const { accounts } = await signIn(provider, authorize);
    expect(accounts).toEqual([{ issuer: service, subject: id }]);
  });

  for (const [what, accountId] of [
    ['an empty id', async () => ''],
    ['an id that is not a string', async () => 42 as never],
    ['an id of 256 characters', async () => 'a'.repeat(256)],
    ['an id of white space', async () => ' \t\u00a0'],
    ['an id that is not well formed', async () => 'account-\ud800'],
    ['an accountId that throws', () => Promise.reject(new Error('unknown account'))],
  ] as const) {
    test(`refuses ${what}`, async () => {
      const { provider, authorize } = oauth2With({ accountId });
      await refuses(provider, authorize);
    });
  }

  for (const [callbackIssuer, expected] of [
    [undefined, service],
    [`${service}/oauth`, `${service}/oauth`],
  ] as const) {
    test(`takes the callback's iss as ${expected} or not at all`, async () => {
      const options = callbackIssuer === undefined ? {} : { callbackIssuer };
      const { provider, authorize, requests } = oauth2With(options);
      for (const parameters of [{}, { iss: expected }] as Record<string, string>[]) {
        const { status, accounts } = await signIn(provider, authorize, parameters);
        expect(status).toBe(303);
        expect(accounts).toEqual([{ issuer: service, subject: 'account-1' }]);
      }
      const sent = requests.length;
      await refuses(provider, authorize, { iss: 'https://other.test' });
      if (callbackIssuer !== undefined) await refuses(provider, authorize, { iss: service });
      expect(requests).toHaveLength(sent);
    });
  }

  test('needs an issuer', () => {
    expect(() => oauth2With({ issuer: '' })).toThrow(TypeError);
  });
});

/** The claims a service sends for a person who came through another issuer. */
const original = { original_issuer: GOOGLE_ISSUER, original_id: 'person' };
const readOriginal: Upstream['read'] = (claims) => ({
  issuer: claims['original_issuer'],
  accountId: claims['original_id'],
});

describe('AC8: oidc() without upstream', () => {
  test('ignores a claim that names another issuer', async () => {
    const { provider, authorize } = oidcWith({ ...original, sub: 'own' });
    const { identity } = await verify(provider, authorize);
    expect(identity).toStrictEqual({ provider: issuer, accountId: 'own', emailVerified: false });
  });

  test("takes the issuer's address, not its discovery document's", () => {
    for (const path of ['openid-configuration', 'oauth-authorization-server'])
      expect(() => oidc({ issuer: `${issuer}/.well-known/${path}`, ...credentials })).toThrow(
        TypeError,
      );
  });

  for (const [configured, own, others] of [
    [
      'https://tenant.b2clogin.com/tenant/v2.0',
      'https://tenant.b2clogin.com/directory/v2.0/',
      ['https://identity.test', 'https://tenant.b2clogin.com:8443', GOOGLE_ISSUER, GITHUB_ISSUER],
    ],
    [
      'https://login.microsoftonline.com/common/v2.0',
      'https://login.microsoftonline.com/directory/v2.0',
      ['https://identity.test', 'https://sts.windows.net/directory/', GOOGLE_ISSUER, GITHUB_ISSUER],
    ],
  ] as const) {
    const discovered = (iss: string) => {
      const { fetch, authorize, requests } = openIdService(configured, { iss }, { issuer: iss });
      return { provider: oidc({ issuer: configured, ...credentials, fetch }), authorize, requests };
    };

    test(`accepts ${own}, which has the origin of ${configured}`, async () => {
      const { provider, authorize } = discovered(own);
      const { identity } = await verify(provider, authorize);
      expect(identity.provider).toBe(own);
    });

    for (const other of others) {
      test(`refuses ${other}, discovered at ${configured}`, async () => {
        const { provider, authorize, requests } = discovered(other);
        expect(await failure(provider, authorize)).toBeInstanceOf(Error);
        expect(requests).toHaveLength(1);
      });
    }
  }

  test("accepts a token from a directory of Microsoft's common issuer", async () => {
    const common = 'https://login.microsoftonline.com/common/v2.0';
    const own = 'https://login.microsoftonline.com/directory/v2.0';
    const { fetch, authorize } = openIdService(
      common,
      { iss: own, tid: 'directory' },
      { issuer: 'https://login.microsoftonline.com/{tenantid}/v2.0' },
    );
    const { identity } = await verify(oidc({ issuer: common, ...credentials, fetch }), authorize);
    expect(identity.provider).toBe(own);
  });

  test('accepts Google by its issuer', async () => {
    const { provider, authorize } = oidcWith({}, { issuer: GOOGLE_ISSUER });
    const { identity } = await verify(provider, authorize);
    expect(identity.provider).toBe(GOOGLE_ISSUER);
  });
});

describe('AC9: oidc() with upstream', () => {
  const upstream: Upstream = { issuers: [GOOGLE_ISSUER], read: readOriginal };

  test('reports the issuer and account id that read returns', async () => {
    const { provider, authorize } = oidcWith({ ...original, sub: 'own' }, { upstream });
    const { identity } = await verify(provider, authorize);
    expect(identity).toStrictEqual({
      provider: GOOGLE_ISSUER,
      accountId: 'person',
      emailVerified: false,
    });
    const { status, accounts } = await signIn(provider, authorize);
    expect(status).toBe(303);
    expect(accounts).toEqual([{ issuer: GOOGLE_ISSUER, subject: 'person' }]);
  });

  for (const [what, claims] of [
    ['no issuer', { original_issuer: undefined }],
    ['an issuer that is not listed', { original_issuer: GITHUB_ISSUER }],
    ["the service's own issuer, which is not listed", { original_issuer: issuer }],
    ['a trailing slash', { original_issuer: `${GOOGLE_ISSUER}/` }],
    ['another case', { original_issuer: 'https://Accounts.Google.com' }],
    ['no account id', { original_id: undefined }],
    ['an empty account id', { original_id: '' }],
    ['an account id that is not a string', { original_id: 4242 }],
    ['an account id of 256 characters', { original_id: 'a'.repeat(256) }],
    ['an account id of white space', { original_id: ' ' }],
    ['an account id that is not well formed', { original_id: 'person-\ud800' }],
  ] as const) {
    test(`refuses ${what}`, async () => {
      const { provider, authorize } = oidcWith({ ...original, ...claims }, { upstream });
      await refuses(provider, authorize);
    });
  }

  test('refuses when read throws', async () => {
    const read = () => {
      throw new Error('unreadable');
    };
    const { provider, authorize } = oidcWith(original, { upstream: { ...upstream, read } });
    await refuses(provider, authorize);
  });

  test('needs a list of issuers', () => {
    for (const issuers of [[], [''], [GOOGLE_ISSUER, ''], GOOGLE_ISSUER as never])
      expect(() => oidcWith({}, { upstream: { ...upstream, issuers } })).toThrow(TypeError);
  });

  test('keeps the list it was made with', async () => {
    const issuers = [GITHUB_ISSUER];
    const { provider, authorize } = oidcWith(original, { upstream: { ...upstream, issuers } });
    issuers.push(GOOGLE_ISSUER);
    await refuses(provider, authorize);
  });
});

describe('AC10: upstream without trustEmail', () => {
  const upstream: Upstream = { issuers: [GOOGLE_ISSUER], read: readOriginal };
  for (const trustEmail of [false, true]) {
    test(`trustEmail: ${trustEmail}`, async () => {
      const { provider, authorize } = oidcWith({ ...original, ...mail }, { upstream, trustEmail });
      const { identity } = await verify(provider, authorize);
      expect(identity).toStrictEqual({
        provider: GOOGLE_ISSUER,
        accountId: 'person',
        ...(trustEmail ? { email: address, emailVerified: true } : { emailVerified: false }),
      });
    });
  }
});

describe('AC11: one account through a service and directly', () => {
  for (const [name, direct, listed, id] of [
    ['google()', googleWith({ sub: '110169' }), GOOGLE_ISSUER, '110169'],
    ['github()', githubWithAddress(), GITHUB_ISSUER, '4242'],
  ] as const) {
    test(`is the same as with ${name}`, async () => {
      const through = oidcWith(
        { original_issuer: listed, original_id: id },
        { upstream: { issuers: [listed], read: readOriginal } },
      );
      const one = await verify(direct.provider, direct.authorize);
      const other = await verify(through.provider, through.authorize);
      expect(one.identity.accountId).toBe(id);
      expect([other.identity.provider, other.identity.accountId]).toEqual([
        one.identity.provider,
        one.identity.accountId,
      ]);
    });
  }
});

describe('AC13: http: only on loopback', () => {
  for (const loopback of ['http://localhost:4000', 'http://127.0.0.1:4000', 'http://[::1]:4000']) {
    test(`signs in at ${loopback}`, async () => {
      const discovered = oidcWith({}, { issuer: loopback });
      const { identity } = await verify(discovered.provider, discovered.authorize);
      expect(identity.provider).toBe(loopback);
      const { fetch, authorize } = oauth2Service(loopback);
      const direct = oauth2With({
        authorizationEndpoint: `${loopback}/authorize`,
        tokenEndpoint: `${loopback}/token`,
        fetch,
      });
      const { status } = await signIn(direct.provider, authorize);
      expect(status).toBe(303);
    });
  }

  for (const address of [
    'http://identity.test',
    'http://localhost.identity.test',
    'ftp://localhost',
  ]) {
    test(`throws for ${address}`, () => {
      expect(() => oidc({ issuer: address, ...credentials })).toThrow(TypeError);
      expect(() => oauth2With({ authorizationEndpoint: address })).toThrow(TypeError);
      expect(() => oauth2With({ tokenEndpoint: address })).toThrow(TypeError);
    });
  }
});

describe('AC13: the endpoints a discovery document names', () => {
  for (const configured of ['http://localhost:4000', issuer]) {
    for (const endpoint of [
      'authorization_endpoint',
      'token_endpoint',
      'jwks_uri',
      'userinfo_endpoint',
    ]) {
      test(`refuses a remote http: ${endpoint} from ${configured}`, async () => {
        const { fetch, authorize, requests } = openIdService(
          configured,
          {},
          { [endpoint]: 'http://identity.example/endpoint' },
        );
        let started = false;
        const provider = oidc({ issuer: configured, ...credentials, fetch });
        const refused = await failure(provider, (authorization) => {
          started = true;
          return authorize(authorization);
        });
        expect(refused).toBeInstanceOf(Error);
        expect(started).toBe(false);
        expect(requests).toHaveLength(1);
      });
    }
  }
});

describe('AC14: how the token request sends the secret', () => {
  const registration = { clientId: 'client-id_1.x', clientSecret: 'a-b_c.d:e%f' };

  test('in an Authorization header with basic', async () => {
    const { provider, authorize, requests } = oauth2With({
      ...registration,
      clientAuthentication: 'basic',
    });
    await verify(provider, authorize);
    const [{ headers, body }] = requests;
    const [scheme, encoded] = headers['authorization'].split(' ');
    expect(scheme).toBe('Basic');
    expect(atob(encoded)).toBe('client-id_1.x:a-b_c.d%3Ae%25f');
    expect(body.has('client_secret')).toBe(false);
  });

  for (const options of [{}, { clientAuthentication: 'body' }] as const) {
    test(`in the body with ${JSON.stringify(options)}`, async () => {
      const { provider, authorize, requests } = oauth2With({ ...registration, ...options });
      await verify(provider, authorize);
      const [{ headers, body }] = requests;
      expect(headers['authorization']).toBeUndefined();
      expect(body.get('client_id')).toBe(registration.clientId);
      expect(body.get('client_secret')).toBe(registration.clientSecret);
    });
  }
});

describe('AC15: labels', () => {
  const labelOf = (provider: Provider) => provider[providerImplementation].label;

  test('have a default', () => {
    expect(labelOf(google(credentials))).toBe('Google');
    expect(labelOf(github(credentials))).toBe('GitHub');
    expect(labelOf(oidc({ issuer: `${issuer}:8443/realm`, ...credentials }))).toBe(
      'identity.test:8443',
    );
  });

  test('are the ones given', () => {
    const label = 'Work account';
    expect(labelOf(google({ ...credentials, label }))).toBe(label);
    expect(labelOf(github({ ...credentials, label }))).toBe(label);
    expect(labelOf(oidc({ issuer, ...credentials, label }))).toBe(label);
    expect(labelOf(oauth2With({ label }).provider)).toBe(label);
  });
});

describe('discovery', () => {
  test('waits for the first sign-in and keeps the options oidc() was made with', async () => {
    const { fetch, authorize, requests } = openIdService(issuer);
    const options = { issuer, ...credentials, fetch };
    const provider = oidc(options);
    options.issuer = 'https://changed.test';
    options.clientId = 'changed-client';
    options.clientSecret = 'changed-secret';
    options.fetch = async () => {
      throw new Error('The provider should use the original Fetch implementation');
    };
    expect(requests).toEqual([]);
    for (let round = 0; round < 2; round++) {
      const { authorization, identity } = await verify(provider, authorize);
      expect(authorization.searchParams.get('client_id')).toBe('application');
      expect(identity.provider).toBe(issuer);
    }
    const sent = requests.map(({ url }) => url.slice(issuer.length));
    expect(sent.filter((path) => path === '/.well-known/openid-configuration')).toHaveLength(1);
    expect(requests.find(({ url }) => url.endsWith('/token'))?.body.get('client_secret')).toBe(
      'secret',
    );
  });

  test('is tried again at the next sign-in when it failed', async () => {
    const identityService = openIdService(issuer);
    let down = true;
    const fetch: client.CustomFetch = async (url, options) =>
      down ? new Response('Unavailable', { status: 503 }) : identityService.fetch(url, options);
    const provider = oidc({ issuer, ...credentials, fetch });
    const failed = await verify(provider, identityService.authorize).catch(
      (error: unknown) => error,
    );
    expect(failed).toBeInstanceOf(Error);
    down = false;
    const { identity } = await verify(provider, identityService.authorize);
    expect(identity.accountId).toBe('person');
  });

  test('reads and checks the document again after a refused one', async () => {
    const { fetch, authorize, requests } = openIdService(
      issuer,
      {},
      { token_endpoint: 'http://identity.example/token' },
    );
    const provider = oidc({ issuer, ...credentials, fetch });
    const document = `${issuer}/.well-known/openid-configuration`;
    expect(await failure(provider, authorize)).toBeInstanceOf(TypeError);
    expect(requests.map(({ url }) => url)).toEqual([document]);
    expect(await failure(provider, authorize)).toBeInstanceOf(TypeError);
    expect(requests.map(({ url }) => url)).toEqual([document, document]);
  });
});

describe('AC12: github() and its contact', () => {
  test('github() is accepted as a provider and reports the account from the numeric identifier', async () => {
    const identities: { issuer: string; subject: string }[] = [];
    const { start, finish, service } = githubSetup({
      resolveAccount: async (identity) => {
        identities.push(identity);
        return 'account';
      },
    });
    const attempt = await start();
    const response = await finish(attempt);
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('https://app.test/next');
    expect(identities).toEqual([{ issuer: 'https://github.com', subject: '4242' }]);
    const cookieValue = response.headers.getSetCookie()[0].split(';')[0];
    const session = await service.currentSession(
      new Request(githubOrigin, { headers: { cookie: cookieValue } }),
    );
    expect(session?.subjectId).toBe('account');
  });

  test('github sign-in redirects to GitHub with PKCE, without a nonce or an openid scope', async () => {
    const { start } = githubSetup();
    const { authorization, state } = await start();
    expect(`${authorization.origin}${authorization.pathname}`).toBe(
      'https://github.com/login/oauth/authorize',
    );
    expect(authorization.searchParams.get('client_id')).toBe('github-client');
    expect(authorization.searchParams.get('redirect_uri')).toBe('https://app.test/auth/callback');
    expect(authorization.searchParams.get('response_type')).toBe('code');
    expect(authorization.searchParams.get('state')).toBe(state);
    expect(authorization.searchParams.get('code_challenge')).toBeTruthy();
    expect(authorization.searchParams.get('code_challenge_method')).toBe('S256');
    expect(authorization.searchParams.has('nonce')).toBe(false);
    expect(authorization.searchParams.has('scope')).toBe(false);
    expect(authorization.search).not.toContain('openid');
  });

  for (const path of ['/auth/callback', '/callback']) {
    test(`github callback exchanges the code with the registered callback URI (${path})`, async () => {
      const { start, finish, calls } = githubSetup();
      const attempt = await start();
      const response = await finish(attempt, { path });
      expect(response.status).toBe(303);
      const exchange = calls.find(
        (call) => call.url === 'https://github.com/login/oauth/access_token',
      )!;
      expect(exchange.method).toBe('POST');
      const form = new URLSearchParams(exchange.body);
      expect(form.get('grant_type')).toBe('authorization_code');
      expect(form.get('code')).toBe(attempt.code);
      expect(form.get('client_id')).toBe('github-client');
      expect(form.get('client_secret')).toBe('github-secret');
      expect(form.get('redirect_uri')).toBe('https://app.test/auth/callback');
      expect(form.get('code_verifier')).toBeTruthy();
      expect(await client.calculatePKCECodeChallenge(form.get('code_verifier')!)).toBe(
        attempt.authorization.searchParams.get('code_challenge')!,
      );
    });
  }

  test('github user lookup sends a bearer token, a User-Agent and the GitHub media type', async () => {
    const { start, finish, calls } = githubSetup();
    await finish(await start());
    const lookup = calls.find((call) => call.url === 'https://api.github.com/user')!;
    expect(lookup.method).toBe('GET');
    expect(lookup.headers.authorization).toBe(`Bearer ${accessToken}`);
    expect(lookup.headers['user-agent']).toBe('lostgradient-credentials');
    expect(lookup.headers.accept).toBe('application/vnd.github+json');
  });

  const githubFailures: [string, GithubFault][] = [
    ['the user API returns a non-2xx status', { userStatus: 500 }],
    ['the user API returns 404', { userStatus: 404 }],
    ['the user identifier is missing', { userBody: { login: 'octocat' } }],
    ['the user identifier is a string', { userBody: { id: '4242' } }],
    ['the user identifier is zero', { userBody: { id: 0 } }],
    ['the user identifier is negative', { userBody: { id: -5 } }],
    ['the user identifier is not an integer', { userBody: { id: 4242.5 } }],
    ['the user identifier is above the safe integer range', { userBody: { id: 2 ** 53 } }],
    ['the user response is not an object', { userBody: null }],
    [
      'the token endpoint answers 200 with an error body',
      { tokenBody: { error: 'bad_verification_code', error_description: 'secret detail' } },
    ],
    ['the token endpoint returns no access token', { tokenBody: { token_type: 'bearer' } }],
  ];
  for (const [name, fault] of githubFailures) {
    test(`github sign-in fails closed when ${name}`, async () => {
      const { start, finish, sessionKeys } = githubSetup({ fault });
      const attempt = await start();
      const response = await finish(attempt);
      const cookies = await rejected(response);
      expect(
        cookies.some(
          (value) =>
            value.startsWith(`session_login_${attempt.state}=;`) && value.includes('Max-Age=0'),
        ),
      ).toBe(true);
      expect(cookies.some((value) => value.startsWith('session='))).toBe(false);
      expect(response.headers.get('location')).toBeNull();
      expect(await sessionKeys()).toEqual([]);
    });
  }

  // GitHub names itself in the callback by the issuer its authorization server metadata publishes.
  test('github sign-in accepts the issuer GitHub sends and keeps the account issuer', async () => {
    const identities: { issuer: string; subject: string }[] = [];
    const { start, finish } = githubSetup({
      resolveAccount: async (identity) => {
        identities.push(identity);
        return 'account';
      },
    });
    const response = await finish(await start(), { iss: 'https://github.com/login/oauth' });
    expect(response.status).toBe(303);
    expect(identities).toEqual([{ issuer: 'https://github.com', subject: '4242' }]);
  });

  for (const iss of ['https://github.com', 'https://github.example/login/oauth']) {
    test(`github sign-in rejects the callback issuer "${iss}" before exchanging the code`, async () => {
      const { start, finish, sessionKeys, calls } = githubSetup();
      await rejected(await finish(await start(), { iss }));
      expect(calls).toEqual([]);
      expect(await sessionKeys()).toEqual([]);
    });
  }

  test('github access token never reaches storage, cookies, redirects or bodies', async () => {
    const { start, finish, storage } = githubSetup();
    const attempt = await start();
    const response = await finish(attempt);
    expect(response.status).toBe(303);
    const visible = [
      attempt.response.headers.get('location'),
      ...attempt.response.headers.getSetCookie(),
      response.headers.get('location'),
      ...response.headers.getSetCookie(),
      await response.text(),
    ].join('\n');
    expect(visible).not.toContain(accessToken);
    expect(visible).not.toContain('github-secret');
    let scanned = 0;
    for await (const [key, value] of storage.scan('')) {
      scanned++;
      expect(key + new TextDecoder().decode(value)).not.toContain(accessToken);
      expect(key + new TextDecoder().decode(value)).not.toContain('github-secret');
    }
    expect(scanned).toBeGreaterThan(0);
  });

  const primaryEmail = { email: 'octocat@example.test', primary: true, verified: true };
  const answer =
    (body: unknown, status = 200) =>
    () =>
      Response.json(body, { status });
  const githubEmails: [string, GithubFault, GithubEmail][] = [
    [
      'the primary address is verified',
      {
        scope: 'user:email',
        emails: answer([
          { email: 'other@example.test', primary: false, verified: true },
          primaryEmail,
        ]),
      },
      { status: 'verified', address: 'octocat@example.test' },
    ],
    [
      'the token names no scope and the request succeeds',
      { scope: null, emails: answer([primaryEmail]) },
      { status: 'verified', address: 'octocat@example.test' },
    ],
    [
      'a wider scope was granted',
      { scope: 'repo,user', emails: answer([primaryEmail]) },
      { status: 'verified', address: 'octocat@example.test' },
    ],
    [
      'the primary address is unverified',
      {
        scope: 'user:email',
        emails: answer([
          { ...primaryEmail, verified: false },
          { email: 'other@example.test', primary: false, verified: true },
        ]),
      },
      { status: 'none' },
    ],
    ['GitHub lists no address', { scope: 'user:email', emails: answer([]) }, { status: 'none' }],
    [
      'the scope was not granted',
      { scope: '', emails: answer([primaryEmail]) },
      { status: 'none' },
    ],
    [
      'GitHub answers 503',
      { scope: 'user:email', emails: answer({ message: 'nope' }, 503) },
      { status: 'unreadable' },
    ],
    [
      'GitHub answers something other than a list',
      { scope: 'user:email', emails: answer({ email: 'octocat@example.test' }) },
      { status: 'unreadable' },
    ],
    [
      'GitHub answers something other than JSON',
      { scope: 'user:email', emails: () => new Response('<html>') },
      { status: 'unreadable' },
    ],
    [
      'the primary entry holds no address',
      { scope: 'user:email', emails: answer([{ primary: true, verified: true }]) },
      { status: 'unreadable' },
    ],
    [
      'the request times out',
      {
        scope: 'user:email',
        emails: () => Promise.reject(new DOMException('timed out', 'TimeoutError')),
      },
      { status: 'unreadable' },
    ],
  ];

  for (const [name, fault, email] of githubEmails) {
    test(`github({ email: true }) signs in and reports the address when ${name}`, async () => {
      const received: unknown[][] = [];
      const { start, finish, storage, calls } = githubSetup({
        email: true,
        fault,
        resolveAccount: async (...details) => {
          received.push(details);
          return 'account';
        },
      });
      const attempt = await start();
      expect(attempt.authorization.searchParams.get('scope')).toBe('user:email');
      const response = await finish(attempt);
      expect(response.status).toBe(303);
      expect(received).toEqual([
        [
          { issuer: 'https://github.com', subject: '4242' },
          { login: 'octocat', email },
        ],
      ]);
      expect(calls.some((call) => call.url.includes('/user/emails'))).toBe(fault.scope !== '');
      for await (const [key, value] of storage.scan(''))
        expect(key + new TextDecoder().decode(value)).not.toContain('octocat@example.test');
    });
  }

  test('the email request gives up after five seconds, and no other request does', async () => {
    const timeout = spyOn(AbortSignal, 'timeout');
    try {
      const { start, finish } = githubSetup({
        email: true,
        fault: { scope: 'user:email', emails: answer([primaryEmail]) },
      });
      const response = await finish(await start());
      expect(response.status).toBe(303);
      const waits = timeout.mock.calls.map(([milliseconds]) => milliseconds);
      expect(waits.filter((milliseconds) => milliseconds === 5_000)).toHaveLength(1);
      expect(waits.length).toBeGreaterThan(1);
    } finally {
      timeout.mockRestore();
    }
  });

  test('github sends every request with redirect manual', async () => {
    const { start, finish, calls } = githubSetup({
      email: true,
      fault: { scope: 'user:email', emails: answer([primaryEmail]) },
    });
    const response = await finish(await start());
    expect(response.status).toBe(303);
    expect(calls.map(({ redirect }) => redirect)).toEqual(['manual', 'manual', 'manual']);
  });

  for (const email of [undefined, false]) {
    test(`github sign-in asks for no address with email: ${email}`, async () => {
      const received: unknown[][] = [];
      const { start, finish, calls } = githubSetup({
        ...(email === undefined ? {} : { email }),
        fault: { scope: 'user:email', emails: answer([primaryEmail]) },
        resolveAccount: async (...details) => {
          received.push(details);
          return 'account';
        },
      });
      const attempt = await start();
      expect(attempt.authorization.searchParams.get('scope')).toBeNull();
      const response = await finish(attempt);
      expect(response.status).toBe(303);
      expect(received).toEqual([
        [{ issuer: 'https://github.com', subject: '4242' }, { login: 'octocat' }],
      ]);
      expect(calls.some((call) => call.url.includes('/user/emails'))).toBe(false);
    });
  }

  const githubSubject = { issuer: 'https://github.com', subject: '4242' };

  /** Signs in once for each user record and returns what `resolveAccount` received each time. */
  async function githubSignIns(
    userBodies: unknown[],
    options: { email?: boolean; fault?: GithubFault } = {},
  ) {
    const received: unknown[][] = [];
    const fault: GithubFault = { ...options.fault };
    const setup = githubSetup({
      ...(options.email === undefined ? {} : { email: options.email }),
      fault,
      resolveAccount: async (...details) => {
        received.push(details);
        return 'account';
      },
    });
    for (const userBody of userBodies) {
      fault.userBody = userBody;
      const response = await setup.finish(await setup.start());
      expect(response.status).toBe(303);
    }
    return { ...setup, received };
  }

  test("github reports the account's current login at every sign-in, to the same account", async () => {
    const { received, storage, calls } = await githubSignIns([
      { id: 4242, login: 'octocat' },
      { id: 4242, login: 'renamed-octocat' },
    ]);
    expect(received).toStrictEqual([
      [githubSubject, { login: 'octocat' }],
      [githubSubject, { login: 'renamed-octocat' }],
    ]);
    expect(calls.filter((call) => call.url === 'https://api.github.com/user')).toHaveLength(2);
    expect(calls.some((call) => call.url.includes('/user/emails'))).toBe(false);
    for await (const [key, value] of storage.scan(''))
      expect(key + new TextDecoder().decode(value)).not.toContain('octocat');
  });

  const unusableLogins: [string, Record<string, unknown>][] = [
    ['missing', {}],
    ['null', { login: null }],
    ['a number', { login: 4242 }],
    ['an empty string', { login: '' }],
    ['over 255 characters', { login: 'a'.repeat(256) }],
  ];
  for (const [name, record] of unusableLogins) {
    for (const email of [false, true]) {
      test(`github sign-in leaves out a login that is ${name} (email: ${email})`, async () => {
        const { received } = await githubSignIns([{ id: 4242, ...record }], {
          email,
          fault: { scope: 'user:email', emails: answer([primaryEmail]) },
        });
        expect(received).toStrictEqual([
          [
            githubSubject,
            email ? { email: { status: 'verified', address: 'octocat@example.test' } } : {},
          ],
        ]);
      });
    }
  }

  test('github reports a login of 255 characters', async () => {
    const login = 'a'.repeat(255);
    const { received } = await githubSignIns([{ id: 4242, login }]);
    expect(received).toStrictEqual([[githubSubject, { login }]]);
  });

  for (const [name, emails, email] of [
    [
      'is verified',
      answer([primaryEmail]),
      { status: 'verified', address: 'octocat@example.test' },
    ],
    ['cannot be read', answer({ message: 'nope' }, 503), { status: 'unreadable' }],
  ] as const) {
    test(`github reports the login beside an address that ${name}`, async () => {
      const { received } = await githubSignIns([{ id: 4242, login: 'octocat' }], {
        email: true,
        fault: { scope: 'user:email', emails },
      });
      expect(received).toStrictEqual([[githubSubject, { login: 'octocat', email }]]);
    });
  }
});
