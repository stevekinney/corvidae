import { beforeAll, describe, expect, test } from 'bun:test';

import {
  accessIssuer,
  createAccessSigningKeys,
  verifyAccessAssertion,
  type AccessKeysFetch,
} from './access-assertion.ts';
import {
  AUDIENCE,
  claims,
  ISSUER,
  keyServer,
  NOW,
  signingKey,
  signToken,
  TEAM,
  type SigningKey,
} from './hosted-access.test-support.ts';

let key: SigningKey;
let other: SigningKey;

beforeAll(async () => {
  key = await signingKey('current');
  other = await signingKey('rotated');
});

function verifier(options: { fetch?: AccessKeysFetch; now?: () => number } = {}) {
  const now = options.now ?? (() => NOW);
  const server = keyServer([key]);
  const keys = createAccessSigningKeys({ team: TEAM, now, fetch: options.fetch ?? server.fetch });
  return {
    server,
    verify: (token: string) =>
      verifyAccessAssertion(token, { issuer: ISSUER, audience: AUDIENCE, keys, now }),
  };
}

const settled = async (verification: Promise<{ readonly outcome: string }>) => {
  const { outcome: reached } = await verification;
  return reached;
};
const outcome = (token: string, options?: Parameters<typeof verifier>[0]) =>
  settled(verifier(options).verify(token));

describe('an Access token', () => {
  test('that the team signed for this application is verified', async () => {
    const { verify } = verifier();
    expect(await verify(await signToken(key, claims()))).toEqual({
      outcome: 'verified',
      claims: { subject: 'subject-of-member', email: 'subject-of-member@example.com' },
    });
  });

  test('is refused when another key signed it, or its payload was changed', async () => {
    const forged = await signToken(other, claims(), { kid: key.identifier });
    expect(await outcome(forged)).toBe('invalid');
    const signed = await signToken(key, claims());
    const [header, , signature] = signed.split('.');
    const payload = Buffer.from(JSON.stringify(claims('someone-else'))).toString('base64url');
    expect(await outcome(`${header}.${payload}.${signature}`)).toBe('invalid');
  });

  test.each(['none', 'HS256', 'HS384', 'HS512', 'RS384', 'PS256', 'rs256'])(
    'is refused when its header names the algorithm %s, without a key fetch',
    async (alg) => {
      const { verify, server } = verifier();
      expect(await settled(verify(await signToken(key, claims(), { alg })))).toBe('invalid');
      expect(server.calls).toHaveLength(0);
    },
  );

  test('is refused when it names a critical extension', async () => {
    expect(await outcome(await signToken(key, claims(), { crit: ['exp'] }))).toBe('invalid');
  });

  test.each([
    ['another issuer', { iss: accessIssuer('another-team') }],
    ['an issuer with a trailing slash', { iss: `${ISSUER}/` }],
    ['no issuer', { iss: undefined }],
    ['another audience', { aud: 'another-application' }],
    ['an audience list without ours', { aud: ['one', 'two'] }],
    ['an audience list holding a number', { aud: [AUDIENCE, 7] }],
    ['no audience', { aud: undefined }],
    ['no expiry', { exp: undefined }],
    ['a text expiry', { exp: '9999999999' }],
    ['a text not-before', { nbf: '0' }],
    ["a service token's empty subject", { sub: '' }],
    ['no subject', { sub: undefined }],
    ['an address that is not text', { email: 7 }],
  ])('is refused with %s', async (_name, change) => {
    expect(await outcome(await signToken(key, { ...claims(), ...change }))).toBe('invalid');
  });

  test.each([
    ['text', AUDIENCE],
    ['an array among others', ['another', AUDIENCE]],
  ])('accepts an audience given as %s', async (_name, aud) => {
    expect(await outcome(await signToken(key, { ...claims(), aud }))).toBe('verified');
  });

  test('expires at exactly its expiry', async () => {
    const token = await signToken(key, claims());
    const expires = NOW + 600_000;
    expect(await outcome(token, { now: () => expires - 1 })).toBe('verified');
    expect(await outcome(token, { now: () => expires })).toBe('invalid');
  });

  test('begins at exactly its not-before', async () => {
    const token = await signToken(key, claims());
    const begins = NOW - 60_000;
    expect(await outcome(token, { now: () => begins })).toBe('verified');
    expect(await outcome(token, { now: () => begins - 1 })).toBe('invalid');
  });

  test('that expires while the keys are fetched is refused', async () => {
    let time = NOW;
    const server = keyServer([key]);
    expect(
      await outcome(await signToken(key, claims()), {
        now: () => time,
        fetch: async (url, init) => {
          time = NOW + 600_000;
          return server.fetch(url, init);
        },
      }),
    ).toBe('invalid');
  });

  test.each([
    ['empty', ''],
    ['one part', 'abc'],
    ['two parts', 'abc.def'],
    ['four parts', 'a.b.c.d'],
    ['an empty signature', 'e30.e30.'],
    ['characters outside base64url', 'e30=.e30.abc'],
    ['a header that is not JSON', 'bm90anNvbg.e30.abc'],
    ['a header that is an array', 'W10.e30.abc'],
    ['bytes that are not UTF-8', '_w.e30.abc'],
  ])('that is malformed (%s) is refused without a key fetch', async (_name, token) => {
    const { verify, server } = verifier();
    expect(await settled(verify(token))).toBe('invalid');
    expect(server.calls).toHaveLength(0);
  });

  test.each(['==', ' ', '\n'])(
    'is refused with %j after a signature that would still decode and verify',
    async (suffix) => {
      expect(await outcome(`${await signToken(key, claims())}${suffix}`)).toBe('invalid');
    },
  );

  test('that is implausibly long is refused', async () => {
    const token = await signToken(key, { ...claims(), padding: 'x'.repeat(20_000) });
    expect(await outcome(token)).toBe('invalid');
  });

  test('without a key identifier is refused without a key fetch', async () => {
    const { verify, server } = verifier();
    const unnamed = await signToken(key, claims(), { kid: undefined });
    expect(await settled(verify(unnamed))).toBe('invalid');
    expect(server.calls).toHaveLength(0);
  });
});

/** A held key set is trusted for an hour, and a missing key forces a fetch each half minute. */
const ACCESS_KEYS_MAXIMUM_AGE_MILLISECONDS = 60 * 60 * 1000;
const ACCESS_KEYS_MINIMUM_FETCH_INTERVAL_MILLISECONDS = 30 * 1000;

describe("the team's key set", () => {
  const clocked = (keys: readonly SigningKey[] = [key]) => {
    const clock = { time: NOW };
    const server = keyServer(keys);
    const warnings: string[] = [];
    let failing = false;
    const store = createAccessSigningKeys({
      team: TEAM,
      now: () => clock.time,
      warn: (message) => warnings.push(message),
      fetch: async (url, init) => {
        const answer = await server.fetch(url, init);
        return failing ? new Response('no', { status: 500 }) : answer;
      },
    });
    return {
      clock,
      server,
      store,
      warnings,
      fail: (value: boolean) => {
        failing = value;
      },
    };
  };
  const found = settled;

  test('is fetched once from the team address, refusing redirects, and then cached', async () => {
    const { store, server } = clocked();
    expect(await found(store.find(key.identifier))).toBe('found');
    expect(await found(store.find(key.identifier))).toBe('found');
    expect(server.calls.map((call) => call.url)).toEqual([
      `https://${TEAM}.cloudflareaccess.com/cdn-cgi/access/certs`,
    ]);
    expect(server.calls[0]?.init.redirect).toBe('error');
    expect(server.calls[0]?.init.signal).toBeInstanceOf(AbortSignal);
  });

  test('does not follow a redirect to another origin', async () => {
    const elsewhere = keyServer([other]);
    let followed = 0;
    const redirecting = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: (request) => {
        if (new URL(request.url).pathname === '/certs')
          return Response.redirect(new URL('/other', request.url).href, 302);
        followed += 1;
        return elsewhere.fetch(request.url, {});
      },
    });
    try {
      const store = createAccessSigningKeys({
        team: TEAM,
        now: () => NOW,
        fetch: (_url, init) => fetch(new URL('/certs', redirecting.url), init),
      });
      expect(await found(store.find(other.identifier))).toBe('unavailable');
      expect(followed).toBe(0);
    } finally {
      await redirecting.stop(true);
    }
  });

  test('is fetched again for an unknown key, at most once in an interval', async () => {
    const { store, server, clock } = clocked();
    await store.find(key.identifier);
    server.keys.push(other);
    clock.time += ACCESS_KEYS_MINIMUM_FETCH_INTERVAL_MILLISECONDS - 1;
    for (let attempt = 0; attempt < 5; attempt += 1)
      expect(await found(store.find(`made-up-${attempt}`))).toBe('unknown');
    expect(await found(store.find(other.identifier))).toBe('unknown');
    expect(server.calls).toHaveLength(1);
    clock.time += 1;
    expect(await found(store.find(other.identifier))).toBe('found');
    expect(await found(store.find('made-up'))).toBe('unknown');
    expect(server.calls).toHaveLength(2);
  });

  test('calls no missing key unknown while the last fetch for it failed', async () => {
    const { store, server, fail, clock } = clocked();
    await store.find(key.identifier);
    fail(true);
    clock.time += ACCESS_KEYS_MINIMUM_FETCH_INTERVAL_MILLISECONDS;
    expect(await found(store.find(other.identifier))).toBe('unavailable');
    expect(await found(store.find(other.identifier))).toBe('unavailable');
    expect(await found(store.find(key.identifier))).toBe('found');
    fail(false);
    clock.time += ACCESS_KEYS_MINIMUM_FETCH_INTERVAL_MILLISECONDS;
    expect(await found(store.find('made-up'))).toBe('unknown');
    expect(await found(store.find('made-up-again'))).toBe('unknown');
    expect(server.calls).toHaveLength(3);
  });

  test('shares one fetch between callers that miss together', async () => {
    const release = Promise.withResolvers<void>();
    const server = keyServer([key]);
    const store = createAccessSigningKeys({
      team: TEAM,
      now: () => NOW,
      fetch: async (url, init) => {
        const answer = await server.fetch(url, init);
        await release.promise;
        return answer;
      },
    });
    const together = [key.identifier, key.identifier, 'made-up'].map((kid) => store.find(kid));
    release.resolve();
    const lookups = await Promise.all(together);
    expect(lookups.map((lookup) => lookup.outcome)).toEqual(['found', 'found', 'unknown']);
    expect(server.calls).toHaveLength(1);
  });

  test('answers unavailable while no fetch has succeeded, without fetching each time', async () => {
    const { store, server, fail, clock, warnings } = clocked();
    fail(true);
    expect(await found(store.find(key.identifier))).toBe('unavailable');
    expect(await found(store.find(key.identifier))).toBe('unavailable');
    expect(server.calls).toHaveLength(1);
    expect(warnings).toEqual(['The Cloudflare Access signing keys could not be fetched.']);
    fail(false);
    clock.time += ACCESS_KEYS_MINIMUM_FETCH_INTERVAL_MILLISECONDS;
    expect(await found(store.find(key.identifier))).toBe('found');
  });

  test('is not trusted past its age when it cannot be fetched again', async () => {
    const { store, fail, clock } = clocked();
    await store.find(key.identifier);
    fail(true);
    clock.time += ACCESS_KEYS_MAXIMUM_AGE_MILLISECONDS - 1;
    expect(await found(store.find(key.identifier))).toBe('found');
    clock.time += 1;
    expect(await found(store.find(key.identifier))).toBe('unavailable');
    expect(await found(store.find(key.identifier))).toBe('unavailable');
  });

  test.each([
    ['a thrown request', () => Promise.reject(new Error('offline'))],
    ['a body that is not JSON', async () => new Response('<html>')],
    ['no key list', async () => Response.json({})],
    ['an empty key list', async () => Response.json({ keys: [] })],
    ['only a symmetric key', async () => Response.json({ keys: [{ kty: 'oct', kid: 'a' }] })],
    ['a key with no identifier', async () => Response.json({ keys: [{ kty: 'RSA' }] })],
  ])('answers unavailable for %s', async (_name, send) => {
    const store = createAccessSigningKeys({ team: TEAM, now: () => NOW, fetch: send });
    expect(await found(store.find(key.identifier))).toBe('unavailable');
  });

  test.each([
    ['a status other than 200', 500, (published: object) => [published]],
    ['a repeated identifier', 200, (published: object) => [published, published]],
    ['a key for another algorithm', 200, (published: object) => [{ ...published, alg: 'PS256' }]],
    ['a key for encryption', 200, (published: object) => [{ ...published, use: 'enc' }]],
    [
      'too many keys',
      200,
      (published: object) => [
        published,
        ...Array.from({ length: 16 }, (_value, index) => ({ ...published, kid: `${index}` })),
      ],
    ],
  ])('answers unavailable for %s, though the key is in it', async (_name, status, keys) => {
    const store = createAccessSigningKeys({
      team: TEAM,
      now: () => NOW,
      fetch: async () => Response.json({ keys: keys(key.published) }, { status }),
    });
    expect(await found(store.find(key.identifier))).toBe('unavailable');
  });

  test.each([
    'https://evil.example',
    'evil.example',
    'team.cloudflareaccess.com.evil.example',
    'team/../..',
    'team:8080',
    'user@team',
    'Team',
    '',
    '-team',
  ])('has no address for the team domain %p', (team) => {
    expect(() => createAccessSigningKeys({ team, now: () => NOW })).toThrow('team domain');
  });

  test('takes the team name with or without its domain', () => {
    expect(accessIssuer(`${TEAM}.cloudflareaccess.com`)).toBe(ISSUER);
    expect(accessIssuer(TEAM)).toBe(ISSUER);
  });
});
