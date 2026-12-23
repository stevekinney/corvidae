import { ChatgptSignInError, safeIssuerCode } from './errors.ts';
import type { JsonWebKeyWithIdentifier } from './id-token.ts';
import type { FetchImplementation } from './types.ts';

export const issuerUrl = 'https://auth.openai.com';
export const authorizationEndpoint = 'https://auth.openai.com/api/accounts/authorize';
const tokenEndpoint = 'https://auth.openai.com/api/accounts/oauth/token';
const discoveryEndpoint = 'https://auth.openai.com/.well-known/openid-configuration';
export const dynamicClientIdentifier = 'dynamic_agent_client';
export const resourceIdentifier = 'https://api.openai.com/v1';
export const planUseScope = 'chatgpt.tokens.use.direct';
export const requestedScopes = [
  'openid',
  'profile',
  'email',
  'offline_access',
  'resource.invoke',
  planUseScope,
] as const;

/** Codes that mean the refresh token can no longer be used: clear the tokens and sign in again. */
export const terminalRefreshCodes: ReadonlySet<string> = new Set([
  'invalid_grant',
  'invalid_refresh_token',
  'token_expired',
  'refresh_token_expired',
  'refresh_token_invalidated',
  'refresh_token_reused',
]);

export interface DiscoveryDocument {
  revocationEndpoint: string | undefined;
  jwksUri: string | undefined;
}

interface TokenResponse {
  accessToken: string;
  refreshToken: string | undefined;
  idToken: string | undefined;
  tokenType: string;
  expiresInSeconds: number;
  scopes: string[] | undefined;
  earliestRefreshAt: number | undefined;
}

/** A token request that reached the issuer and was refused, or one that never got an answer. */
export type TokenFailure =
  { kind: 'issuer'; status: number; code: string | undefined } | { kind: 'network' };

export type TokenResult =
  { ok: true; response: TokenResponse } | { ok: false; failure: TokenFailure };

function malformedResponse(what: string): ChatgptSignInError {
  return new ChatgptSignInError(
    'response_malformed',
    `The issuer's ${what} response is malformed.`,
  );
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return JSON.parse(await response.text());
  } catch {
    return undefined;
  }
}

function errorCodeOf(body: unknown): string | undefined {
  if (body === null || typeof body !== 'object') return undefined;
  const error = (body as Record<string, unknown>)['error'];
  if (typeof error === 'string') return safeIssuerCode(error);
  if (error !== null && typeof error === 'object')
    return safeIssuerCode((error as Record<string, unknown>)['code']);
  return undefined;
}

function form(fields: Record<string, string>): RequestInit {
  return {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams(fields).toString(),
  };
}

/**
 * Posts a token request and returns the parsed success or the classified failure. A success hands
 * `received` its refresh token before the rest is checked, so a caller can still revoke the token
 * of a response it then rejects as malformed. The token is never part of an error.
 */
export async function postTokenRequest(
  fetchImplementation: FetchImplementation,
  fields: Record<string, string>,
  received?: (refreshToken: string) => void,
): Promise<TokenResult> {
  let response: Response;
  try {
    response = await fetchImplementation(tokenEndpoint, form(fields));
  } catch {
    return { ok: false, failure: { kind: 'network' } };
  }
  const body = await readJson(response);
  if (response.status !== 200)
    return {
      ok: false,
      failure: { kind: 'issuer', status: response.status, code: errorCodeOf(body) },
    };
  if (body !== null && typeof body === 'object' && Object.hasOwn(body, 'refresh_token')) {
    const refreshToken = (body as Record<string, unknown>)['refresh_token'];
    if (typeof refreshToken === 'string' && refreshToken !== '') received?.(refreshToken);
  }
  return { ok: true, response: parseTokenResponse(body) };
}

function parseTokenResponse(body: unknown): TokenResponse {
  if (body === null || typeof body !== 'object' || Array.isArray(body))
    throw malformedResponse('token');
  const fields = body as Record<string, unknown>;
  const accessToken = fields['access_token'];
  if (typeof accessToken !== 'string' || accessToken === '') throw malformedResponse('token');
  const expiresIn = fields['expires_in'];
  if (typeof expiresIn !== 'number' || !Number.isFinite(expiresIn) || expiresIn <= 0)
    throw malformedResponse('token');
  const optionalText = (name: string): string | undefined => {
    const value = Object.hasOwn(fields, name) ? fields[name] : undefined;
    if (value === undefined) return undefined;
    if (typeof value !== 'string' || value === '') throw malformedResponse('token');
    return value;
  };
  const scope = optionalText('scope');
  const earliest = fields['earliest_refresh_at'];
  return {
    accessToken,
    refreshToken: optionalText('refresh_token'),
    idToken: optionalText('id_token'),
    tokenType: optionalText('token_type') ?? 'Bearer',
    expiresInSeconds: expiresIn,
    scopes: scope === undefined ? undefined : scope.split(/\s+/).filter(Boolean),
    earliestRefreshAt:
      typeof earliest === 'number' && Number.isFinite(earliest) ? earliest : undefined,
  };
}

export async function fetchDiscovery(
  fetchImplementation: FetchImplementation,
): Promise<DiscoveryDocument> {
  let response: Response;
  try {
    response = await fetchImplementation(discoveryEndpoint, {
      headers: { accept: 'application/json' },
    });
  } catch {
    throw new ChatgptSignInError(
      'retryable',
      'The issuer configuration could not be fetched.',
      true,
    );
  }
  if (response.status >= 500)
    throw new ChatgptSignInError('retryable', 'The issuer configuration is unavailable.', true);
  const body = await readJson(response);
  if (response.status !== 200 || body === null || typeof body !== 'object')
    throw malformedResponse('configuration');
  const fields = body as Record<string, unknown>;
  const field = (name: string) => {
    const value = Object.hasOwn(fields, name) ? fields[name] : undefined;
    return typeof value === 'string' && value !== '' ? value : undefined;
  };
  return { revocationEndpoint: field('revocation_endpoint'), jwksUri: field('jwks_uri') };
}

export async function fetchKeys(
  fetchImplementation: FetchImplementation,
  jwksUri: string,
): Promise<JsonWebKeyWithIdentifier[]> {
  let response: Response;
  try {
    response = await fetchImplementation(jwksUri, { headers: { accept: 'application/json' } });
  } catch {
    throw new ChatgptSignInError('retryable', 'The issuer keys could not be fetched.', true);
  }
  if (response.status >= 500)
    throw new ChatgptSignInError('retryable', 'The issuer keys are unavailable.', true);
  const body = await readJson(response);
  const keys =
    body !== null && typeof body === 'object'
      ? (body as Record<string, unknown>)['keys']
      : undefined;
  if (response.status !== 200 || !Array.isArray(keys)) throw malformedResponse('key set');
  return keys.filter(
    (key): key is JsonWebKeyWithIdentifier => key !== null && typeof key === 'object',
  );
}

/** `unavailable` (no response or a 5xx) is the one answer worth asking again. */
export type RevocationAnswer = 'confirmed' | 'already_invalid' | 'not_confirmed' | 'unavailable';

export async function postRevocation(
  fetchImplementation: FetchImplementation,
  endpoint: string,
  fields: Record<string, string>,
): Promise<RevocationAnswer> {
  let response: Response;
  try {
    response = await fetchImplementation(endpoint, form(fields));
  } catch {
    return 'unavailable';
  }
  if (response.status === 200) return 'confirmed';
  if (response.status >= 500) return 'unavailable';
  const code = errorCodeOf(await readJson(response));
  return code !== undefined && (terminalRefreshCodes.has(code) || code === 'invalid_token')
    ? 'already_invalid'
    : 'not_confirmed';
}
