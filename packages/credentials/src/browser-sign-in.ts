import { storageConditionalBatch, type Storage } from '@lostgradient/storage';
import * as client from 'openid-client';

import { readCookie } from './cookie-header.ts';

type Identity = { issuer: string; subject: string };
type Membership = { workspaceId: string; [key: string]: unknown };
type Transaction = {
  verifier: string;
  nonce: string;
  binding: string;
  returnTo: string;
  expires: number;
};
type Session = { subjectId: string; workspaceId: string; expires: number; consentBinding: string };

/**
 * What GitHub answered about the person's email address, when `github()` was asked to read it:
 * their primary address, which GitHub has verified; `none`, because they have no such address or
 * did not grant `user:email`; or `unreadable`, because the request failed.
 */
export type GithubEmail =
  { status: 'verified'; address: string } | { status: 'none' } | { status: 'unreadable' };

/**
 * What `github()` tells `resolveAccount` about the person, beside their identity. The package
 * stores none of it, and none of it identifies anybody: never match or join accounts by it.
 */
export type GithubContact = {
  /**
   * The account's GitHub username at this sign-in, for display only: a login can be changed and
   * then taken by somebody else. Left out when GitHub sends no non-empty string of at most 255
   * characters.
   */
  login?: string;
  /** The person's email address, there only with `github({ email: true })`. */
  email?: GithubEmail;
};

/** Why a verified sign-in produced no session: no account for the identity, or no membership. */
export type SignInRefusal = 'account' | 'membership';

/** Options of {@link createBrowserSignIn}. */
export type BrowserSignInOptions = {
  /** The public HTTPS or loopback origin. */
  publicOrigin: string;
  /** Shared storage with atomic conditional batches. */
  storage: Storage;
  /** The workspace sign-ins join. */
  workspaceId: string;
  /** The session cookie's name. */
  cookieName: string;
  /** The identity provider, discovered or given. */
  provider: Promise<client.Configuration> | (() => Promise<client.Configuration>) | GithubProvider;
  /**
   * The application's account for a verified identity, or `null` to refuse it. With GitHub it
   * also receives a `GithubContact`, for display and contact only: a login and an address can
   * both change hands, so never look an account up by either.
   */
  resolveAccount: (identity: Identity, contact?: GithubContact) => Promise<string | null>;
  /** The account's current membership, or `null` when it has none. */
  resolveMembership: (identity: {
    subjectId: string;
    workspaceId: string;
  }) => Promise<Membership | null>;
  /**
   * Builds the response for an identity that `resolveAccount` or `resolveMembership` refused.
   * The transaction cookie is cleared on the result and no session is created. Every other
   * failure keeps the generic 400.
   */
  onRefused?: (request: Request, reason: SignInRefusal) => Response | Promise<Response>;
};

/** Discover a trusted OIDC issuer and require ID token signature verification. */
export function oidc(options: {
  issuer: string;
  clientId: string;
  clientSecret: string;
  fetch?: client.CustomFetch;
}): () => Promise<client.Configuration> {
  const issuer = new URL(options.issuer);
  const clientId = options.clientId;
  const clientSecret = options.clientSecret;
  const fetch = options.fetch;
  return () =>
    client.discovery(
      new URL(issuer),
      clientId,
      { client_secret: clientSecret, [client.clockTolerance]: 0 },
      undefined,
      {
        execute: [client.enableNonRepudiationChecks],
        ...(fetch === undefined ? {} : { [client.customFetch]: fetch }),
      },
    );
}

const githubBrand = Symbol('github');
/** The issuer accounts are reported with. Applications store it, so it never changes. */
const githubIssuer = 'https://github.com';
/** The issuer GitHub's authorization server metadata publishes and its callback sends as `iss`. */
const githubAuthorizationIssuer = 'https://github.com/login/oauth';
const githubUserUrl = 'https://api.github.com/user';
// One page of the largest size, so the primary address is not missed behind a long list.
const githubEmailsUrl = 'https://api.github.com/user/emails?per_page=100';
const githubEmailScope = 'user:email';
/** How long a sign-in waits for the email address before it goes on without it, in seconds. */
const githubEmailTimeout = 5;
const githubUserAgent = 'lostgradient-credentials';
/** The longest login passed on to the application, in characters. */
const githubLoginLength = 255;

/** A GitHub OAuth app registration, created by `github()`. */
export type GithubProvider = {
  /** The registration, under a key only `github()` can write. */
  readonly [githubBrand]: {
    clientId: string;
    clientSecret: string;
    email: boolean;
    fetch: client.CustomFetch | undefined;
  };
};

/**
 * Sign in with a GitHub OAuth app. GitHub issues no ID token, so the account is the numeric user
 * ID from `GET /user`, reported with the issuer `https://github.com`. The login from the same
 * answer goes to `resolveAccount` for display only, since it can change and be taken by somebody
 * else. Email is read only with `email: true`.
 */
export function github(options: {
  clientId: string;
  clientSecret: string;
  /**
   * Ask for GitHub's `user:email` scope and hand `resolveAccount` the person's primary verified
   * address. A sign-in never fails because the address is missing or could not be read.
   * @default false
   */
  email?: boolean;
  fetch?: client.CustomFetch;
}): GithubProvider {
  return {
    [githubBrand]: {
      clientId: options.clientId,
      clientSecret: options.clientSecret,
      email: options.email === true,
      fetch: options.fetch,
    },
  };
}

const isGithub = (provider: BrowserSignInOptions['provider']): provider is GithubProvider =>
  typeof provider === 'object' && provider !== null && githubBrand in provider;

function githubConfiguration(registration: GithubProvider[typeof githubBrand]) {
  const configuration = new client.Configuration(
    {
      issuer: githubAuthorizationIssuer,
      authorization_endpoint: 'https://github.com/login/oauth/authorize',
      token_endpoint: 'https://github.com/login/oauth/access_token',
    },
    registration.clientId,
    { client_secret: registration.clientSecret },
    client.ClientSecretPost(registration.clientSecret),
  );
  if (registration.fetch) configuration[client.customFetch] = registration.fetch;
  return configuration;
}

const githubGet = (configuration: client.Configuration, accessToken: string, url: string) =>
  client.fetchProtectedResource(
    configuration,
    accessToken,
    new URL(url),
    'GET',
    null,
    new Headers({ accept: 'application/vnd.github+json', 'user-agent': githubUserAgent }),
  );

async function githubIdentity(configuration: client.Configuration, accessToken: string) {
  const response = await githubGet(configuration, accessToken, githubUserUrl);
  if (!response.ok) throw new Error('Invalid identity');
  const user = (await response.json()) as { id?: unknown; login?: unknown } | null;
  const id = user?.id;
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0)
    throw new Error('Invalid identity');
  const login = user?.login;
  return {
    identity: { issuer: githubIssuer, subject: String(id) },
    login:
      typeof login === 'string' && login && login.length <= githubLoginLength ? login : undefined,
  };
}

/**
 * The person's primary verified address. `scope` is what the token response says was granted, since
 * a person can grant less than was asked; GitHub separates scopes with commas. It never rejects.
 */
async function githubEmail(
  registration: GithubProvider[typeof githubBrand],
  accessToken: string,
  scope: string | undefined,
): Promise<GithubEmail> {
  if (
    scope !== undefined &&
    !scope.split(/[\s,]+/).some((granted) => granted === githubEmailScope || granted === 'user')
  )
    return { status: 'none' };
  try {
    // A configuration of its own, so the shorter wait does not reach the sign-in's other requests.
    const configuration = githubConfiguration(registration);
    configuration.timeout = githubEmailTimeout;
    const response = await githubGet(configuration, accessToken, githubEmailsUrl);
    if (!response.ok) return { status: 'unreadable' };
    const emails: unknown = await response.json();
    if (!Array.isArray(emails)) return { status: 'unreadable' };
    const primary = emails.find(
      (entry: { primary?: unknown } | null) => entry?.primary === true,
    ) as { email?: unknown; verified?: unknown } | undefined;
    if (primary?.verified !== true) return { status: 'none' };
    if (typeof primary.email !== 'string' || !primary.email) return { status: 'unreadable' };
    return { status: 'verified', address: primary.email };
  } catch {
    return { status: 'unreadable' };
  }
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const encode = (value: unknown) => encoder.encode(JSON.stringify(value));
const token = () => client.randomState();
const digest = async (value: string) => {
  const hash = await crypto.subtle.digest('SHA-256', encoder.encode(value));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
};
const cookie = (request: Request, name: string) => readCookie(request.headers.get('cookie'), name);
const header = (name: string, value: string, maxAge: number, secure: boolean) =>
  `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
const redirect = (location: string, cookies: string[]) => {
  const headers = new Headers({ location, 'cache-control': 'private, no-store' });
  for (const value of cookies) headers.append('set-cookie', value);
  return new Response(null, { status: 303, headers });
};

/** Create a Fetch service backed by shared, atomic storage and app-owned identity policy. */
export function createBrowserSignIn(options: BrowserSignInOptions) {
  options = { ...options };
  const origin = new URL(options.publicOrigin);
  if (
    origin.origin !== options.publicOrigin ||
    (origin.protocol !== 'https:' &&
      !(
        origin.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)
      ))
  )
    throw new TypeError('publicOrigin must be a secure origin or loopback');
  if (!/^[a-zA-Z0-9_-]+$/.test(options.cookieName)) throw new TypeError('Invalid cookie name');
  if (!options.storage.capabilities().conditionalBatch || !options.storage.conditionalBatch)
    throw new TypeError('Atomic conditional storage is required');
  const secure = origin.protocol === 'https:';
  const githubRegistration = isGithub(options.provider) ? options.provider[githubBrand] : undefined;
  let configuredProvider: Promise<client.Configuration> | undefined;
  const provider = () =>
    (configuredProvider ??= Promise.resolve(
      githubRegistration
        ? githubConfiguration(githubRegistration)
        : typeof options.provider === 'function'
          ? options.provider()
          : (options.provider as Promise<client.Configuration>),
    ).then((configuration) => {
      if (!githubRegistration) client.enableNonRepudiationChecks(configuration);
      return configuration;
    }));
  const prefix = `browser-sign-in:${options.cookieName}:`;
  const sessionKey = async (credential: string) => `${prefix}session:${await digest(credential)}`;
  const transactionKey = (state: string) => `${prefix}transaction:${state}`;
  const transactionCookie = (state: string) => `${options.cookieName}_login_${state}`;
  const csrfFor = (credential: string) => digest(`csrf:${credential}`);

  async function resolveSession(request: Request) {
    const credential = cookie(request, options.cookieName);
    if (!credential) return null;
    const key = await sessionKey(credential);
    const raw = await options.storage.get(key);
    if (!raw) return null;
    const session = JSON.parse(decoder.decode(raw)) as Session;
    if (session.expires <= Date.now()) return null;
    const membership = await options.resolveMembership({
      subjectId: session.subjectId,
      workspaceId: session.workspaceId,
    });
    if (!membership || membership.workspaceId !== session.workspaceId) return null;
    return { session, membership, credential };
  }

  async function currentSession(request: Request) {
    const resolved = await resolveSession(request);
    if (!resolved) return null;
    const { session, membership, credential } = resolved;
    return {
      subjectId: session.subjectId,
      workspaceId: session.workspaceId,
      membership,
      csrfToken: await csrfFor(credential),
    };
  }

  async function validWrite(request: Request) {
    request = new Request(request);
    if (request.headers.get('origin') !== origin.origin) return false;
    const credential = cookie(request, options.cookieName);
    if (!credential || !(await currentSession(request))) return false;
    return request.headers.get('x-csrf-token') === (await csrfFor(credential));
  }

  async function startSignIn(
    request: Request,
    returnTo = new URL(request.url).pathname + new URL(request.url).search,
  ) {
    let destination = new URL('/', origin);
    try {
      const candidate = new URL(returnTo, origin);
      if (candidate.origin === origin.origin) destination = candidate;
    } catch {
      /* Use the safe default. */
    }
    const state = token(),
      binding = token(),
      nonce = token(),
      verifier = client.randomPKCECodeVerifier();
    const transaction: Transaction = {
      verifier,
      nonce,
      binding: await digest(binding),
      returnTo: destination.href,
      expires: Date.now() + 600_000,
    };
    const key = transactionKey(state);
    if (
      !(await storageConditionalBatch(
        options.storage,
        [{ key, expectedValue: null }],
        [{ type: 'put', key, value: encode(transaction) }],
      ))
    )
      throw new Error('Transaction collision');
    const configuration = await provider();
    const url = client.buildAuthorizationUrl(configuration, {
      redirect_uri: new URL('/auth/callback', origin).href,
      response_type: 'code',
      state,
      ...(githubRegistration
        ? githubRegistration.email
          ? { scope: githubEmailScope }
          : {}
        : { scope: 'openid', nonce }),
      code_challenge: await client.calculatePKCECodeChallenge(verifier),
      code_challenge_method: 'S256',
    });
    return redirect(url.href, [header(transactionCookie(state), binding, 600, secure)]);
  }

  async function refuse(request: Request, state: string, reason: SignInRefusal) {
    if (!options.onRefused) throw new Error('No membership');
    const custom = await options.onRefused(request, reason);
    const headers = new Headers(custom.headers);
    headers.append('set-cookie', header(transactionCookie(state), '', 0, secure));
    return new Response(custom.body, {
      status: custom.status,
      statusText: custom.statusText,
      headers,
    });
  }

  async function callback(request: Request) {
    const url = new URL(request.url);
    // Mounts remove their prefix; the issuer must receive the registered public callback URI.
    url.pathname = '/auth/callback';
    const state = url.searchParams.get('state');
    if (!state || !/^[a-zA-Z0-9_-]{20,100}$/.test(state))
      return new Response('Invalid sign-in', { status: 400 });
    const binding = cookie(request, transactionCookie(state));
    const key = transactionKey(state);
    const raw = await options.storage.get(key);
    if (!binding || !raw) return new Response('Invalid sign-in', { status: 400 });
    const transaction = JSON.parse(decoder.decode(raw)) as Transaction;
    if (transaction.expires <= Date.now() || transaction.binding !== (await digest(binding)))
      return new Response('Invalid sign-in', { status: 400 });
    if (
      !(await storageConditionalBatch(
        options.storage,
        [{ key, expectedValue: raw }],
        [{ type: 'delete', key }],
      ))
    )
      return new Response('Invalid sign-in', { status: 400 });
    try {
      const configuration = await provider();
      const result = await client.authorizationCodeGrant(configuration, url, {
        expectedState: state,
        pkceCodeVerifier: transaction.verifier,
        ...(githubRegistration ? {} : { expectedNonce: transaction.nonce }),
      });
      let identity: Identity;
      let contact: GithubContact | undefined;
      if (githubRegistration) {
        if (typeof result.access_token !== 'string' || !result.access_token)
          throw new Error('Invalid identity');
        const user = await githubIdentity(configuration, result.access_token);
        identity = user.identity;
        contact = user.login === undefined ? {} : { login: user.login };
        if (githubRegistration.email)
          contact.email = await githubEmail(githubRegistration, result.access_token, result.scope);
      } else {
        const claims = result.claims();
        if (
          !claims ||
          typeof claims.sub !== 'string' ||
          !claims.sub ||
          typeof claims.iss !== 'string'
        )
          throw new Error('Invalid identity');
        identity = { issuer: claims.iss, subject: claims.sub };
      }
      const subjectId = await (contact
        ? options.resolveAccount(identity, contact)
        : options.resolveAccount(identity));
      if (!subjectId) return await refuse(request, state, 'account');
      const membership = await options.resolveMembership({
        subjectId,
        workspaceId: options.workspaceId,
      });
      if (!membership || membership.workspaceId !== options.workspaceId)
        return await refuse(request, state, 'membership');
      const credential = token();
      const session: Session = {
        subjectId,
        workspaceId: options.workspaceId,
        expires: Date.now() + 86_400_000,
        consentBinding: token(),
      };
      const sessionStorageKey = await sessionKey(credential);
      if (
        !(await storageConditionalBatch(
          options.storage,
          [{ key: sessionStorageKey, expectedValue: null }],
          [{ type: 'put', key: sessionStorageKey, value: encode(session) }],
        ))
      )
        throw new Error('Session collision');
      return redirect(transaction.returnTo, [
        header(options.cookieName, credential, 86400, secure),
        header(transactionCookie(state), '', 0, secure),
      ]);
    } catch {
      return new Response('Invalid sign-in', {
        status: 400,
        headers: {
          'cache-control': 'private, no-store',
          'set-cookie': header(transactionCookie(state), '', 0, secure),
        },
      });
    }
  }

  async function fetch(request: Request) {
    request = new Request(request);
    const url = new URL(request.url);
    if (url.origin !== origin.origin) return new Response('Invalid origin', { status: 400 });
    const path = url.pathname.startsWith('/auth/')
      ? url.pathname.slice('/auth'.length)
      : url.pathname;
    if (path === '/sign-in' && request.method === 'GET')
      return startSignIn(request, url.searchParams.get('returnTo') ?? '/');
    if (path === '/callback' && request.method === 'GET') return callback(request);
    if (path === '/sign-out' && request.method === 'POST') {
      const credential = cookie(request, options.cookieName);
      if (!(await validWrite(request))) return new Response('Forbidden', { status: 403 });
      await options.storage.delete(await sessionKey(credential!));
      return redirect('/', [header(options.cookieName, '', 0, secure)]);
    }
    return new Response('Not Found', { status: 404 });
  }
  return {
    fetch,
    currentSession,
    startSignIn,
    validWrite,
    consentBinding: async (request: Request) => {
      const resolved = await resolveSession(request);
      return resolved?.session.consentBinding ?? null;
    },
    oauthIdentity: <Principal extends { delegableScopes: string[] }>(
      store: { usesStorage(storage: Storage): boolean },
      principalForGrant: (identity: {
        subject: string;
        tenant: string;
      }) => Promise<Principal | null>,
      identityOptions: {
        /**
         * The tenant of the session that belongs to `account`, the account `resolveAccount`
         * returned. Without it, every session's tenant is the configured `workspaceId`.
         */
        tenantFor?: (account: string) => string | Promise<string>;
      } = {},
    ) => {
      const tenantFor = identityOptions.tenantFor;
      if (!store.usesStorage(options.storage))
        throw new TypeError('Browser and OAuth must use the same atomic storage namespace');
      return {
        assertStore: (candidate: { usesStorage(storage: Storage): boolean }) => {
          if (candidate !== store)
            throw new TypeError('Browser and OAuth must use the same atomic storage namespace');
        },
        session: async (request: Request) => {
          const resolved = await resolveSession(request);
          if (!resolved) return null;
          return {
            subject: resolved.session.subjectId,
            tenant: tenantFor
              ? await tenantFor(resolved.session.subjectId)
              : resolved.session.workspaceId,
            binding: resolved.session.consentBinding,
            stillSignedIn: async () => (await resolveSession(request)) !== null,
          };
        },
        signIn: startSignIn,
        principalForGrant,
      };
    },
  };
}
