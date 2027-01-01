import type { CustomFetch } from 'openid-client';
import * as client from 'openid-client';

import {
  isSecureOrLoopback,
  providerImplementation,
  type GithubContact,
  type GithubEmail,
  type Identity,
  type Provider,
  type ProviderImplementation,
  type SignedIn,
  type SignInAttempt,
} from './provider-implementation.ts';

export type { GithubContact, GithubEmail, Identity, Provider } from './provider-implementation.ts';

/** The issuer of every Google account. Applications store it, so it never changes. */
export const GOOGLE_ISSUER = 'https://accounts.google.com';
/** The issuer of every GitHub account. Applications store it, so it never changes. */
export const GITHUB_ISSUER = 'https://github.com';

/** Options of {@link google}. */
export type GoogleOptions = {
  /** The client ID of the registration at Google. */
  clientId: string;
  /** The client secret of the registration at Google. */
  clientSecret: string;
  /** The name on a button. Defaults to `Google`. */
  label?: string;
  /** Sends every request to Google. Defaults to the global `fetch`. */
  fetch?: CustomFetch;
};

/** Options of {@link github}. */
export type GithubOptions = {
  /** The client ID of the OAuth app. */
  clientId: string;
  /** The client secret of the OAuth app. */
  clientSecret: string;
  /**
   * Asks for `user:email` and reports the primary verified address in `contact`. A sign-in never
   * fails because the address is missing or could not be read. Defaults to `false`.
   */
  email?: boolean;
  /** The name on a button. Defaults to `GitHub`. */
  label?: string;
  /** Sends every request to GitHub. Defaults to the global `fetch`. */
  fetch?: CustomFetch;
};

/** Options of {@link oidc}. */
export type OidcOptions = {
  /** The issuer's address, which is discovered. */
  issuer: string;
  /** The client ID of the registration at the service. */
  clientId: string;
  /** The client secret of the registration at the service. */
  clientSecret: string;
  /** The name on a button. Defaults to the issuer's host. */
  label?: string;
  /** Takes this service's word for a verified address. Defaults to `false`. */
  trustEmail?: boolean;
  /** Set when this service signs people in through others, and before anyone's first sign-in. */
  upstream?: Upstream;
  /** Sends every request to the service. Defaults to the global `fetch`. */
  fetch?: CustomFetch;
};

/** The issuers a service that signs people in through others may speak for. */
export type Upstream = {
  /** The original issuers this service may speak for. Compared exactly. */
  issuers: readonly string[];
  /**
   * Reads the original issuer and account id from the claims of the verified ID token. A sign-in
   * is refused when it throws, names an issuer that isn't listed, or returns no usable id.
   */
  read: (claims: Readonly<Record<string, unknown>>) => { issuer: unknown; accountId: unknown };
};

/** Options of {@link oauth2}. */
export type Oauth2Options = {
  /** Stored with every account, so it never changes. */
  issuer: string;
  /** What the callback's `iss` must be, when that differs from `issuer`. */
  callbackIssuer?: string;
  /** Where the browser goes to sign in: an `https:` address, or `http:` on loopback. */
  authorizationEndpoint: string;
  /** Where the code is exchanged: an `https:` address, or `http:` on loopback. */
  tokenEndpoint: string;
  /** The client ID of the registration at the service. */
  clientId: string;
  /** The client secret of the registration at the service. */
  clientSecret: string;
  /** How the token request sends the secret. Defaults to `body`. */
  clientAuthentication?: 'body' | 'basic';
  /** The scopes to ask for. Defaults to none. */
  scopes?: readonly string[];
  /** The name on a button. */
  label: string;
  /**
   * Returns the account's id at the service, which must never change or be given to another
   * person. A sign-in is refused when it throws, or returns anything but a well-formed string of
   * 1 to 255 characters that isn't all white space.
   */
  accountId: (answer: {
    /** The access token the service issued for this person. */
    accessToken: string;
    /** The provider's `fetch`, or the global one. It follows no redirect unless `redirect` is set. */
    fetch: (input: string | URL, init?: RequestInit) => Promise<Response>;
  }) => Promise<string>;
  /** Sends the token request and `accountId`'s requests. Defaults to the global `fetch`. */
  fetch?: CustomFetch;
};

/** The longest address {@link normalizeEmail} accepts, in characters. */
const emailLength = 254;
/** The longest account id, in characters. OpenID Connect allows a `sub` the same length. */
const accountIdLength = 255;

/**
 * Puts an email address in the one form it is stored and compared in: ASCII spaces around it are
 * trimmed and ASCII letters lower-cased, and every other character is kept. Returns `null` for a
 * text that is longer than 254 characters after that, holds a space or a control character, is not
 * well-formed Unicode, or is not a name and a domain around one `@`.
 */
export function normalizeEmail(text: string): string | null {
  // White space outside ASCII is refused wherever it is, so `trim` only meets ASCII.
  if (!text.isWellFormed() || /[^\S\t\n\v\f\r ]/.test(text)) return null;
  const address = text.trim().replace(/[A-Z]+/g, (letters) => letters.toLowerCase());
  if (address.length > emailLength || /[\s\p{Cc}]/u.test(address)) return null;
  const parts = address.split('@');
  return parts.length === 2 && parts[0] && parts[1] ? address : null;
}

/** Whether `value` can be stored as an account id. It is never changed to make it one. */
const isAccountId = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.trim() !== '' &&
  value.length <= accountIdLength &&
  value.isWellFormed();

const createProvider = (implementation: ProviderImplementation): Provider => ({
  [providerImplementation]: implementation,
});

/** Parses an address that receives a secret or vouches for one. */
function secureUrl(address: string, name: string): URL {
  const url = new URL(address);
  if (!isSecureOrLoopback(url))
    throw new TypeError(`${name} must be an https: address, or http: on loopback`);
  return url;
}

/** The parameters every provider sends. `extra` adds the scope and the nonce. */
async function authorizationUrl(
  configuration: client.Configuration,
  attempt: SignInAttempt,
  redirectUri: string,
  extra: Record<string, string>,
): Promise<URL> {
  return client.buildAuthorizationUrl(configuration, {
    redirect_uri: redirectUri,
    response_type: 'code',
    state: attempt.state,
    ...extra,
    code_challenge: await client.calculatePKCECodeChallenge(attempt.verifier),
    code_challenge_method: 'S256',
  });
}

type OpenIdRegistration = {
  issuer: URL;
  /** The only `iss` a token may carry, when it is known without discovery. */
  tokenIssuer?: string;
  clientId: string;
  clientSecret: string;
  label: string;
  trustEmail: boolean;
  upstream?: Upstream;
  fetch: CustomFetch | undefined;
};

function openIdProvider(registration: OpenIdRegistration): Provider {
  const { issuer, tokenIssuer, trustEmail, upstream, fetch } = registration;
  const scope = trustEmail ? 'openid email' : 'openid';
  let configuration: client.Configuration | undefined;
  // Only a successful discovery is kept, so a service that was down is asked again.
  const configure = async () => (configuration ??= await discover());

  async function discover(): Promise<client.Configuration> {
    const discovered = await client.discovery(
      new URL(issuer),
      registration.clientId,
      { client_secret: registration.clientSecret, [client.clockTolerance]: 0 },
      undefined,
      {
        execute: [
          client.enableNonRepudiationChecks,
          ...(issuer.protocol === 'http:' ? [client.allowInsecureRequests] : []),
        ],
        ...(fetch === undefined ? {} : { [client.customFetch]: fetch }),
      },
    );
    const metadata = discovered.serverMetadata();
    if (new URL(metadata.issuer).origin !== issuer.origin)
      throw new Error("The discovered issuer must have the configured issuer's origin");
    // An endpoint left empty is one the service doesn't have.
    for (const [name, address] of Object.entries(metadata))
      if (/_endpoint$|^jwks_uri$/.test(name) && typeof address === 'string' && address)
        secureUrl(address, name);
    return discovered;
  }

  return createProvider({
    label: registration.label,
    authorizationUrl: async (attempt, redirectUri) =>
      authorizationUrl(await configure(), attempt, redirectUri, { scope, nonce: attempt.nonce }),
    async identify(callback, attempt) {
      const result = await client.authorizationCodeGrant(await configure(), callback, {
        expectedState: attempt.state,
        expectedNonce: attempt.nonce,
        pkceCodeVerifier: attempt.verifier,
      });
      const claims = result.claims();
      if (!claims || (tokenIssuer !== undefined && claims.iss !== tokenIssuer))
        throw new Error('Invalid identity');
      const email =
        trustEmail && claims['email_verified'] === true && typeof claims['email'] === 'string'
          ? normalizeEmail(claims['email'])
          : null;
      let provider: unknown = claims.iss;
      let accountId: unknown = claims.sub;
      if (upstream) {
        ({ issuer: provider, accountId } = upstream.read(claims));
        if (typeof provider !== 'string' || !upstream.issuers.includes(provider))
          throw new Error('Invalid identity');
      }
      if (typeof provider !== 'string' || !isAccountId(accountId))
        throw new Error('Invalid identity');
      const account = { provider, accountId };
      return {
        identity:
          email === null
            ? { ...account, emailVerified: false }
            : { ...account, email, emailVerified: true },
      };
    },
  });
}

/**
 * Sign in with Google, through OpenID Connect. It asks for the scopes `openid email`, takes
 * Google's word for a verified address, and identifies the account by the ID token's `sub` under
 * {@link GOOGLE_ISSUER}.
 */
export function google(options: GoogleOptions): Provider {
  return openIdProvider({
    issuer: new URL(GOOGLE_ISSUER),
    tokenIssuer: GOOGLE_ISSUER,
    clientId: options.clientId,
    clientSecret: options.clientSecret,
    label: options.label ?? 'Google',
    trustEmail: true,
    fetch: options.fetch,
  });
}

/**
 * Sign in with any OpenID Connect service. The issuer is discovered at the first sign-in, and the
 * ID token's signature is verified. A sign-in is refused when the discovered issuer has another
 * origin than the configured one, or an endpoint is `http:` and not on loopback. Throws a
 * `TypeError` for an issuer that isn't an `https:` address or `http:` on loopback, for the address
 * of a discovery document, and for an `upstream` without issuers or with an empty one.
 */
export function oidc(options: OidcOptions): Provider {
  const issuer = secureUrl(options.issuer, 'issuer');
  // The discovered issuer is compared with this address, so it has to be the issuer's own.
  if (issuer.href.includes('/.well-known/'))
    throw new TypeError("issuer must be the issuer's address, not its discovery document's");
  let upstream: Upstream | undefined;
  if (options.upstream) {
    const { issuers, read } = options.upstream;
    if (!Array.isArray(issuers) || issuers.length === 0 || issuers.includes(''))
      throw new TypeError('upstream.issuers must list at least one issuer and no empty one');
    upstream = { issuers: [...issuers], read };
  }
  return openIdProvider({
    issuer,
    clientId: options.clientId,
    clientSecret: options.clientSecret,
    label: options.label ?? issuer.host,
    trustEmail: options.trustEmail === true,
    ...(upstream ? { upstream } : {}),
    fetch: options.fetch,
  });
}

type Oauth2Answer = Parameters<Oauth2Options['accountId']>[0] & {
  /** What the token response says was granted. */
  scope: string | undefined;
};

/** Form encoding as OAuth 2 asks for it, which keeps `-`, `_`, `.` and `*`. */
const formEncode = (text: string) => new URLSearchParams([['', text]]).toString().slice(1);

/** HTTP Basic. The client library's own helper also encodes characters some services compare raw. */
function basicAuthentication(clientId: string, clientSecret: string): client.ClientAuth {
  const credentials = btoa(`${formEncode(clientId)}:${formEncode(clientSecret)}`);
  return (_server, _client, _body, headers) => {
    headers.set('authorization', `Basic ${credentials}`);
  };
}

/**
 * The global `fetch`, or `custom` called with the same request in the shape it expects. A redirect
 * is answered as it is, unless the caller asks for another `redirect`.
 */
const accountFetch =
  (custom: CustomFetch | undefined): Oauth2Answer['fetch'] =>
  (input, init) => {
    const redirect = init?.redirect ?? 'manual';
    return custom
      ? custom(String(input), {
          ...init,
          method: init?.method ?? 'GET',
          headers: Object.fromEntries(new Headers(init?.headers)),
          body: (init?.body ?? null) as client.FetchBody,
          redirect,
        } as client.CustomFetchOptions)
      : fetch(input, { ...init, redirect });
  };

/** An OAuth 2 service without an ID token, whose `readAccount` may also report a contact. */
function oauth2Provider(
  options: Omit<Oauth2Options, 'accountId'>,
  readAccount: (answer: Oauth2Answer) => Promise<{ accountId: unknown; contact?: GithubContact }>,
): Provider {
  const { issuer, clientId, clientSecret, label } = options;
  if (typeof issuer !== 'string' || !issuer) throw new TypeError('issuer must not be empty');
  const authorizationEndpoint = secureUrl(options.authorizationEndpoint, 'authorizationEndpoint');
  const tokenEndpoint = secureUrl(options.tokenEndpoint, 'tokenEndpoint');
  const scope = (options.scopes ?? []).join(' ');
  const configuration = new client.Configuration(
    {
      issuer: options.callbackIssuer ?? issuer,
      authorization_endpoint: authorizationEndpoint.href,
      token_endpoint: tokenEndpoint.href,
    },
    clientId,
    { client_secret: clientSecret },
    options.clientAuthentication === 'basic'
      ? basicAuthentication(clientId, clientSecret)
      : client.ClientSecretPost(clientSecret),
  );
  if ([authorizationEndpoint, tokenEndpoint].some((endpoint) => endpoint.protocol === 'http:'))
    client.allowInsecureRequests(configuration);
  if (options.fetch) configuration[client.customFetch] = options.fetch;
  const fetch = accountFetch(options.fetch);

  return createProvider({
    label,
    authorizationUrl: (attempt, redirectUri) =>
      authorizationUrl(configuration, attempt, redirectUri, scope ? { scope } : {}),
    async identify(callback, attempt): Promise<SignedIn> {
      const result = await client.authorizationCodeGrant(configuration, callback, {
        expectedState: attempt.state,
        pkceCodeVerifier: attempt.verifier,
      });
      const { accountId, contact } = await readAccount({
        accessToken: result.access_token,
        scope: result.scope,
        fetch,
      });
      if (!isAccountId(accountId)) throw new Error('Invalid identity');
      const identity: Identity = { provider: issuer, accountId, emailVerified: false };
      return contact ? { identity, contact } : { identity };
    },
  });
}

/**
 * Sign in with a service that speaks OAuth 2 without an ID token. `accountId` asks the service who
 * the person is. Its identities never have an address. Throws a `TypeError` for an endpoint that
 * isn't an `https:` address or `http:` on loopback.
 */
export function oauth2(options: Oauth2Options): Provider {
  const accountId = options.accountId;
  return oauth2Provider(options, async ({ accessToken, fetch }) => ({
    accountId: await accountId({ accessToken, fetch }),
  }));
}

/** The issuer GitHub's authorization server metadata publishes and its callback sends as `iss`. */
const githubAuthorizationIssuer = 'https://github.com/login/oauth';
const githubUserUrl = 'https://api.github.com/user';
// One page of the largest size, so the primary address is not missed behind a long list.
const githubEmailsUrl = 'https://api.github.com/user/emails?per_page=100';
const githubEmailScope = 'user:email';
/** How long a sign-in waits for the account, in milliseconds. */
const githubUserTimeout = 30_000;
/** How long a sign-in waits for the email address before it goes on without it, in milliseconds. */
const githubEmailTimeout = 5_000;
/** The longest login passed on to the application, in characters. */
const githubLoginLength = 255;

const githubGet = ({ accessToken, fetch }: Oauth2Answer, url: string, timeout: number) =>
  fetch(url, {
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${accessToken}`,
      'user-agent': 'lostgradient-credentials',
    },
    signal: AbortSignal.timeout(timeout),
  });

async function githubUser(answer: Oauth2Answer): Promise<{ id: number; login?: string }> {
  const response = await githubGet(answer, githubUserUrl, githubUserTimeout);
  if (!response.ok) throw new Error('Invalid identity');
  const user = (await response.json()) as { id?: unknown; login?: unknown } | null;
  const id = user?.id;
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0)
    throw new Error('Invalid identity');
  const login = user?.login;
  return typeof login === 'string' && login && login.length <= githubLoginLength
    ? { id, login }
    : { id };
}

/**
 * The person's primary verified address. The token response's `scope` says what was granted, since
 * a person can grant less than was asked; GitHub separates scopes with commas. It never rejects.
 */
async function githubEmail(answer: Oauth2Answer): Promise<GithubEmail> {
  if (
    answer.scope !== undefined &&
    !answer.scope
      .split(/[\s,]+/)
      .some((granted) => granted === githubEmailScope || granted === 'user')
  )
    return { status: 'none' };
  try {
    const response = await githubGet(answer, githubEmailsUrl, githubEmailTimeout);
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

/**
 * Sign in with a GitHub OAuth app. GitHub issues no ID token, so the account is the numeric user
 * ID from `GET /user`, under {@link GITHUB_ISSUER}. The login from the same answer goes to the
 * application as a {@link GithubContact}, for display only, since it can change and be taken by
 * somebody else. The identity never has an address; with `email: true` the contact does.
 */
export function github(options: GithubOptions): Provider {
  const email = options.email === true;
  return oauth2Provider(
    {
      issuer: GITHUB_ISSUER,
      callbackIssuer: githubAuthorizationIssuer,
      authorizationEndpoint: 'https://github.com/login/oauth/authorize',
      tokenEndpoint: 'https://github.com/login/oauth/access_token',
      clientId: options.clientId,
      clientSecret: options.clientSecret,
      scopes: email ? [githubEmailScope] : [],
      label: options.label ?? 'GitHub',
      ...(options.fetch ? { fetch: options.fetch } : {}),
    },
    async (answer) => {
      const user = await githubUser(answer);
      const contact: GithubContact = user.login === undefined ? {} : { login: user.login };
      if (email) contact.email = await githubEmail(answer);
      return { accountId: String(user.id), contact };
    },
  );
}
