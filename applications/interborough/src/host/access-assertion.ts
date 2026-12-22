/**
 * Verification of a Cloudflare Access application token (COR-2273): the signed JWT Access puts in
 * `Cf-Access-Jwt-Assertion` on every request it lets through to an origin. The algorithm is
 * `RS256` and nothing else, the keys are the team's published JSON Web Key Set, and the clock is
 * the caller's. Nothing here logs, and no failure carries any part of a token.
 *
 * @module access-assertion
 */
import { createPublicKey, verify as verifySignature, type KeyObject } from 'node:crypto';

/** How long a fetched key set is trusted before it is fetched again. */
const ACCESS_KEYS_MAXIMUM_AGE_MILLISECONDS = 60 * 60 * 1000;

/**
 * The least time between two fetches of the key set. A token naming an unknown key forces a fetch,
 * and anybody can write such a token, so this bounds what a caller can make the host send.
 */
const ACCESS_KEYS_MINIMUM_FETCH_INTERVAL_MILLISECONDS = 30 * 1000;

/** The longest one fetch of the key set may take before it counts as failed. */
const ACCESS_KEYS_FETCH_TIMEOUT_MILLISECONDS = 10 * 1000;

/** No Access token is near this long; anything longer is refused before it is decoded. */
const MAXIMUM_TOKEN_LENGTH = 16 * 1024;

/** A team publishes its current key and the one before it; this is far more than that. */
const MAXIMUM_KEYS = 16;

const TEAM_DOMAIN_SUFFIX = '.cloudflareaccess.com';

/** One DNS label, lower case. */
const TEAM_NAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;

/**
 * The team name in `value`, which is the name alone or `<name>.cloudflareaccess.com`. Anything
 * else, a scheme, a path, a port, or another domain, throws: the key set's address is built from
 * this, so it must not be able to name another host.
 */
export function accessTeamName(value: string): string {
  const name = value.endsWith(TEAM_DOMAIN_SUFFIX)
    ? value.slice(0, -TEAM_DOMAIN_SUFFIX.length)
    : value;
  if (!TEAM_NAME_PATTERN.test(name)) {
    throw new Error(
      'The Access team domain must be a team name or <team>.cloudflareaccess.com, in lower case.',
    );
  }
  return name;
}

/** The `iss` claim of a team's tokens. */
export function accessIssuer(team: string): string {
  return `https://${accessTeamName(team)}${TEAM_DOMAIN_SUFFIX}`;
}

/** The HTTP client the key set is fetched with. */
export type AccessKeysFetch = (url: string, init: RequestInit) => Promise<Response>;

/** What looking a key up found: the key, no such key, or no current key set to look in. */
type AccessKeyLookup =
  | { readonly outcome: 'found'; readonly key: KeyObject }
  | { readonly outcome: 'unknown' }
  | { readonly outcome: 'unavailable' };

/** The team's signing keys, by key identifier. */
export type AccessSigningKeys = {
  /** Looks up a signing key and distinguishes an unknown identifier from an unavailable key set. */
  find(keyIdentifier: string): Promise<AccessKeyLookup>;
};

const UNKNOWN: AccessKeyLookup = { outcome: 'unknown' };
const UNAVAILABLE: AccessKeyLookup = { outcome: 'unavailable' };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function own(value: Record<string, unknown>, name: string): unknown {
  return Object.hasOwn(value, name) ? value[name] : undefined;
}

function importKeySet(document: unknown): ReadonlyMap<string, KeyObject> {
  const listed = isRecord(document) ? own(document, 'keys') : undefined;
  if (!Array.isArray(listed) || listed.length > MAXIMUM_KEYS) throw new Error('Not a key set.');
  const keys = new Map<string, KeyObject>();
  for (const entry of listed) {
    if (!isRecord(entry)) throw new Error('Not a key.');
    const identifier = own(entry, 'kid');
    const algorithm = own(entry, 'alg');
    const use = own(entry, 'use');
    // A key for another algorithm or use is not one a token here can be verified with.
    if (
      own(entry, 'kty') !== 'RSA' ||
      (algorithm !== undefined && algorithm !== 'RS256') ||
      (use !== undefined && use !== 'sig')
    )
      continue;
    const modulus = own(entry, 'n');
    const exponent = own(entry, 'e');
    if (
      typeof identifier !== 'string' ||
      identifier === '' ||
      keys.has(identifier) ||
      typeof modulus !== 'string' ||
      typeof exponent !== 'string'
    )
      throw new Error('Not a usable key.');
    keys.set(
      identifier,
      createPublicKey({ key: { kty: 'RSA', n: modulus, e: exponent }, format: 'jwk' }),
    );
  }
  if (keys.size === 0) throw new Error('No usable key.');
  return keys;
}

/**
 * The signing keys of `team`, fetched from its certificates address when first needed and held for
 * {@link ACCESS_KEYS_MAXIMUM_AGE_MILLISECONDS}. An identifier the held set lacks forces a fetch, at
 * most one each {@link ACCESS_KEYS_MINIMUM_FETCH_INTERVAL_MILLISECONDS}, and callers that miss
 * together share it. A redirect is refused. A fetch that fails answers `unavailable` and never
 * brings an expired set back.
 */
export function createAccessSigningKeys(options: {
  readonly team: string;
  readonly now: () => number;
  readonly fetch?: AccessKeysFetch | undefined;
  readonly warn?: ((message: string) => void) | undefined;
}): AccessSigningKeys {
  const address = `${accessIssuer(options.team)}/cdn-cgi/access/certs`;
  const send: AccessKeysFetch = options.fetch ?? ((url, init) => fetch(url, init));
  const { now } = options;
  let held: { readonly keys: ReadonlyMap<string, KeyObject>; readonly fetchedAt: number } | null =
    null;
  let attemptedAt: number | undefined;
  let failed = false;
  let pending: Promise<boolean> | undefined;

  const current = () =>
    held !== null && now() - held.fetchedAt < ACCESS_KEYS_MAXIMUM_AGE_MILLISECONDS
      ? held.keys
      : undefined;

  async function refresh(): Promise<boolean> {
    attemptedAt = now();
    try {
      const response = await send(address, {
        redirect: 'error',
        signal: AbortSignal.timeout(ACCESS_KEYS_FETCH_TIMEOUT_MILLISECONDS),
      });
      if (response.status !== 200) throw new Error('The key set was not served.');
      held = { keys: importKeySet(await response.json()), fetchedAt: now() };
      failed = false;
      return true;
    } catch {
      failed = true;
      options.warn?.('The Cloudflare Access signing keys could not be fetched.');
      return false;
    }
  }

  return {
    async find(identifier) {
      const key = current()?.get(identifier);
      if (key !== undefined) return { outcome: 'found', key };
      if (pending === undefined) {
        if (
          attemptedAt !== undefined &&
          now() - attemptedAt < ACCESS_KEYS_MINIMUM_FETCH_INTERVAL_MILLISECONDS
        )
          // Until a fetch succeeds again, a key the set lacks cannot be called unknown.
          return failed || current() === undefined ? UNAVAILABLE : UNKNOWN;
        pending = refresh().finally(() => {
          pending = undefined;
        });
      }
      if (!(await pending)) return UNAVAILABLE;
      const fetched = current()?.get(identifier);
      return fetched === undefined ? UNKNOWN : { outcome: 'found', key: fetched };
    },
  };
}

/** What a verified token says about its holder. */
type AccessClaims = {
  readonly subject: string;
  /** The address the identity provider verified, when the token carries one. */
  readonly email: string | undefined;
};

/** `invalid` covers every defect in the token itself, an expired one included. */
export type AccessVerification =
  | { readonly outcome: 'verified'; readonly claims: AccessClaims }
  | { readonly outcome: 'invalid' }
  | { readonly outcome: 'unavailable' };

const INVALID: AccessVerification = { outcome: 'invalid' };

function decodeObject(part: string): Record<string, unknown> | undefined {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(part, 'base64url'));
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function audienceNames(claim: unknown, audience: string): boolean {
  if (typeof claim === 'string') return claim === audience;
  return (
    Array.isArray(claim) &&
    claim.every((entry) => typeof entry === 'string') &&
    claim.includes(audience)
  );
}

function isSeconds(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function claimsOf(
  payload: Record<string, unknown>,
  expected: { readonly issuer: string; readonly audience: string; readonly now: number },
): AccessVerification {
  const expires = own(payload, 'exp');
  const notBefore = own(payload, 'nbf');
  const subject = own(payload, 'sub');
  const email = own(payload, 'email');
  if (
    own(payload, 'iss') !== expected.issuer ||
    !audienceNames(own(payload, 'aud'), expected.audience) ||
    !isSeconds(expires) ||
    expected.now >= expires * 1000 ||
    (notBefore !== undefined && (!isSeconds(notBefore) || expected.now < notBefore * 1000)) ||
    // A service token's subject is the empty string: it is no person, so it maps to no actor.
    typeof subject !== 'string' ||
    subject === '' ||
    (email !== undefined && typeof email !== 'string')
  )
    return INVALID;
  return { outcome: 'verified', claims: { subject, email } };
}

/**
 * Verify `token` against the team's `keys`: its shape, its algorithm, its signature, then its
 * issuer, audience and lifetime. The clock is read after the last await, so a token that expired
 * while the keys were fetched is refused.
 */
export async function verifyAccessAssertion(
  token: string,
  expected: {
    readonly issuer: string;
    readonly audience: string;
    readonly keys: AccessSigningKeys;
    readonly now: () => number;
  },
): Promise<AccessVerification> {
  if (token.length > MAXIMUM_TOKEN_LENGTH) return INVALID;
  const parts = token.split('.');
  if (parts.length !== 3 || !parts.every((part) => BASE64URL_PATTERN.test(part))) return INVALID;
  const [encodedHeader = '', encodedPayload = '', encodedSignature = ''] = parts;
  const header = decodeObject(encodedHeader);
  const payload = decodeObject(encodedPayload);
  if (header === undefined || payload === undefined) return INVALID;
  const identifier = own(header, 'kid');
  if (
    own(header, 'alg') !== 'RS256' ||
    own(header, 'crit') !== undefined ||
    typeof identifier !== 'string' ||
    identifier === ''
  )
    return INVALID;
  const found = await expected.keys.find(identifier);
  if (found.outcome === 'unavailable') return { outcome: 'unavailable' };
  if (found.outcome === 'unknown') return INVALID;
  const verified = verifySignature(
    'RSA-SHA256',
    Buffer.from(`${encodedHeader}.${encodedPayload}`),
    found.key,
    Buffer.from(encodedSignature, 'base64url'),
  );
  if (!verified) return INVALID;
  return claimsOf(payload, {
    issuer: expected.issuer,
    audience: expected.audience,
    now: expected.now(),
  });
}
