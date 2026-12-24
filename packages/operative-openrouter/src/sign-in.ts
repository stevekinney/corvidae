/**
 * Obtains an OpenRouter API key for one owner: through OpenRouter's OAuth PKCE flow, or from a key
 * the person supplies. Either way it is a metered API key, never a subscription.
 *
 * Every method answers with a result and a stable code; nothing it returns or throws holds a key,
 * an authorization code or a verifier. The README lists each outcome.
 *
 * @module operative-openrouter/sign-in
 */

const AUTHORIZATION_URL = 'https://openrouter.ai/auth';
const EXCHANGE_URL = 'https://openrouter.ai/api/v1/auth/keys';
/** OpenRouter's codes expire after ten minutes, so a sign-in waits no longer. */
const PENDING_MILLISECONDS = 10 * 60 * 1000;

/** Names one connection of one owner, as `@lostgradient/credentials/outbound` scopes it. */
export interface OpenRouterCredentialScope {
  /** Whose connection it is. */
  ownerId: string;
  /** The workspace. */
  workspaceId: string;
  /** Always `openrouter`. */
  provider: string;
  /** The connection. */
  connectionId: string;
}

/** A store's answer: a value, or why not. */
export type OpenRouterCredentialOutcome<Value = unknown> =
  { readonly ok: true; readonly value: Value } | { readonly ok: false; readonly code: string };

/** The part of `createOutboundCredentials` a sign-in calls. */
export interface OpenRouterCredentials {
  /** Stores the key. It must refuse, with `revoked`, over a revoked connection. */
  save(
    scope: OpenRouterCredentialScope,
    material: { secret: string },
  ): Promise<OpenRouterCredentialOutcome>;
  /** Revokes the connection, whether or not it has a key. */
  revoke(scope: OpenRouterCredentialScope): Promise<OpenRouterCredentialOutcome>;
  /** Whether the connection is revoked. */
  status(
    scope: OpenRouterCredentialScope,
  ): Promise<OpenRouterCredentialOutcome<{ readonly state: string }>>;
}

/** The pending side of a credential store: short-lived, and read at most once. */
export interface OpenRouterPendingSignIns {
  /** Keeps `value` under `state` until `expiresAt`. */
  savePending(state: string, value: unknown, expiresAt: number): Promise<void>;
  /** Returns an entry once, then never again, and never an expired one. */
  takePending(state: string): Promise<unknown>;
}

/** What a host passes a sign-in. */
export interface OpenRouterSignInOptions {
  /** Where the verifier waits for the callback. */
  readonly pending: OpenRouterPendingSignIns;
  /** Where the key is stored. */
  readonly credentials: OpenRouterCredentials;
  /** The `fetch` the code exchange goes through. */
  readonly fetch: (input: string, init?: RequestInit) => Promise<Response>;
  /** Clock in epoch milliseconds. Defaults to `Date.now`. */
  readonly now?: (() => number) | undefined;
}

/** Why a sign-in step did not happen. */
export type OpenRouterSignInFailureCode =
  | 'invalid-request'
  | 'denied'
  | 'unknown-state'
  | 'expired'
  | 'wrong-redirect'
  | 'exchange-refused'
  | 'exchange-unavailable'
  | 'malformed-response'
  | 'disconnected'
  | 'save-failed'
  /** The save failed and the revoke did too: the key may be stored and usable. */
  | 'cleanup-failed';

/** A failed step: a code, and for `cleanup-failed` the connection to disconnect. */
export interface OpenRouterSignInFailure {
  /** Tells a failure from a success. */
  readonly ok: false;
  /** Why. */
  readonly code: OpenRouterSignInFailureCode;
  /** On `cleanup-failed` only: `disconnect` this connection once the store answers again. */
  readonly connectionId?: string | undefined;
}

/** A stored key. Register the connection with these fields. */
export interface OpenRouterSignInSuccess {
  /** Tells a success from a failure. */
  readonly ok: true;
  /** The new connection. */
  readonly connectionId: string;
  /** Always a metered API key. */
  readonly auth: 'api-key';
  /** Always billed to the key. */
  readonly billing: 'api-key';
  /** OpenRouter's user identifier, when the exchange states one. */
  readonly userId?: string | undefined;
}

/** What `begin` returns: where to send the person. */
export interface OpenRouterSignInStart {
  /** Tells a success from a failure. */
  readonly ok: true;
  /** The connection this attempt will create. */
  readonly connectionId: string;
  /** The page to open. */
  readonly authorizationUrl: string;
  /** When the attempt stops being accepted, in epoch milliseconds. */
  readonly expiresAt: number;
}

/** Who a step is for. */
export interface OpenRouterSignInOwner {
  /** The person. */
  readonly ownerId: string;
  /** The workspace. */
  readonly workspaceId: string;
}

/** The sign-in operations. */
export interface OpenRouterSignIn {
  /** Starts a PKCE attempt. */
  begin(
    input: OpenRouterSignInOwner & { readonly redirectUri: string },
  ): Promise<OpenRouterSignInStart | OpenRouterSignInFailure>;
  /** Finishes an attempt from the callback URL the person arrived on. */
  complete(
    input: OpenRouterSignInOwner & { readonly callbackUrl: string },
  ): Promise<OpenRouterSignInSuccess | OpenRouterSignInFailure>;
  /** Stores a key the person supplied. */
  connectWithKey(
    input: OpenRouterSignInOwner & { readonly key: string },
  ): Promise<OpenRouterSignInSuccess | OpenRouterSignInFailure>;
  /** Revokes a connection, including one still being signed in. */
  disconnect(
    input: OpenRouterSignInOwner & { readonly connectionId: string },
  ): Promise<{ readonly ok: true } | OpenRouterSignInFailure>;
}

interface Pending {
  readonly connectionId: string;
  readonly verifier: string;
  readonly redirectUri: string;
  readonly expiresAt: number;
}

const failure = (code: OpenRouterSignInFailureCode): OpenRouterSignInFailure => ({
  ok: false,
  code,
});

const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';

/** A key is printable ASCII with no space: anything else cannot travel in a header. */
const isKey = (value: unknown): value is string =>
  typeof value === 'string' && /^[\x21-\x7e]+$/.test(value);

/** Unpadded base64url, as RFC 7636 asks, on every runtime the package runs on. */
function base64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
}

const randomText = () => base64Url(crypto.getRandomValues(new Uint8Array(32)));

async function challengeOf(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(digest));
}

function parseUrl(value: string): URL | undefined {
  try {
    const url = new URL(value);
    const web = url.protocol === 'https:' || url.protocol === 'http:';
    return web && url.username === '' && url.password === '' ? url : undefined;
  } catch {
    return undefined;
  }
}

/** The callback must arrive where the attempt said it would, with the redirect's own query kept. */
function arrivedAt(callback: URL, redirectUri: string): boolean {
  const expected = new URL(redirectUri);
  if (callback.origin !== expected.origin || callback.pathname !== expected.pathname) return false;
  return [...expected.searchParams].every(([name, value]) =>
    callback.searchParams.getAll(name).includes(value),
  );
}

function pendingOf(value: unknown): Pending | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { connectionId, verifier, redirectUri, expiresAt } = value as Partial<
    Record<keyof Pending, unknown>
  >;
  if (!isText(connectionId) || !isText(verifier) || !isText(redirectUri)) return undefined;
  if (typeof expiresAt !== 'number') return undefined;
  return { connectionId, verifier, redirectUri, expiresAt };
}

/** Creates the OpenRouter sign-in operations over the host's stores and `fetch`. */
export function createOpenRouterSignIn(options: OpenRouterSignInOptions): OpenRouterSignIn {
  const { pending, credentials, fetch: hostFetch } = options;
  const now = options.now ?? Date.now;

  const scopeOf = (
    { ownerId, workspaceId }: OpenRouterSignInOwner,
    connectionId: string,
  ): OpenRouterCredentialScope => ({ ownerId, workspaceId, provider: 'openrouter', connectionId });

  const pendingKey = ({ ownerId, workspaceId }: OpenRouterSignInOwner, state: string) =>
    JSON.stringify(['openrouter', ownerId, workspaceId, state]);

  async function isRevoked(scope: OpenRouterCredentialScope): Promise<boolean> {
    try {
      const status = await credentials.status(scope);
      return status.ok && status.value.state === 'revoked';
    } catch {
      // The write refuses a revoked connection too.
      return false;
    }
  }

  /** Stores a key under a connection made for this attempt, or leaves that connection unusable. */
  async function store(
    scope: OpenRouterCredentialScope,
    key: string,
  ): Promise<OpenRouterSignInFailure | undefined> {
    try {
      const saved = await credentials.save(scope, { secret: key });
      if (saved.ok) return undefined;
      if (saved.code === 'revoked') return failure('disconnected');
    } catch {
      // The write may still have landed: revoke below.
    }
    try {
      const revoked = await credentials.revoke(scope);
      if (revoked.ok) return failure('save-failed');
    } catch {
      // Reported below.
    }
    // The key may still be stored and usable, so the host needs the name to disconnect it.
    return { ok: false, code: 'cleanup-failed', connectionId: scope.connectionId };
  }

  const success = (connectionId: string, userId?: string): OpenRouterSignInSuccess => ({
    ok: true,
    connectionId,
    auth: 'api-key',
    billing: 'api-key',
    ...(userId === undefined ? {} : { userId }),
  });

  async function exchange(
    code: string,
    verifier: string,
  ): Promise<{ ok: true; key: string; userId?: string | undefined } | OpenRouterSignInFailure> {
    let response: Response;
    try {
      response = await hostFetch(EXCHANGE_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: 'S256' }),
        redirect: 'manual',
      });
    } catch {
      return failure('exchange-unavailable');
    }
    if (!response.ok || response.redirected) {
      await response.body?.cancel().catch(() => undefined);
      return failure('exchange-refused');
    }
    const body: unknown = await response.json().catch(() => undefined);
    if (typeof body !== 'object' || body === null || Object.hasOwn(body, 'error')) {
      return failure('malformed-response');
    }
    const { key, user_id: userId } = body as { key?: unknown; user_id?: unknown };
    if (!isKey(key) || !(userId === undefined || userId === null || typeof userId === 'string')) {
      return failure('malformed-response');
    }
    return { ok: true, key, userId: isText(userId) ? userId : undefined };
  }

  return {
    async begin(input) {
      const { ownerId, workspaceId, redirectUri } = input;
      const redirect = isText(redirectUri) ? parseUrl(redirectUri) : undefined;
      if (!isText(ownerId) || !isText(workspaceId) || redirect === undefined || redirect.hash) {
        return failure('invalid-request');
      }
      const connectionId = crypto.randomUUID();
      const state = randomText();
      const verifier = randomText();
      const expiresAt = now() + PENDING_MILLISECONDS;
      const url = new URL(AUTHORIZATION_URL);
      url.searchParams.set('callback_url', redirectUri);
      url.searchParams.set('code_challenge', await challengeOf(verifier));
      url.searchParams.set('code_challenge_method', 'S256');
      url.searchParams.set('state', state);
      try {
        await pending.savePending(
          pendingKey({ ownerId, workspaceId }, state),
          { connectionId, verifier, redirectUri, expiresAt },
          expiresAt,
        );
      } catch {
        return failure('save-failed');
      }
      return { ok: true, connectionId, authorizationUrl: url.toString(), expiresAt };
    },

    async complete(input) {
      const { ownerId, workspaceId, callbackUrl } = input;
      const callback = isText(callbackUrl) ? parseUrl(callbackUrl) : undefined;
      if (!isText(ownerId) || !isText(workspaceId) || callback === undefined) {
        return failure('invalid-request');
      }
      const owner = { ownerId, workspaceId };
      const state = callback.searchParams.get('state');
      const code = callback.searchParams.get('code');
      const denied = callback.searchParams.has('error') || !isText(code);
      if (!isText(state)) return failure(denied ? 'denied' : 'unknown-state');

      // Taken before anything else is awaited: of two callbacks, one finds it.
      let entry: Pending | undefined;
      try {
        entry = pendingOf(await pending.takePending(pendingKey(owner, state)));
      } catch {
        return failure('unknown-state');
      }
      if (denied) return failure('denied');
      if (entry === undefined) return failure('unknown-state');
      if (entry.expiresAt <= now()) return failure('expired');
      if (!arrivedAt(callback, entry.redirectUri)) return failure('wrong-redirect');

      const scope = scopeOf(owner, entry.connectionId);
      if (await isRevoked(scope)) return failure('disconnected');
      const exchanged = await exchange(code, entry.verifier);
      if (!exchanged.ok) return exchanged;
      return (await store(scope, exchanged.key)) ?? success(entry.connectionId, exchanged.userId);
    },

    async connectWithKey(input) {
      const { ownerId, workspaceId, key } = input;
      if (!isText(ownerId) || !isText(workspaceId) || !isKey(key)) {
        return failure('invalid-request');
      }
      const connectionId = crypto.randomUUID();
      return (
        (await store(scopeOf({ ownerId, workspaceId }, connectionId), key)) ?? success(connectionId)
      );
    },

    async disconnect(input) {
      const { ownerId, workspaceId, connectionId } = input;
      if (!isText(ownerId) || !isText(workspaceId) || !isText(connectionId)) {
        return failure('invalid-request');
      }
      try {
        const revoked = await credentials.revoke(scopeOf({ ownerId, workspaceId }, connectionId));
        return revoked.ok ? { ok: true } : failure('save-failed');
      } catch {
        return failure('save-failed');
      }
    },
  };
}
