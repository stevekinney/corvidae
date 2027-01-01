/** Sign-in services that run in the test's own memory and sign one person in. */
import * as client from 'openid-client';

type SentRequest = {
  url: string;
  method: string;
  redirect: string;
  headers: Record<string, string>;
  body: URLSearchParams;
};

const keys = await crypto.subtle.generateKey(
  {
    name: 'RSASSA-PKCS1-v1_5',
    modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
    hash: 'SHA-256',
  },
  true,
  ['sign', 'verify'],
);
const jwk = await crypto.subtle.exportKey('jwk', keys.publicKey);
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

/** An RS256 token with these claims, signed with the key both services publish. */
async function idToken(claims: Record<string, unknown>): Promise<string> {
  const payload = `${encode({ alg: 'RS256', kid: 'key' })}.${encode(claims)}`;
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    keys.privateKey,
    new TextEncoder().encode(payload),
  );
  return `${payload}.${Buffer.from(signature).toString('base64url')}`;
}

const record = (requests: SentRequest[], url: string, options: client.CustomFetchOptions) => {
  const request = {
    url,
    method: options.method,
    redirect: options.redirect,
    headers: options.headers,
    body: new URLSearchParams(
      options.body instanceof URLSearchParams || typeof options.body === 'string'
        ? options.body
        : '',
    ),
  };
  requests.push(request);
  return request;
};

/** Codes that are redeemed once, with the verifier of the challenge they were issued for. */
function codes() {
  const issued = new Map<string, URLSearchParams>();
  return {
    /** Answers the authorization request and returns the code. */
    authorize(authorization: URL): string {
      const code = crypto.randomUUID();
      issued.set(code, authorization.searchParams);
      return code;
    },
    /** The authorization request behind the code, or `undefined` for a wrong code or verifier. */
    async redeem(body: URLSearchParams): Promise<URLSearchParams | undefined> {
      const code = body.get('code') ?? '';
      const authorization = issued.get(code);
      issued.delete(code);
      const challenge = await client.calculatePKCECodeChallenge(body.get('code_verifier') ?? '');
      return authorization?.get('code_challenge') === challenge &&
        authorization.get('redirect_uri') === body.get('redirect_uri')
        ? authorization
        : undefined;
    },
  };
}

/** An OpenID Connect service whose ID tokens hold `claims` over the valid ones. */
export function openIdService(
  issuer: string,
  claims: Record<string, unknown> = {},
  metadata: Record<string, unknown> = {},
) {
  const { authorize, redeem } = codes();
  const requests: SentRequest[] = [];
  const fetch: client.CustomFetch = async (url, options) => {
    const { body } = record(requests, url, options);
    const path = url.slice(issuer.length);
    if (path === '/.well-known/openid-configuration')
      return Response.json({
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
        ...metadata,
      });
    if (path === '/jwks')
      return Response.json({ keys: [{ ...jwk, kid: 'key', alg: 'RS256', use: 'sig' }] });
    if (path !== '/token') return new Response('Not Found', { status: 404 });
    const authorization = await redeem(body);
    if (!authorization) return Response.json({ error: 'invalid_grant' }, { status: 400 });
    const now = Math.floor(Date.now() / 1000);
    return Response.json({
      access_token: 'openid-access-token',
      token_type: 'Bearer',
      id_token: await idToken({
        iss: issuer,
        sub: 'person',
        aud: authorization.get('client_id'),
        iat: now,
        exp: now + 600,
        nonce: authorization.get('nonce'),
        ...claims,
      }),
    });
  };
  return { fetch, authorize, requests };
}

/** An OAuth 2 service without an ID token, whose `account` address answers the signed-in account. */
export function oauth2Service(origin: string) {
  const { authorize, redeem } = codes();
  const requests: SentRequest[] = [];
  const fetch: client.CustomFetch = async (url, options) => {
    const { body, headers } = record(requests, url, options);
    if (url === `${origin}/token`)
      return (await redeem(body))
        ? Response.json({ access_token: 'oauth2-access-token', token_type: 'bearer' })
        : Response.json({ error: 'invalid_grant' }, { status: 400 });
    return url === `${origin}/account` && headers['authorization'] === 'Bearer oauth2-access-token'
      ? Response.json({ id: 'account-1' })
      : new Response('Not Found', { status: 404 });
  };
  return { fetch, authorize, requests };
}
