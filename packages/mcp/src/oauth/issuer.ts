import { sha256HexSync, timingSafeEqualHex } from '@lostgradient/cryptography';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { VerifiedGrant } from '../http.ts';
import { OAuthStore, type OAuthClient } from '../oauth-store.ts';
import type { OAuthAdmission } from './admission.ts';
import {
  fetchClientIdMetadataDocument,
  type ClientMetadataDocumentFetchDependencies,
} from './client-metadata-documents.ts';
import {
  isHttpsOrLoopback,
  isValidClientName,
  isValidRedirectUri,
  loopbackHosts,
} from './security-utilities.ts';

/**
 * Looks the signed-in session up again. An approval is written first and can be redeemed only when
 * this then answers `true`, so a session that ended before the look approves nothing.
 */
type StillSignedIn = () => Promise<boolean>;
type Identity = {
  subject: string;
  tenant: string;
  binding: string;
  /** When the person last proved who they are, in epoch milliseconds. The issuer does not read it. */
  signedInAt?: number;
  stillSignedIn: StillSignedIn;
};
type Options = {
  issuer: string;
  resource: string;
  scopes: string[];
  startingScopes: string[];
  scopeDescriptions: Record<string, string>;
  store: OAuthStore;
  identity: {
    assertStore?(store: OAuthStore): void;
    session(request: Request): Promise<Identity | null>;
    signIn(request: Request): Promise<Response>;
    principalForGrant(identity: {
      subject: string;
      tenant: string;
    }): Promise<{ delegableScopes: string[] } | null>;
  };
  /** Shared endpoint budgets, checked before processing. */
  admission?: OAuthAdmission;
  notifyGrantRevoked?: (grantId: string) => Promise<void>;
  /**
   * Receives a failure of the `notifyGrantRevoked` that a reused refresh token causes, which the
   * client's answer does not wait for. Defaults to `console.error`.
   */
  reportError?: (error: unknown) => void;
  /** Clock for recording grant use, in epoch milliseconds. Defaults to `Date.now`. */
  now?: () => number;
  /**
   * Dependencies for resolving and fetching a URL-form client ID metadata document.
   * Under workerd the default is `createDnsOverHttpsLookup()`, which resolves the complete A and
   * AAAA set over DNS over HTTPS (the hostname goes to the DNS endpoint's operator); elsewhere it
   * is the system resolver. A supplied `lookupImpl` is always used as given and must return the
   * complete address set.
   */
  clientMetadataDocumentFetch?: ClientMetadataDocumentFetchDependencies;
  /** Opts in to the OAuth 2.0 device authorization grant (RFC 8628). */
  deviceAuthorization?: DeviceAuthorization;
};
type DeviceAuthorization = {
  /** The application's `https:` or loopback page where a signed-in member enters the code. */
  verificationUri: string;
  /** The issuer scopes a device may ask for. */
  permittedScopes: string[];
  /** 60 to 1800, default 600. */
  codeLifetimeSeconds?: number;
  /** Seconds between polls, 1 to 60, default 5. */
  intervalSeconds?: number;
  /** At least 16 distinct `A-Z0-9` characters and 6 to 16 of them, by default 8 consonants. */
  userCode?: { alphabet?: string; length?: number };
};
const deviceGrant = 'urn:ietf:params:oauth:grant-type:device_code';
const deviceAuthorizationSchema = z.object({
  verificationUri: z
    .string()
    .refine(
      (value) =>
        !value.includes('?') &&
        !value.includes('#') &&
        URL.canParse(value) &&
        isHttpsOrLoopback(new URL(value)),
    ),
  permittedScopes: z.array(z.string()).min(1),
  codeLifetimeSeconds: z.number().int().min(60).max(1800).default(600),
  intervalSeconds: z.number().int().min(1).max(60).default(5),
  userCode: z
    .object({
      // Distinct characters, so a uniform draw over them is uniform over codes.
      alphabet: z
        .string()
        .regex(/^[A-Z0-9]{16,}$/)
        .refine((value) => new Set(value).size === value.length)
        .default('BCDFGHJKLMNPQRSTVWXZ'),
      length: z.number().int().min(6).max(16).default(8),
    })
    .prefault({}),
});
/** Checks the shape and ranges, and returns a copy with the defaults filled in. */
function parseDeviceAuthorization(value: DeviceAuthorization | undefined) {
  if (value === undefined) return undefined;
  const parsed = deviceAuthorizationSchema.safeParse(value);
  if (!parsed.success) throw new TypeError('Invalid OAuth configuration');
  return parsed.data;
}
/** A code drawn without modulo bias, grouped in fours. */
function drawUserCode({ alphabet, length }: { alphabet: string; length: number }): string {
  let code = '';
  for (let index = 0; index < length; index += 1) {
    if (index > 0 && index % 4 === 0) code += '-';
    code += alphabet.charAt(randomInt(alphabet.length));
  }
  return code;
}
type SessionIdentity = {
  subject: string;
  tenant: string;
  stillSignedIn?: StillSignedIn;
};
/** Copies a caller's session identity before anything awaits. */
function snapshotIdentity<T extends SessionIdentity>(identity: T) {
  return { ...identity, stillSignedIn: identity.stillSignedIn?.bind(identity) };
}
/** An approval needs the second look, so leaving it out is an error rather than a skipped check. */
function requireStillSignedIn(stillSignedIn: StillSignedIn | undefined): StillSignedIn {
  if (typeof stillSignedIn !== 'function')
    throw new TypeError('An approval needs identity.stillSignedIn');
  return stillSignedIn;
}
/** Takes the second look, and discards what was written unless the session is still signed in. */
async function lookAgain(
  stillSignedIn: StillSignedIn,
  discard: () => Promise<void>,
): Promise<boolean> {
  let live = false;
  try {
    live = await stillSignedIn();
  } finally {
    if (!live) await discard();
  }
  return live;
}
const lastUseWindow = 60_000;
const random = () => randomBytes(32).toString('base64url');
const digest = (value: string) => sha256HexSync(value);
const escape = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
const json = (payload: unknown, status = 200) =>
  Response.json(payload, { status, headers: { 'cache-control': 'no-store' } });
const error = (name: string, status = 400) => json({ error: name }, status);
/**
 * RFC 8252 section 7.3: a loopback redirect matches its registration with the port ignored.
 * Every other redirect URI is an exact match.
 */
function redirectUriMatches(registered: string, requested: string): boolean {
  if (registered === requested) return true;
  if (!isValidRedirectUri(requested) || !isValidRedirectUri(registered)) return false;
  const left = new URL(registered);
  const right = new URL(requested);
  return (
    left.protocol === 'http:' &&
    right.protocol === 'http:' &&
    loopbackHosts.includes(left.hostname) &&
    left.hostname === right.hostname &&
    left.pathname === right.pathname &&
    left.search === right.search
  );
}
const registration = z.object({
  client_name: z.string().min(1).max(200).refine(isValidClientName).default('Unknown Client'),
  // Required unless the client's only flow is the device grant; `register` checks that.
  redirect_uris: z.array(z.string().max(2048).refine(isValidRedirectUri)).min(1).max(10).optional(),
  grant_types: z
    .array(z.enum(['authorization_code', 'refresh_token', deviceGrant]))
    .max(5)
    .default(['authorization_code', 'refresh_token']),
  response_types: z.array(z.literal('code')).max(5).default(['code']),
  token_endpoint_auth_method: z.enum(['none', 'client_secret_post']).default('client_secret_post'),
  application_type: z.enum(['web', 'native']).optional(),
});

async function body(request: Request, type: string): Promise<string | null> {
  if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== type)
    return null;
  if (Number(request.headers.get('content-length')) > 16384 || !request.body) return null;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    size += part.value.length;
    if (size > 16384) {
      await reader.cancel();
      return null;
    }
    chunks.push(part.value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

function parameters(value: string): URLSearchParams | null {
  const result = new URLSearchParams(value);
  for (const name of result.keys()) if (result.getAll(name).length !== 1) return null;
  return result;
}

type HostedProfileOptions<T extends { delegableScopes: string[] }> = {
  identity: Omit<Options['identity'], 'principalForGrant'> & {
    principalForGrant(identity: { subject: string; tenant: string }): Promise<T | null>;
  };
  stores: OAuthStore;
  defaultScopes: string[];
  scopeDescriptions: Record<string, string>;
  /** Shared endpoint budgets, checked before processing. */
  admission?: OAuthAdmission;
  notifyGrantRevoked?: (grantId: string) => Promise<void>;
  /**
   * Receives a failure of the `notifyGrantRevoked` that a reused refresh token causes, which the
   * client's answer does not wait for. Defaults to `console.error`.
   */
  reportError?: (error: unknown) => void;
  now?: () => number;
  clientMetadataDocumentFetch?: ClientMetadataDocumentFetchDependencies;
  subscribeGrantRevocation?: (grantId: string, listener: () => void) => () => void;
  deviceAuthorization?: DeviceAuthorization;
};

type HostedProfile<T> = {
  /** Present exactly when the device authorization grant is configured. */
  deviceAuthorization?: true;
  configure(options: {
    origin: string;
    resourcePath: string;
    scopes: string[];
    additionalScopes?: Record<string, string>;
  }): ReturnType<typeof createHostedOAuth> & {
    issuer: string;
    handle(request: Request): Promise<Response>;
    verifyAccessToken(token: string): Promise<VerifiedGrant | null>;
    resolvePrincipal(grant: VerifiedGrant): Promise<T | null>;
    subscribeGrantRevocation?: (grantId: string, listener: () => void) => () => void;
  };
};
export function hostedOAuth(configuration: Options): ReturnType<typeof createHostedOAuth>;
export function hostedOAuth<T extends { delegableScopes: string[] }>(
  configuration: HostedProfileOptions<T>,
): HostedProfile<T>;
export function hostedOAuth<T extends { delegableScopes: string[] }>(
  configuration: Options | HostedProfileOptions<T>,
): ReturnType<typeof createHostedOAuth> | HostedProfile<T> {
  if ('issuer' in configuration) return createHostedOAuth(configuration);
  const deviceAuthorization = parseDeviceAuthorization(configuration.deviceAuthorization);
  const profile = {
    stores: configuration.stores,
    admission: configuration.admission,
    defaultScopes: [...configuration.defaultScopes],
    scopeDescriptions: { ...configuration.scopeDescriptions },
    ...(configuration.clientMetadataDocumentFetch === undefined
      ? {}
      : { clientMetadataDocumentFetch: { ...configuration.clientMetadataDocumentFetch } }),
    ...(configuration.notifyGrantRevoked === undefined
      ? {}
      : { notifyGrantRevoked: configuration.notifyGrantRevoked.bind(configuration) }),
    ...(configuration.reportError === undefined
      ? {}
      : { reportError: configuration.reportError.bind(configuration) }),
    ...(configuration.subscribeGrantRevocation === undefined
      ? {}
      : { subscribeGrantRevocation: configuration.subscribeGrantRevocation.bind(configuration) }),
    ...(configuration.now === undefined ? {} : { now: configuration.now }),
    identity: {
      ...(configuration.identity.assertStore === undefined
        ? {}
        : { assertStore: configuration.identity.assertStore.bind(configuration.identity) }),
      session: configuration.identity.session.bind(configuration.identity),
      signIn: configuration.identity.signIn.bind(configuration.identity),
      principalForGrant: configuration.identity.principalForGrant.bind(configuration.identity),
    },
  };
  return {
    ...(deviceAuthorization === undefined ? {} : { deviceAuthorization: true as const }),
    configure({
      origin,
      resourcePath,
      scopes,
      additionalScopes,
    }: {
      origin: string;
      resourcePath: string;
      scopes: string[];
      additionalScopes?: Record<string, string>;
    }) {
      if (
        Object.keys(profile.scopeDescriptions).some((scope) => !scopes.includes(scope)) ||
        scopes.some((scope) => !Object.hasOwn(profile.scopeDescriptions, scope))
      )
        throw new TypeError('Scope descriptions must match the catalog');
      const additional = additionalScopes === undefined ? {} : { ...additionalScopes };
      for (const [name, description] of Object.entries(additional))
        if (
          scopes.includes(name) ||
          !/^[\x21\x23-\x5B\x5D-\x7E]+$/.test(name) ||
          typeof description !== 'string' ||
          description.trim() === ''
        )
          throw new TypeError('Invalid OAuth configuration');
      const issuer = createHostedOAuth({
        issuer: origin,
        resource: new URL(resourcePath, origin).href,
        scopes: [...scopes, ...Object.keys(additional)],
        startingScopes: profile.defaultScopes,
        scopeDescriptions: { ...profile.scopeDescriptions, ...additional },
        store: profile.stores,
        ...(profile.admission === undefined ? {} : { admission: profile.admission }),
        identity: profile.identity,
        ...(profile.clientMetadataDocumentFetch === undefined
          ? {}
          : { clientMetadataDocumentFetch: profile.clientMetadataDocumentFetch }),
        ...(profile.notifyGrantRevoked === undefined
          ? {}
          : { notifyGrantRevoked: profile.notifyGrantRevoked }),
        ...(profile.reportError === undefined ? {} : { reportError: profile.reportError }),
        ...(profile.now === undefined ? {} : { now: profile.now }),
        ...(deviceAuthorization === undefined ? {} : { deviceAuthorization }),
      });
      return {
        ...issuer,
        issuer: origin,
        ...(profile.subscribeGrantRevocation === undefined
          ? {}
          : { subscribeGrantRevocation: profile.subscribeGrantRevocation }),
        resolvePrincipal(grant: VerifiedGrant) {
          return grant.tenant === undefined
            ? Promise.resolve(null)
            : profile.identity.principalForGrant({
                subject: grant.subject,
                tenant: grant.tenant,
              });
        },
      };
    },
  };
}

function createHostedOAuth(configuration: Options) {
  const device = parseDeviceAuthorization(configuration.deviceAuthorization);
  configuration.identity.assertStore?.(configuration.store);
  const options = {
    ...configuration,
    scopes: [...configuration.scopes],
    startingScopes: [...configuration.startingScopes],
    scopeDescriptions: { ...configuration.scopeDescriptions },
    identity: {
      session: configuration.identity.session.bind(configuration.identity),
      signIn: configuration.identity.signIn.bind(configuration.identity),
      principalForGrant: configuration.identity.principalForGrant.bind(configuration.identity),
    },
  };
  const issuer = new URL(options.issuer);
  const resource = new URL(options.resource);
  const prefix = issuer.pathname === '/' ? '' : issuer.pathname;
  if (
    !isHttpsOrLoopback(issuer) ||
    issuer.href.replace(/\/$/, '') !== options.issuer ||
    issuer.search ||
    issuer.hash ||
    issuer.username ||
    issuer.password ||
    !isHttpsOrLoopback(resource) ||
    resource.username ||
    resource.password ||
    resource.hash ||
    options.scopes.some((scope) => !/^[\x21\x23-\x5B\x5D-\x7E]+$/.test(scope)) ||
    options.startingScopes.some((scope) => !options.scopes.includes(scope)) ||
    device?.permittedScopes.some((scope) => !options.scopes.includes(scope))
  )
    throw new TypeError('Invalid OAuth configuration');
  const clock = options.now ?? (() => Date.now());
  const clientFor = async (id: string): Promise<OAuthClient | null> => {
    const saved = await options.store.getClient(id);
    if (saved) return saved.issuer === options.issuer ? saved : null;
    const document = await fetchClientIdMetadataDocument(id, options.clientMetadataDocumentFetch);
    return document
      ? {
          issuer: options.issuer,
          clientId: document.clientId,
          name: document.clientName,
          redirectUris: document.redirectUris,
          grantTypes: document.grantTypes,
          authentication: 'none',
          secretHash: null,
          secretExpiresAt: null,
        }
      : null;
  };
  const authenticate = async (form: URLSearchParams): Promise<OAuthClient | null> => {
    const client = await clientFor(form.get('client_id') ?? '');
    if (!client) return null;
    const secret = form.get('client_secret');
    if (client.authentication === 'none') return secret === null ? client : null;
    if (
      !secret ||
      !client.secretHash ||
      (client.secretExpiresAt !== null && client.secretExpiresAt <= Date.now())
    )
      return null;
    return timingSafeEqualHex(digest(secret), client.secretHash) ? client : null;
  };
  const authority = (identity: { subject: string; tenant: string }) =>
    options.identity.principalForGrant({ subject: identity.subject, tenant: identity.tenant });
  const register = async (request: Request) => {
    const text = await body(request, 'application/json');
    if (text === null) return error('invalid_request');
    let input: unknown;
    try {
      input = JSON.parse(text);
    } catch {
      return error('invalid_request');
    }
    const parsed = registration.safeParse(input);
    if (!parsed.success) return error('invalid_client_metadata');
    const data = parsed.data;
    const usesDevice = data.grant_types.includes(deviceGrant);
    // RFC 8628 has no redirect, so a client with no other way to start a flow needs no callback.
    const deviceOnly =
      usesDevice &&
      data.grant_types.every((grant) => grant === deviceGrant || grant === 'refresh_token');
    const redirectUris = data.redirect_uris ?? [];
    if (
      (usesDevice && !device) ||
      (data.redirect_uris === undefined && !deviceOnly) ||
      (data.application_type === 'web' &&
        redirectUris.some((uri) => new URL(uri).protocol !== 'https:'))
    )
      return error('invalid_client_metadata');
    const clientId = randomUUID();
    const secret = data.token_endpoint_auth_method === 'client_secret_post' ? random() : null;
    const secretExpiresAt = secret
      ? Math.floor((Date.now() + 180 * 86_400_000) / 1000) * 1000
      : null;
    const registered = await options.store.registerClient({
      issuer: options.issuer,
      clientId,
      name: data.client_name,
      redirectUris,
      grantTypes: data.grant_types,
      authentication: data.token_endpoint_auth_method,
      secretHash: secret ? digest(secret) : null,
      secretExpiresAt,
    });
    if (!registered) return error('server_error', 500);
    return json(
      {
        ...data,
        redirect_uris: redirectUris,
        client_id: clientId,
        ...(secret && secretExpiresAt
          ? { client_secret: secret, client_secret_expires_at: secretExpiresAt / 1000 }
          : {}),
        client_id_issued_at: Math.floor(Date.now() / 1000),
      },
      201,
    );
  };
  const authorize = async (request: Request) => {
    const form = parameters(new URL(request.url).search.slice(1));
    if (!form) return error('invalid_request');
    const client = await clientFor(form.get('client_id') ?? '');
    const redirect = form.get('redirect_uri') ?? '';
    const challenge = form.get('code_challenge') ?? '';
    if (
      !client ||
      !client.redirectUris.some((registered) => redirectUriMatches(registered, redirect)) ||
      form.get('response_type') !== 'code' ||
      !client.grantTypes.includes('authorization_code') ||
      form.get('code_challenge_method') !== 'S256' ||
      !/^[A-Za-z0-9_-]{43}$/.test(challenge) ||
      form.get('resource') !== options.resource
    )
      return error('invalid_request');
    const session = await options.identity.session(request);
    if (!session) return options.identity.signIn(request);
    const identity = { ...session };
    const principal = await authority(identity);
    if (!principal) return error('access_denied', 403);
    const requested = form.get('scope');
    const scopes = [
      ...new Set(
        requested === null
          ? options.startingScopes.filter((scope) => principal.delegableScopes.includes(scope))
          : requested.split(' ').filter(Boolean),
      ),
    ].toSorted();
    if (
      !scopes.length ||
      scopes.some(
        (scope) => !options.scopes.includes(scope) || !principal.delegableScopes.includes(scope),
      )
    )
      return error('invalid_scope');
    const transaction = random();
    const csrf = random();
    const created = await options.store.createConsent(transaction, {
      issuer: options.issuer,
      client: client.clientId,
      redirect,
      csrf,
      binding: identity.binding,
      subject: identity.subject,
      tenant: identity.tenant,
      challenge,
      resource: options.resource,
      scopes,
      state: form.get('state') ?? '',
      expiresAt: Date.now() + 600_000,
    });
    if (!created) return error('server_error', 500);
    const fields = [
      ['transaction', transaction],
      ['csrf', csrf],
      ['client_id', client.clientId],
    ]
      .map(([name, value]) => `<input type="hidden" name="${name}" value="${escape(value!)}">`)
      .join('');
    // Anyone can register a client under any name. The host is the part they cannot borrow.
    const callback = new URL(redirect);
    const destination = `${loopbackHosts.includes(callback.hostname) ? 'an app on this computer at ' : ''}<strong>${escape(callback.host)}</strong>`;
    return new Response(
      `<!doctype html><html><body><h1>Authorize ${escape(client.name)}</h1><p>Approving sends access to ${destination}.</p><p>${escape(identity.subject)} ${escape(identity.tenant)}</p><p>${escape(options.resource)}</p><ul>${scopes.map((scope) => `<li>${escape(Object.hasOwn(options.scopeDescriptions, scope) ? options.scopeDescriptions[scope]! : scope)}</li>`).join('')}</ul><form method="post">${fields}<button name="decision" value="approve">Approve</button><button name="decision" value="deny">Deny</button></form></body></html>`,
      {
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          // Chromium applies form-action to the redirect after the form submission.
          // `default-src` does not cover framing, so `frame-ancestors` is named on its own.
          'content-security-policy': `default-src 'none'; form-action 'self' ${callback.origin}; base-uri 'none'; frame-ancestors 'none'`,
          'x-frame-options': 'DENY',
          'x-content-type-options': 'nosniff',
        },
      },
    );
  };
  const consent = async (request: Request) => {
    const text = await body(request, 'application/x-www-form-urlencoded');
    const form = text === null ? null : parameters(text);
    const session = await options.identity.session(request);
    if (!form || !session) return error('invalid_request');
    const identity = snapshotIdentity(session);
    const transaction = form.get('transaction') ?? '';
    const binding = {
      issuer: options.issuer,
      client: form.get('client_id') ?? '',
      csrf: form.get('csrf') ?? '',
      binding: identity.binding,
      subject: identity.subject,
    };
    const pending = await options.store.getConsent(transaction, binding);
    if (!pending || pending.tenant !== identity.tenant || !pending.resource || !pending.scopes)
      return error('invalid_request');
    const decision = form.get('decision');
    const destination = new URL(pending.redirect);
    if (pending.state) destination.searchParams.set('state', pending.state);
    destination.searchParams.set('iss', options.issuer);
    if (decision === 'deny') {
      if (!(await options.store.denyConsent(transaction, binding))) return error('invalid_request');
      destination.searchParams.set('error', 'access_denied');
    } else if (decision === 'approve') {
      const principal = await authority(identity);
      if (!principal || pending.scopes.some((scope) => !principal.delegableScopes.includes(scope)))
        return error('access_denied', 403);
      const stillSignedIn = requireStillSignedIn(identity.stillSignedIn);
      const code = random();
      const grantId = randomUUID();
      const discard = () => options.store.discardConsentApproval(grantId, code);
      if (
        !(await options.store.approveConsent(transaction, binding, {
          grantId,
          code,
          subject: identity.subject,
          tenant: identity.tenant,
          resource: pending.resource,
          scopes: pending.scopes,
        })) ||
        !(await lookAgain(stillSignedIn, discard)) ||
        !(await options.store.activateGrant(grantId))
      )
        return error('invalid_request');
      destination.searchParams.set('code', code);
    } else return error('invalid_request');
    return new Response(null, {
      status: 302,
      headers: { location: destination.href, 'cache-control': 'no-store' },
    });
  };
  /** `POST /oauth/device_authorization` (RFC 8628 section 3.1). */
  const deviceAuthorize = async (request: Request, settings: NonNullable<typeof device>) => {
    const text = await body(request, 'application/x-www-form-urlencoded');
    const form = text === null ? null : parameters(text);
    if (!form) return error('invalid_request');
    const client = await authenticate(form);
    if (!client) return error('invalid_client', 401);
    if (!client.grantTypes.includes(deviceGrant)) return error('unauthorized_client');
    const requestedResource = form.get('resource');
    const harness = form.get('harness');
    const host = form.get('host');
    if (
      (requestedResource !== null && requestedResource !== options.resource) ||
      [harness, host].some(
        (label) => label !== null && (label.length > 100 || !isValidClientName(label)),
      )
    )
      return error('invalid_request');
    const requested = form.get('scope');
    const scopes = [
      ...new Set(
        requested === null
          ? options.startingScopes.filter((scope) => settings.permittedScopes.includes(scope))
          : requested.split(' ').filter(Boolean),
      ),
    ].toSorted();
    if (!scopes.length || scopes.some((scope) => !settings.permittedScopes.includes(scope)))
      return error('invalid_scope');
    // A refused write is a code that collides with a stored one, so draw both again.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const deviceCode = random();
      const userCode = drawUserCode(settings.userCode);
      const created = await options.store.createDeviceCode(deviceCode, userCode, {
        issuer: options.issuer,
        client: client.clientId,
        resource: options.resource,
        scopes,
        defaulted: requested === null,
        harness,
        host,
        expiresAt: clock() + settings.codeLifetimeSeconds * 1000,
        interval: settings.intervalSeconds,
      });
      if (created)
        return json({
          device_code: deviceCode,
          user_code: userCode,
          verification_uri: settings.verificationUri,
          verification_uri_complete: `${settings.verificationUri}?user_code=${userCode}`,
          expires_in: settings.codeLifetimeSeconds,
          interval: settings.intervalSeconds,
        });
    }
    return error('server_error', 500);
  };
  /**
   * The device grant's half of the token endpoint, with its refusals in a fixed order. Writes the
   * credentials and returns null, or returns the response that refuses them.
   */
  const redeemDeviceCode = async (
    form: URLSearchParams,
    client: OAuthClient,
    credentials: {
      access: string;
      refresh: string | null;
      accessExpiresAt: number;
      refreshExpiresAt: number;
    },
  ): Promise<Response | null> => {
    const requestedResource = form.get('resource');
    if (requestedResource !== null && requestedResource !== options.resource)
      return error('invalid_request');
    const deviceCode = form.get('device_code') ?? '';
    const server = { issuer: options.issuer, resource: options.resource };
    // Only a poll that finds the code decided or gone while recording itself reads it again.
    for (;;) {
      const code = await options.store.getDeviceCode(deviceCode);
      if (
        !code ||
        code.issuer !== server.issuer ||
        code.resource !== server.resource ||
        code.client !== client.clientId
      )
        return error('invalid_grant');
      if (code.status === 'approved') {
        const grant = code.grantId ? await options.store.getGrant(code.grantId) : null;
        if (!grant?.active) return error('invalid_grant');
        const principal = await authority(grant);
        if (!principal || grant.scopes.some((scope) => !principal.delegableScopes.includes(scope)))
          return error('invalid_grant');
      }
      const now = clock();
      if (code.expiresAt <= now) return error('expired_token');
      if (code.status === 'denied') return error('access_denied');
      if (code.status === 'approved') {
        const exchanged = await options.store.exchangeDeviceCode(
          { ...server, ...credentials, deviceCode, client: client.clientId },
          now,
        );
        return exchanged ? null : error('invalid_grant');
      }
      const recorded = await options.store.recordDevicePoll(deviceCode, now);
      if (recorded !== 'changed')
        return error(recorded === 'slow_down' ? 'slow_down' : 'authorization_pending');
    }
  };
  /** Tells the host without making the client wait, or letting a failure change its answer. */
  const tellReplayRevoked = (grantId: string) => {
    void (async () => options.notifyGrantRevoked?.(grantId))().catch(
      options.reportError ?? console.error,
    );
  };
  const token = async (request: Request) => {
    const text = await body(request, 'application/x-www-form-urlencoded');
    const form = text === null ? null : parameters(text);
    if (!form) return error('invalid_request');
    const clientId = form.get('client_id');
    if (clientId) {
      const refusal = await options.admission?.check('tokenClient', request, clientId);
      if (refusal) return refusal;
    }
    const client = await authenticate(form);
    if (!client) return error('invalid_client', 401);
    const type = form.get('grant_type') ?? '';
    if (
      type !== 'authorization_code' &&
      type !== 'refresh_token' &&
      !(device && type === deviceGrant)
    )
      return error('unsupported_grant_type');
    if (!client.grantTypes.includes(type)) return error('unauthorized_client');
    const access = random();
    const refresh = random();
    const now = Date.now();
    const accessExpiresAt = now + 3_600_000;
    const refreshExpiresAt = now + 2_592_000_000;
    if (type === deviceGrant) {
      const refused = await redeemDeviceCode(form, client, {
        access,
        refresh: client.grantTypes.includes('refresh_token') ? refresh : null,
        accessExpiresAt,
        refreshExpiresAt,
      });
      if (refused) return refused;
    } else if (type === 'authorization_code') {
      const code = await options.store.getCode(form.get('code') ?? '');
      const grant = code ? await options.store.getGrant(code.grantId) : null;
      const principal = grant ? await authority(grant) : null;
      if (
        !grant ||
        grant.issuer !== options.issuer ||
        !principal ||
        grant.scopes.some((scope) => !principal.delegableScopes.includes(scope))
      )
        return error('invalid_grant');
      const valid = await options.store.exchange({
        issuer: options.issuer,
        code: form.get('code') ?? '',
        client: client.clientId,
        redirect: form.get('redirect_uri') ?? '',
        verifier: form.get('code_verifier') ?? '',
        resource: form.get('resource') ?? '',
        access,
        refresh: client.grantTypes.includes('refresh_token') ? refresh : null,
        accessExpiresAt,
        refreshExpiresAt,
      });
      if (!valid) return error('invalid_grant');
    } else if (type === 'refresh_token') {
      const prior = form.get('refresh_token') ?? '';
      const grant = await options.store.getRefreshGrant(prior);
      if (
        !grant ||
        grant.issuer !== options.issuer ||
        grant.client !== client.clientId ||
        grant.resource !== form.get('resource')
      )
        return error('invalid_grant');
      const principal = await authority(grant);
      if (!principal) return error('invalid_grant');
      const scopes = form.has('scope')
        ? (form.get('scope') ?? '').split(' ').filter(Boolean)
        : grant.scopes.filter((scope) => principal.delegableScopes.includes(scope));
      if (!scopes.length || scopes.some((scope) => !principal.delegableScopes.includes(scope)))
        return error('invalid_scope');
      const result = await options.store.rotate(
        {
          issuer: options.issuer,
          refresh: prior,
          client: client.clientId,
          resource: form.get('resource') ?? '',
          access,
          nextRefresh: refresh,
          accessExpiresAt,
          refreshExpiresAt,
          scopes,
        },
        tellReplayRevoked,
      );
      if (result !== 'rotated')
        return error(result === 'scope_rejected' ? 'invalid_scope' : 'invalid_grant');
    } else return error('unsupported_grant_type');
    const grant = await options.store.getAccess(access);
    if (!grant) return error('invalid_grant');
    return json({
      access_token: access,
      ...(client.grantTypes.includes('refresh_token') ? { refresh_token: refresh } : {}),
      token_type: 'Bearer',
      expires_in: 3600,
      scope: grant.scopes.join(' '),
    });
  };
  const handle = async (request: Request): Promise<Response> => {
    try {
      const url = new URL(request.url);
      if (request.url.length > 8192) return error('invalid_request');
      if (
        url.pathname === `/.well-known/oauth-authorization-server${prefix}` &&
        request.method === 'GET'
      )
        return json({
          issuer: options.issuer,
          authorization_endpoint: `${options.issuer}/oauth/authorize`,
          token_endpoint: `${options.issuer}/oauth/token`,
          registration_endpoint: `${options.issuer}/oauth/register`,
          revocation_endpoint: `${options.issuer}/oauth/revoke`,
          ...(device
            ? { device_authorization_endpoint: `${options.issuer}/oauth/device_authorization` }
            : {}),
          response_types_supported: ['code'],
          grant_types_supported: [
            'authorization_code',
            'refresh_token',
            ...(device ? [deviceGrant] : []),
          ],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['client_secret_post', 'none'],
          scopes_supported: options.scopes,
          client_id_metadata_document_supported: true,
          authorization_response_iss_parameter_supported: true,
        });
      const category =
        url.pathname === `${prefix}/oauth/authorize` && ['GET', 'POST'].includes(request.method)
          ? 'authorize'
          : request.method !== 'POST'
            ? null
            : url.pathname === `${prefix}/oauth/register`
              ? 'register'
              : url.pathname === `${prefix}/oauth/token`
                ? 'tokenNetwork'
                : url.pathname === `${prefix}/oauth/revoke`
                  ? 'revoke'
                  : null;
      if (category) {
        const refusal = await options.admission?.check(category, request);
        if (refusal) return refusal;
      }
      if (url.pathname === `${prefix}/oauth/register` && request.method === 'POST')
        return await register(request);
      if (url.pathname === `${prefix}/oauth/authorize` && request.method === 'GET')
        return await authorize(request);
      if (url.pathname === `${prefix}/oauth/authorize` && request.method === 'POST')
        return await consent(request);
      if (url.pathname === `${prefix}/oauth/token` && request.method === 'POST')
        return await token(request);
      if (
        device &&
        url.pathname === `${prefix}/oauth/device_authorization` &&
        request.method === 'POST'
      )
        return await deviceAuthorize(request, device);
      if (url.pathname === `${prefix}/oauth/revoke` && request.method === 'POST') {
        const text = await body(request, 'application/x-www-form-urlencoded');
        const form = text === null ? null : parameters(text);
        if (!form) return error('invalid_request');
        const client = await authenticate(form);
        if (!client) return error('invalid_client', 401);
        const grantId = await options.store.revokeToken(
          form.get('token') ?? '',
          options.issuer,
          client.clientId,
        );
        if (grantId) await options.notifyGrantRevoked?.(grantId);
        return json({});
      }
      return new Response(null, { status: 404 });
    } catch {
      return error('server_error', 500);
    }
  };
  /** Records last use at most once per grant per minute. A failure never rejects the token. */
  const recordUse = async (grantId: string, lastUsedAt: number | null) => {
    try {
      const now = clock();
      if (lastUsedAt !== null && now - lastUsedAt < lastUseWindow) return;
      await options.store.recordGrantUse(grantId, now, lastUseWindow);
    } catch {
      // Recording last use is best effort.
    }
  };
  const verifyAccessToken = async (credential: string) => {
    const grant = await options.store.getAccess(credential);
    if (!grant || grant.issuer !== options.issuer) return null;
    const principal = await authority(grant);
    if (!principal || grant.scopes.some((scope) => !principal.delegableScopes.includes(scope)))
      return null;
    const current = await options.store.getAccess(credential);
    if (
      !current ||
      current.issuer !== grant.issuer ||
      current.grantId !== grant.grantId ||
      current.subject !== grant.subject ||
      current.tenant !== grant.tenant ||
      current.client !== grant.client ||
      current.resource !== grant.resource ||
      current.expiresAt !== grant.expiresAt ||
      current.scopes.length !== grant.scopes.length ||
      current.scopes.some((scope, index) => scope !== grant.scopes[index])
    )
      return null;
    await recordUse(current.grantId, current.lastUsedAt);
    return {
      issuer: options.issuer,
      audience: grant.resource,
      expiresAt: grant.expiresAt,
      subject: grant.subject,
      grantId: grant.grantId,
      tenant: grant.tenant,
      clientId: grant.client,
      scopes: grant.scopes,
    };
  };
  const listConnectedApps = async (identity: { subject: string; tenant: string }) => {
    identity = { ...identity };
    const principal = await authority(identity);
    if (!principal) throw new Error('Forbidden');
    const grants = await options.store.listGrants({ issuer: options.issuer, ...identity });
    return Promise.all(
      grants.map(async (grant) => ({
        grantId: grant.grantId,
        clientId: grant.client,
        clientName: await clientName(grant.client),
        resource: grant.resource,
        approvedAt: grant.approvedAt,
        lastUsedAt: grant.lastUsedAt === null ? null : new Date(grant.lastUsedAt).toISOString(),
        permissions: permissions(grant.scopes, principal),
      })),
    );
  };
  const clientName = async (id: string) => {
    const client = await clientFor(id);
    return client?.name && isValidClientName(client.name) ? client.name : 'Unknown Client';
  };
  const permissions = (scopes: string[], principal: { delegableScopes: string[] }) =>
    scopes.map((scope) => ({
      scope,
      description: Object.hasOwn(options.scopeDescriptions, scope)
        ? options.scopeDescriptions[scope]!
        : scope,
      available: principal.delegableScopes.includes(scope),
    }));
  /** The pending, unexpired code a member typed, for this issuer and resource. */
  const pendingDeviceCode = async (userCode: string) => {
    // A form field the application forwards may be missing or repeated.
    if (typeof userCode !== 'string') return null;
    const code = await options.store.getDeviceCodeByUserCode(userCode);
    return code &&
      code.issuer === options.issuer &&
      code.resource === options.resource &&
      code.status === 'pending' &&
      code.expiresAt > clock()
      ? code
      : null;
  };
  /**
   * What a pending code asks for, or null for an unknown, expired or decided one. Rejects with
   * `Error('Forbidden')` for an identity with no principal. A defaulted request lists only what the
   * identity delegates.
   */
  const lookupDeviceCode = async (userCode: string, identity: SessionIdentity) => {
    if (!device) return null;
    identity = snapshotIdentity(identity);
    const principal = await authority(identity);
    if (!principal) throw new Error('Forbidden');
    const code = await pendingDeviceCode(userCode);
    if (!code) return null;
    return {
      clientName: await clientName(code.client),
      harness: code.harness,
      host: code.host,
      permissions: permissions(
        code.defaulted
          ? code.scopes.filter((scope) => principal.delegableScopes.includes(scope))
          : code.scopes,
        principal,
      ),
      expiresAt: new Date(code.expiresAt).toISOString(),
    };
  };
  /**
   * Approves a code for the signed-in identity, creating its grant. `identity.stillSignedIn` is
   * required, and the device is told to keep waiting until it answers. The application's page must
   * protect this like any session action.
   */
  const approveDeviceCode = async (
    userCode: string,
    identity: SessionIdentity & { stillSignedIn: StillSignedIn },
  ): Promise<'approved' | 'forbidden' | 'unavailable'> => {
    if (!device) return 'unavailable';
    const member = snapshotIdentity(identity);
    const stillSignedIn = requireStillSignedIn(member.stillSignedIn);
    const principal = await authority(member);
    if (!principal) return 'forbidden';
    const code = await pendingDeviceCode(userCode);
    if (!code) return 'unavailable';
    const scopes = code.defaulted
      ? code.scopes.filter((scope) => principal.delegableScopes.includes(scope))
      : code.scopes;
    if (!scopes.length || scopes.some((scope) => !principal.delegableScopes.includes(scope)))
      return 'forbidden';
    const server = { issuer: options.issuer, resource: options.resource };
    const grantId = randomUUID();
    const discard = () => options.store.discardDeviceApproval(userCode, grantId);
    const written = await options.store.approveDeviceCode(
      userCode,
      { ...server, grantId, subject: member.subject, tenant: member.tenant, scopes },
      clock(),
    );
    if (!written || !(await lookAgain(stillSignedIn, discard))) return 'unavailable';
    if (await options.store.activateDeviceApproval(userCode, grantId, server, clock()))
      return 'approved';
    await discard();
    return 'unavailable';
  };
  /** Denies a code. An identity with no principal decides nothing. */
  const denyDeviceCode = async (
    userCode: string,
    identity: SessionIdentity,
  ): Promise<'denied' | 'unavailable'> => {
    if (!device) return 'unavailable';
    const member = snapshotIdentity(identity);
    if (typeof userCode !== 'string' || !(await authority(member))) return 'unavailable';
    const denied = await options.store.denyDeviceCode(
      userCode,
      { issuer: options.issuer, resource: options.resource },
      clock(),
    );
    return denied ? 'denied' : 'unavailable';
  };
  const revokeConnectedApp = async (
    identity: { subject: string; tenant: string },
    grantId: string,
  ) => {
    identity = { ...identity };
    if (!(await authority(identity))) throw new Error('Forbidden');
    const revoked = await options.store.revokeOwnedGrant(grantId, {
      issuer: options.issuer,
      ...identity,
    });
    if (revoked && options.notifyGrantRevoked) await options.notifyGrantRevoked(grantId);
    return revoked;
  };
  return {
    handle,
    verifyAccessToken,
    listConnectedApps,
    revokeConnectedApp,
    lookupDeviceCode,
    approveDeviceCode,
    denyDeviceCode,
  };
}
