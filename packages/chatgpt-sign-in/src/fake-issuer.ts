import { encodeBase64Url } from './encoding.ts';

const issuer = 'https://auth.openai.com';
const encoder = new TextEncoder();

export interface RecordedRequest {
  url: string;
  form: URLSearchParams;
}

export interface IdTokenOverrides {
  iss?: string;
  aud?: string;
  exp?: number;
  nonce?: string;
  sub?: string;
  signWithOtherKey?: boolean;
}

export interface FakeIssuerOptions {
  now: () => number;
  scope?: string;
  /** What revoking a refresh token ends: its whole grant (the default), or that token alone. */
  revocationEnds?: 'grant' | 'token';
}

type TokenHandler = (form: URLSearchParams) => Response | Promise<Response | undefined> | undefined;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

async function generateKey(): Promise<CryptoKeyPair> {
  return crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  );
}

let keyMaterialPromise:
  | Promise<{ keyPair: CryptoKeyPair; otherKeyPair: CryptoKeyPair; publicKey: JsonWebKey }>
  | undefined;

/** Key generation is slow, so every issuer in a test file shares one pair of keys. */
function keyMaterial() {
  keyMaterialPromise ??= (async () => {
    const keyPair = await generateKey();
    const otherKeyPair = await generateKey();
    const publicKey = {
      ...(await crypto.subtle.exportKey('jwk', keyPair.publicKey)),
      kid: 'key-1',
    };
    return { keyPair, otherKeyPair, publicKey };
  })();
  return keyMaterialPromise;
}

/** An issuer that answers the discovery, key, token and revocation endpoints from memory. */
export async function createFakeIssuer(options: FakeIssuerOptions) {
  const { keyPair, otherKeyPair, publicKey } = await keyMaterial();
  const requests: RecordedRequest[] = [];
  const codes = new Map<string, { clientId: string; nonce: string; subject: string }>();
  const validRefreshTokens = new Set<string>();
  const retiredRefreshTokens = new Set<string>();
  /** The code exchange each refresh token descends from: rotation keeps it. */
  const grants = new Map<string, number>();
  let grantCounter = 0;
  /** Every refresh token a request offered after the issuer had retired it. */
  const retiredSends: string[] = [];
  /** Every access, refresh and ID token value this issuer handed out. */
  const issuedTokens: string[] = [];
  const revokedTokens: string[] = [];
  let counter = 0;
  let clientCounter = 0;
  const state = {
    idToken: {} as IdTokenOverrides,
    scope:
      options.scope ??
      'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct',
    /** Called first for each token request; return a response to take over the answer. */
    onToken: undefined as TokenHandler | undefined,
    /** Return (or resolve to) a response to take over a revocation; `undefined` revokes. */
    onRevocation: undefined as
      ((form: URLSearchParams) => Response | Promise<Response | undefined> | undefined) | undefined,
    /** When set, a code exchange answers with this refresh token instead of a new one. */
    exchangedRefreshToken: undefined as string | undefined,
    /** Rewrites the body of a code exchange's answer, after the issuer issued its tokens. */
    onExchanged: undefined as ((body: Record<string, unknown>) => unknown) | undefined,
    keysUnavailable: false,
  };

  async function signIdToken(
    clientId: string,
    nonce: string,
    subject: string,
    overrides: IdTokenOverrides,
  ): Promise<string> {
    const header = { alg: 'RS256', kid: 'key-1', typ: 'JWT' };
    const payload = {
      iss: overrides.iss ?? issuer,
      aud: overrides.aud ?? clientId,
      exp: overrides.exp ?? Math.floor(options.now() / 1000) + 3600,
      iat: Math.floor(options.now() / 1000),
      nonce: overrides.nonce ?? nonce,
      sub: overrides.sub ?? subject,
      email: `${subject}@example.test`,
    };
    const signingInput = `${encodeBase64Url(encoder.encode(JSON.stringify(header)))}.${encodeBase64Url(encoder.encode(JSON.stringify(payload)))}`;
    const signature = await crypto.subtle.sign(
      'RSASSA-PKCS1-v1_5',
      overrides.signWithOtherKey === true ? otherKeyPair.privateKey : keyPair.privateKey,
      encoder.encode(signingInput),
    );
    return `${signingInput}.${encodeBase64Url(new Uint8Array(signature))}`;
  }

  function issueRefreshToken(grant: number): string {
    counter += 1;
    const token = `refresh-token-${counter}`;
    validRefreshTokens.add(token);
    grants.set(token, grant);
    return token;
  }

  /**
   * By default revoking any token of a grant ends the whole grant: the strictest policy RFC 7009
   * allows. An issuer may instead end only the token named.
   */
  function endGrant(token: string): void {
    const grant = grants.get(token);
    if (grant === undefined) return;
    if (options.revocationEnds === 'token') {
      validRefreshTokens.delete(token);
      return;
    }
    for (const [each, of] of grants) if (of === grant) validRefreshTokens.delete(each);
  }

  function accessTokenBody(refreshToken: string, idToken: string | undefined) {
    counter += 1;
    issuedTokens.push(`access-token-${counter}`, refreshToken);
    if (idToken !== undefined) issuedTokens.push(idToken);
    return {
      access_token: `access-token-${counter}`,
      refresh_token: refreshToken,
      ...(idToken === undefined ? {} : { id_token: idToken }),
      token_type: 'Bearer',
      expires_in: 3600,
      scope: state.scope,
      earliest_refresh_at: Math.floor(options.now() / 1000) + 3000,
    };
  }

  async function exchangeToken(form: URLSearchParams): Promise<Response> {
    const offered = form.get('refresh_token');
    if (offered !== null && retiredRefreshTokens.has(offered)) retiredSends.push(offered);
    const custom = await state.onToken?.(form);
    if (custom !== undefined) return custom;
    if (form.get('grant_type') === 'authorization_code') {
      const code = codes.get(form.get('code') ?? '');
      if (code === undefined || code.clientId !== form.get('client_id'))
        return json(400, { error: 'invalid_grant' });
      codes.delete(form.get('code') ?? '');
      let refreshToken = state.exchangedRefreshToken;
      if (refreshToken === undefined) {
        grantCounter += 1;
        refreshToken = issueRefreshToken(grantCounter);
      }
      const body = accessTokenBody(
        refreshToken,
        await signIdToken(code.clientId, code.nonce, code.subject, state.idToken),
      );
      return json(200, state.onExchanged === undefined ? body : state.onExchanged(body));
    }
    const sent = form.get('refresh_token') ?? '';
    if (retiredRefreshTokens.has(sent)) return json(400, { error: 'refresh_token_reused' });
    if (!validRefreshTokens.has(sent)) return json(400, { error: 'invalid_grant' });
    validRefreshTokens.delete(sent);
    retiredRefreshTokens.add(sent);
    return json(200, accessTokenBody(issueRefreshToken(grants.get(sent) ?? 0), undefined));
  }

  async function fetchImplementation(input: string, init?: RequestInit): Promise<Response> {
    const form = new URLSearchParams(typeof init?.body === 'string' ? init.body : '');
    requests.push({ url: input, form });
    if (input === `${issuer}/.well-known/openid-configuration`)
      return json(200, {
        issuer,
        authorization_endpoint: `${issuer}/api/accounts/authorize`,
        token_endpoint: `${issuer}/api/accounts/oauth/token`,
        jwks_uri: `${issuer}/.well-known/jwks.json`,
        revocation_endpoint: `${issuer}/api/accounts/oauth/revoke`,
      });
    if (input === `${issuer}/.well-known/jwks.json`)
      return state.keysUnavailable ? json(503, {}) : json(200, { keys: [publicKey] });
    if (input === `${issuer}/api/accounts/oauth/token`) return exchangeToken(form);
    if (input === `${issuer}/api/accounts/oauth/revoke`) {
      const custom = await state.onRevocation?.(form);
      if (custom !== undefined) return custom;
      revokedTokens.push(form.get('token') ?? '');
      endGrant(form.get('token') ?? '');
      return new Response('', { status: 200 });
    }
    return new Response('', { status: 404 });
  }

  /** Plays the browser: accepts an authorization URL and returns the callback's query. */
  function authorize(
    authorizationUrl: URL,
    callback: { omitClientId?: boolean; clientId?: string; subject?: string } = {},
  ): URLSearchParams {
    const parameters = authorizationUrl.searchParams;
    const requested = parameters.get('client_id') ?? '';
    let clientId = requested;
    if (requested === 'dynamic_agent_client') {
      clientCounter += 1;
      clientId = `issued-client-${clientCounter}`;
    }
    counter += 1;
    const code = `code-${counter}`;
    codes.set(code, {
      clientId,
      nonce: parameters.get('nonce') ?? '',
      subject: callback.subject ?? `subject-${clientId}`,
    });
    const query = new URLSearchParams({ code, state: parameters.get('state') ?? '' });
    if (callback.omitClientId !== true) query.set('client_id', callback.clientId ?? clientId);
    return query;
  }

  return {
    fetch: fetchImplementation,
    authorize,
    state,
    requests,
    revokedTokens,
    retiredSends,
    issuedTokens,
    /** The code exchange a refresh token descends from. */
    grantOf: (refreshToken: string) => grants.get(refreshToken),
    /** The refresh tokens the issuer would still answer a renewal for. */
    liveRefreshTokens: () => [...validRefreshTokens],
    retire: (refreshToken: string) => {
      validRefreshTokens.delete(refreshToken);
      retiredRefreshTokens.add(refreshToken);
    },
    requestsTo: (path: string) => requests.filter((request) => request.url.endsWith(path)),
  };
}
