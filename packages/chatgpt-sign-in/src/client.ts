import { randomToken, sha256Base64Url } from './encoding.ts';
import type { ChatgptSignInErrorCode } from './errors.ts';
import { ChatgptSignInError } from './errors.ts';
import type { JsonWebKeyWithIdentifier } from './id-token.ts';
import { verifyIdToken } from './id-token.ts';
import type { DiscoveryDocument, TokenFailure } from './issuer.ts';
import {
  authorizationEndpoint,
  dynamicClientIdentifier,
  fetchDiscovery,
  fetchKeys,
  issuerUrl,
  planUseScope,
  postRevocation,
  postTokenRequest,
  requestedScopes,
  resourceIdentifier,
  terminalRefreshCodes,
} from './issuer.ts';
import { parseCredentialRecord, parseHostRecord } from './records.ts';
import { createRenewalClaims, sameClaims } from './renewal-claims.ts';
import type {
  AccessToken,
  BeginSignInResult,
  CredentialRecord,
  CredentialStore,
  Diagnostic,
  DroppedTokenRevocation,
  FetchImplementation,
  HostRecord,
  PendingAttempt,
  RevocationOutcome,
  Session,
  SignOutResult,
  StoredTokens,
} from './types.ts';

/** The store key of the host identifier record, which every registration shares. */
export const hostRecordKey = 'chatgpt-sign-in-host';

export interface ChatgptSignInOptions {
  store: CredentialStore;
  fetch: FetchImplementation;
  /** Sent as `agent_name_hint` on a first registration. Display metadata, not identity. */
  applicationName: string;
  /** Milliseconds since the epoch. Defaults to `Date.now`. */
  now?: () => number;
  /** How long before expiry a token is renewed. Defaults to five minutes. */
  renewalWindowMilliseconds?: number;
  /** How long a started sign-in accepts its callback. Defaults to ten minutes. */
  attemptLifetimeMilliseconds?: number;
  /** Waits between attempts to revoke a token. Defaults to a timer; tests inject their own. */
  wait?: (milliseconds: number) => Promise<void>;
  /**
   * Told about a stored record the package replaced instead of reading, and about a dropped refresh
   * token that was not confirmed revoked. Never given a token or an account.
   */
  onDiagnostic?: (diagnostic: Diagnostic) => void;
}

export interface BeginSignInOptions {
  /** The port of the loopback listener, which must already be accepting connections. */
  redirectPort: number;
  /** An issued client identifier saved by an earlier sign-in. Omit it to register a new account. */
  clientId?: string;
}

export interface ChatgptSignIn {
  begin(options: BeginSignInOptions): Promise<BeginSignInResult>;
  /** Completes the attempt the callback's `state` names, from the callback's query string. */
  complete(query: string | URLSearchParams): Promise<Session>;
  /** The saved account, or `undefined` when none is saved under that client identifier. */
  getSession(clientId: string): Promise<Session | undefined>;
  /**
   * The stored access token while valid, a renewed one once it is within the renewal window. While
   * another client's claim holds the renewal, the stored token is returned until it expires.
   */
  getAccessToken(clientId: string): Promise<AccessToken>;
  signOut(clientId: string): Promise<SignOutResult>;
  /**
   * Waits for the revocations that sign-ins and renewals have started so far, which no other call
   * waits for, and returns their outcomes. A short-lived host calls it before it exits, under its
   * own limit on the requests `fetch` sends: an issuer that never answers is otherwise waited for.
   *
   * An outcome is returned **once**: the next call reports only what settled since. There is at most
   * one entry for each client identifier, and `not_confirmed` outweighs the others in it, so a host
   * that never calls this holds no more than one outcome for each client. A token that could not
   * safely be sent is `not_confirmed` too.
   */
  settleRevocations(): Promise<DroppedTokenRevocation[]>;
}

/** What `begin` keeps in the store for `complete`: absent values are `null`, so it is plain JSON. */
interface PendingState {
  redirectUri: string;
  /** The saved account the attempt reauthorizes. */
  clientId: string | null;
  /** The registered but unclaimed client the attempt reuses for a new account. */
  registeredClientId: string | null;
  expiresAt: number;
  nonce: string;
  verifier: string;
}

/**
 * The refresh tokens the saved sign-in held, stored or unsaved, when a code exchange began.
 * `undefined` when the record could not be read or parsed.
 */
type HeldBefore = ReadonlySet<string> | undefined;

/** A code exchange's refresh token, while no record keeps it and nothing has settled it. */
interface Issued {
  refreshToken?: string;
  before: HeldBefore;
}

interface Snapshot {
  record: CredentialRecord;
  /** The store revision the record derives from; the next write names it. */
  revision: string;
  /**
   * The token pairs of this client's renewals that no write is known to have saved. A write can land
   * and report that it did not, so a record holding one is this client's own.
   */
  unconfirmed?: ReadonlySet<string>;
  /**
   * Digests of the refresh tokens this client has used up since a save of its own was last known to
   * land. The store may still hold any of them.
   */
  spent?: readonly string[];
}

/** A renewal whose save failed. */
interface HeldRenewal extends Snapshot {
  /**
   * How many of the account's sign-in saves this client had begun when it read what the renewal
   * was made from. None began during that read.
   */
  seen: number;
  /**
   * Whether the store refused a write of it that no readable record has explained. Another writer
   * may have won, so it is kept and not handed out until a write succeeds or a record settles it.
   */
  refused: boolean;
}

type LookedUp = { unknown: true } | { unknown: false; record: CredentialRecord | undefined };

/** A stored account record: readable, or the typed reason it is not. */
interface Stored {
  revision: string;
  record: CredentialRecord | undefined;
  problem: ChatgptSignInError | undefined;
}

interface HostSnapshot {
  record: HostRecord;
  revision: string;
}

const defaultRenewalWindow = 5 * 60_000;
const defaultAttemptLifetime = 10 * 60_000;
const adoptionRounds = 4;
const signOutPasses = 4;
const revocationAttempts = 3;
const revocationBackoff = 500;

function signInAgain(reason?: ChatgptSignInErrorCode): ChatgptSignInError {
  return new ChatgptSignInError(
    'sign_in_again',
    'Sign in again: the saved sign-in is no longer usable.',
    false,
    reason === undefined ? {} : { reason },
  );
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value !== '';
}

function parsePending(value: unknown): PendingState | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  const fields = value as Record<string, unknown>;
  const optionalText = (name: string): string | null | undefined => {
    const field = Object.hasOwn(fields, name) ? fields[name] : undefined;
    return field === null || isText(field) ? field : undefined;
  };
  const clientId = optionalText('clientId');
  const registeredClientId = optionalText('registeredClientId');
  const redirectUri = Object.hasOwn(fields, 'redirectUri') ? fields['redirectUri'] : undefined;
  const nonce = Object.hasOwn(fields, 'nonce') ? fields['nonce'] : undefined;
  const verifier = Object.hasOwn(fields, 'verifier') ? fields['verifier'] : undefined;
  const expiresAt = Object.hasOwn(fields, 'expiresAt') ? fields['expiresAt'] : undefined;
  if (
    clientId === undefined ||
    registeredClientId === undefined ||
    !isText(redirectUri) ||
    !isText(nonce) ||
    !isText(verifier) ||
    typeof expiresAt !== 'number'
  )
    return undefined;
  return { redirectUri, clientId, registeredClientId, expiresAt, nonce, verifier };
}

/** Names both tokens: an issuer may repeat either one while it replaces the other. */
function pairOf(tokens: StoredTokens): string {
  return JSON.stringify([tokens.accessToken, tokens.refreshToken]);
}

/** Whether `record` holds the tokens of one of the renewals `unconfirmed` names. */
function holdsOneOf(
  unconfirmed: ReadonlySet<string> | undefined,
  record: CredentialRecord | undefined,
): boolean {
  return record?.tokens ? unconfirmed?.has(pairOf(record.tokens)) === true : false;
}

function planUseOf(scopes: readonly string[]): AccessToken['planUse'] {
  return scopes.includes(planUseScope) ? 'granted' : 'not_granted';
}

function sessionOf(record: CredentialRecord): Session {
  return {
    clientId: record.clientId,
    subject: record.subject,
    email: record.email,
    scopes: [...record.scopes],
    planUse: planUseOf(record.scopes),
    signedIn: record.tokens !== null,
    expiresAt: record.tokens?.expiresAt,
  };
}

function failureError(failure: TokenFailure, step: string): ChatgptSignInError {
  if (failure.kind === 'network')
    return new ChatgptSignInError('retryable', `The ${step} request got no response.`, true);
  if (failure.status >= 500 || failure.status === 429)
    return new ChatgptSignInError(
      'retryable',
      `The issuer could not serve the ${step} request (status ${failure.status}).`,
      true,
    );
  if (failure.code === 'invalid_client')
    return new ChatgptSignInError(
      'configuration',
      `The issuer rejected the client configuration during the ${step} request.`,
    );
  return new ChatgptSignInError(
    'retryable',
    `The issuer refused the ${step} request${failure.code === undefined ? '' : ` (${failure.code})`}.`,
    true,
  );
}

export function createChatgptSignIn(options: ChatgptSignInOptions): ChatgptSignIn {
  const { applicationName } = options;
  const send = options.fetch;
  const now = options.now ?? (() => Date.now());
  const renewalWindow = options.renewalWindowMilliseconds ?? defaultRenewalWindow;
  const attemptLifetime = options.attemptLifetimeMilliseconds ?? defaultAttemptLifetime;
  const wait =
    options.wait ??
    ((milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));

  /** Every host store failure becomes one typed error that keeps the original as its cause. */
  async function guarded<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof ChatgptSignInError) throw error;
      throw new ChatgptSignInError('store_failed', 'The credential store failed.', true, {
        cause: error,
      });
    }
  }
  const hostStore = options.store;
  const store: CredentialStore = {
    read: (key) => guarded(() => hostStore.read(key)),
    write: (key, value, expectedRevision) =>
      guarded(() => hostStore.write(key, value, expectedRevision)),
    savePending: (state, value, expiresAt) =>
      guarded(() => hostStore.savePending(state, value, expiresAt)),
    takePending: (state) => guarded(() => hostStore.takePending(state)),
  };

  const claims = createRenewalClaims(store, hostRecordKey, now);

  function report(diagnostic: Diagnostic): void {
    try {
      options.onDiagnostic?.(diagnostic);
    } catch {
      // A host's diagnostics hook must not break a sign-in.
    }
  }

  const renewals = new Map<string, Promise<AccessToken>>();
  /** Accounts being signed out: no renewal starts for them until the sign-out finishes. */
  const signingOut = new Set<string>();
  const signOutRuns = new Map<string, Promise<SignOutResult>>();
  /** A renewed record whose save failed: the issuer retired the token it replaced. */
  const unsaved = new Map<string, HeldRenewal>();
  /** For each client, the sign-in saves begun. Each takes the next number. */
  const begunSaves = new Map<string, number>();
  /** For each client, the number of the latest begun save known to have landed. */
  const landedSaves = new Map<string, number>();
  /**
   * For each client, the `idToken` the latest save known to have landed replaced, and that save's
   * number. One is enough: only one save begun before a renewal was read can land after it, and
   * any save that pushes that one out of here began later, which `landedSaves` answers for.
   */
  const replacedSignIns = new Map<string, { save: number; idToken: string }>();
  /** The revocations running now, so a token two operations drop at once is sent once. */
  const revoking = new Map<string, Promise<RevocationOutcome>>();
  const droppingNow = new Set<Promise<void>>();
  /** The outcomes no call to `settleRevocations` has returned yet: one for each client. */
  const droppedOutcomes = new Map<string, RevocationOutcome>();
  let discoveryPromise: Promise<DiscoveryDocument> | undefined;
  let keysCache: JsonWebKeyWithIdentifier[] | undefined;

  function discovery(): Promise<DiscoveryDocument> {
    discoveryPromise ??= fetchDiscovery(send).catch((error: unknown) => {
      discoveryPromise = undefined;
      throw error;
    });
    return discoveryPromise;
  }

  async function publishedKeys(refresh: boolean): Promise<JsonWebKeyWithIdentifier[]> {
    if (keysCache !== undefined && !refresh) return keysCache;
    const { jwksUri } = await discovery();
    if (jwksUri === undefined)
      throw new ChatgptSignInError(
        'response_malformed',
        "The issuer's configuration names no key set.",
      );
    keysCache = await fetchKeys(send, jwksUri);
    return keysCache;
  }

  /** The host record, created when absent. One that cannot be read is replaced and reported. */
  async function hostSnapshot(): Promise<HostSnapshot> {
    for (let round = 0; round < 3; round += 1) {
      const stored = await store.read(hostRecordKey);
      let expected: string | undefined;
      if (stored !== undefined) {
        expected = stored.revision;
        try {
          return { record: parseHostRecord(stored.value), revision: stored.revision };
        } catch (error) {
          const reason =
            error instanceof ChatgptSignInError && error.code === 'record_version_unsupported'
              ? 'record_version_unsupported'
              : 'record_malformed';
          report({ kind: 'host_record_replaced', reason });
        }
      }
      const created: HostRecord = { version: 1, hostId: `urn:uuid:${crypto.randomUUID()}` };
      const written = await store.write(hostRecordKey, created, expected);
      if (written.ok) return { record: created, revision: written.revision };
    }
    throw new ChatgptSignInError('store_conflict', 'The host identifier could not be saved.', true);
  }

  /** Saves a change to the host record, re-reading when another process moved it. */
  function updateHost(change: (record: HostRecord) => HostRecord | undefined): Promise<void> {
    return claims.inTurn(async () => {
      let rounds = 0;
      let current = await hostSnapshot();
      while (rounds < 3) {
        const next = change(current.record);
        if (next === undefined) return;
        const written = await store.write(
          hostRecordKey,
          claims.withoutLapsed(next),
          current.revision,
        );
        if (written.ok) return;
        const after = await hostSnapshot();
        // Another client's claim moved the record and nothing a sign-in reads: not a lost round.
        const claimOnly =
          !sameClaims(after.record, current.record) &&
          after.record.hostId === current.record.hostId &&
          after.record.unclaimedClientId === current.record.unclaimedClientId;
        if (!claimOnly) rounds += 1;
        current = after;
      }
      throw new ChatgptSignInError('store_conflict', 'The host record could not be saved.', true);
    });
  }

  async function readStored(clientId: string): Promise<Stored | undefined> {
    const stored = await store.read(clientId);
    if (stored === undefined) return undefined;
    try {
      return {
        revision: stored.revision,
        record: parseCredentialRecord(stored.value),
        problem: undefined,
      };
    } catch (error) {
      if (error instanceof ChatgptSignInError)
        return { revision: stored.revision, record: undefined, problem: error };
      throw error;
    }
  }

  /** The saved account, or the "sign in again" failure when its record cannot be read. */
  async function readSnapshot(clientId: string): Promise<Snapshot | undefined> {
    const stored = await readStored(clientId);
    if (stored === undefined) return undefined;
    if (stored.record === undefined) throw signInAgain(stored.problem?.code);
    return { record: stored.record, revision: stored.revision };
  }

  async function begin(input: BeginSignInOptions): Promise<BeginSignInResult> {
    const { redirectPort, clientId } = input;
    if (!Number.isInteger(redirectPort) || redirectPort < 1 || redirectPort > 65_535)
      throw new ChatgptSignInError(
        'redirect_port_invalid',
        'The redirect port is not a valid port.',
      );
    // A record that cannot be read does not block a new sign-in: it is replaced on completion.
    const saved = clientId === undefined ? undefined : await readStored(clientId);
    if (clientId !== undefined && saved === undefined)
      throw new ChatgptSignInError(
        'account_unknown',
        'No account is saved under that client identifier.',
      );
    const host = await hostSnapshot();
    let registeredClientId: string | undefined;
    const unclaimed = host.record.unclaimedClientId;
    if (clientId === undefined && unclaimed !== undefined)
      // A claimed client is no longer unclaimed, whatever a failed cleanup left behind.
      registeredClientId = (await store.read(unclaimed)) === undefined ? unclaimed : undefined;
    const hostId = host.record.hostId;
    const state = randomToken(32);
    const nonce = randomToken(32);
    const verifier = randomToken(48);
    const redirectUri = `http://127.0.0.1:${redirectPort}/auth/callback`;
    const parameters = new URLSearchParams({
      response_type: 'code',
      client_id: clientId ?? registeredClientId ?? dynamicClientIdentifier,
      redirect_uri: redirectUri,
      scope: requestedScopes.join(' '),
      resource: resourceIdentifier,
      state,
      nonce,
      code_challenge: await sha256Base64Url(verifier),
      code_challenge_method: 'S256',
      ext_agent_host_id: hostId,
    });
    if (clientId === undefined && registeredClientId === undefined)
      parameters.set('agent_name_hint', applicationName);
    else if (saved?.record !== undefined) parameters.set('id_token_hint', saved.record.idToken);
    const attempt: PendingAttempt = {
      state,
      redirectUri,
      clientId,
      expiresAt: now() + attemptLifetime,
    };
    const stored: PendingState = {
      redirectUri,
      clientId: clientId ?? null,
      registeredClientId: registeredClientId ?? null,
      expiresAt: attempt.expiresAt,
      nonce,
      verifier,
    };
    await store.savePending(state, stored, attempt.expiresAt);
    return {
      authorizationUrl: new URL(`${authorizationEndpoint}?${parameters.toString()}`),
      attempt,
    };
  }

  /**
   * The attempt is taken from the store once, so no failure after that can succeed on a second call
   * with the same callback: a failure that would otherwise say "retry" says "begin again" instead.
   */
  async function complete(query: string | URLSearchParams): Promise<Session> {
    // A copy: the caller owns `query` and may change it while this function awaits.
    const parameters = new URLSearchParams(
      typeof query === 'string' ? query.replace(/^\?/, '') : query,
    );
    const state = parameters.get('state');
    if (state === null)
      throw new ChatgptSignInError('state_unknown', 'The callback names no sign-in in progress.');
    // The state is single use: taking it removes it, whatever happens next. A take that throws
    // removed nothing the store can vouch for, so that failure stays retryable.
    const taken = parsePending(await store.takePending(state));
    if (taken === undefined)
      throw new ChatgptSignInError('state_unknown', 'The callback names no sign-in in progress.');
    try {
      return await completeAttempt(parameters, taken);
    } catch (error) {
      // A store failure keeps its own code, but the attempt is spent: it is no longer retryable.
      if (error instanceof ChatgptSignInError && error.code === 'store_failed')
        throw new ChatgptSignInError('store_failed', error.message, false, { cause: error.cause });
      if (error instanceof ChatgptSignInError && error.retryable)
        throw new ChatgptSignInError(
          'begin_again',
          'The sign-in could not be completed and its attempt is spent: begin a new sign-in.',
          false,
          { cause: error },
        );
      throw error;
    }
  }

  async function completeAttempt(
    parameters: URLSearchParams,
    attempt: PendingState,
  ): Promise<Session> {
    if (now() >= attempt.expiresAt)
      throw new ChatgptSignInError(
        'state_expired',
        'The sign-in attempt expired before its callback.',
      );
    if (parameters.has('error'))
      throw new ChatgptSignInError('authorization_denied', 'The authorization was refused.');
    const code = parameters.get('code');
    if (code === null || code === '')
      throw new ChatgptSignInError('code_missing', 'The callback carries no authorization code.');
    const callbackClient = parameters.get('client_id');
    let clientId: string;
    if (attempt.clientId === null) {
      const issued = callbackClient ?? attempt.registeredClientId;
      if (issued === null || issued === '' || issued === dynamicClientIdentifier)
        throw new ChatgptSignInError(
          'registration_incomplete',
          'The callback issued no client identifier.',
        );
      if (attempt.registeredClientId !== null && issued !== attempt.registeredClientId)
        throw new ChatgptSignInError(
          'client_mismatch',
          'The callback names a different client identifier than the sign-in did.',
        );
      clientId = issued;
      // Keep the issued client before the exchange: if the exchange fails, the next sign-in reuses it.
      await updateHost((record) =>
        record.unclaimedClientId === clientId
          ? undefined
          : { ...record, unclaimedClientId: clientId },
      );
    } else {
      if (callbackClient !== null && callbackClient !== attempt.clientId)
        throw new ChatgptSignInError(
          'client_mismatch',
          'The callback names a different client identifier than the sign-in did.',
        );
      clientId = attempt.clientId;
    }
    const issued: Issued = { before: await heldTokens(clientId) };
    try {
      return await exchangeAndSave(parameters, attempt, clientId, code, issued);
    } catch (error) {
      if (issued.refreshToken !== undefined)
        await dropUnsaved(clientId, issued.refreshToken, issued.before);
      throw error;
    }
  }

  /** Exchanges the code and saves the result. `issued` holds the refresh token until it is kept. */
  async function exchangeAndSave(
    parameters: URLSearchParams,
    attempt: PendingState,
    clientId: string,
    code: string,
    issued: Issued,
  ): Promise<Session> {
    const exchanged = await postTokenRequest(
      send,
      {
        grant_type: 'authorization_code',
        client_id: clientId,
        code,
        code_verifier: attempt.verifier,
        redirect_uri: attempt.redirectUri,
        resource: resourceIdentifier,
      },
      (refreshToken) => {
        issued.refreshToken = refreshToken;
      },
    );
    if (!exchanged.ok) {
      const { failure } = exchanged;
      if (failure.kind === 'issuer' && failure.code === 'invalid_grant')
        throw new ChatgptSignInError(
          'code_rejected',
          'The issuer rejected the authorization code: start a new sign-in with the same client identifier.',
        );
      throw failureError(failure, 'code exchange');
    }
    const { response } = exchanged;
    if (response.idToken === undefined || response.refreshToken === undefined)
      throw new ChatgptSignInError(
        'response_malformed',
        "The issuer's token response is malformed.",
      );
    const identity = await verifyIdToken(response.idToken, {
      issuer: issuerUrl,
      audience: clientId,
      nonce: attempt.nonce,
      now: now(),
      keys: publishedKeys,
    });
    // A record that cannot be read is replaced by this sign-in.
    const existing = await readStored(clientId);
    if (existing?.record !== undefined && existing.record.subject !== identity.subject)
      throw new ChatgptSignInError(
        'account_mismatch',
        'The signed-in account is not the one saved under this client identifier.',
      );
    // The issuer handed back a token the saved sign-in held, and it has left the record since:
    // another sign-in, a renewal or a sign-out retired it, so saving it would end the session.
    if (
      issued.before?.has(response.refreshToken) === true &&
      existing?.record !== undefined &&
      existing.record.tokens?.refreshToken !== response.refreshToken &&
      unsaved.get(clientId)?.record.tokens?.refreshToken !== response.refreshToken
    )
      throw new ChatgptSignInError(
        'store_conflict',
        'The credential record changed while the sign-in completed.',
        true,
      );
    const saved = now();
    const host = await hostSnapshot();
    const tokens: StoredTokens = {
      accessToken: response.accessToken,
      refreshToken: response.refreshToken,
      expiresAt: saved + response.expiresInSeconds * 1000,
    };
    const record: CredentialRecord = {
      version: 1,
      clientId,
      hostId: host.record.hostId,
      issuer: issuerUrl,
      subject: identity.subject,
      idToken: response.idToken,
      tokenType: response.tokenType,
      scopes: response.scopes ?? parameters.get('scope')?.split(/\s+/).filter(Boolean) ?? [],
      tokens,
      savedAt: saved,
    };
    if (identity.email !== undefined) record.email = identity.email;
    if (response.earliestRefreshAt !== undefined)
      record.earliestRefreshAt = response.earliestRefreshAt;
    // Numbered before the write: a renewal read from here on may be of a sign-in saved over this one.
    const save = savesBegunFor(clientId) + 1;
    begunSaves.set(clientId, save);
    let written;
    try {
      written = await store.write(clientId, record, existing?.revision);
    } catch (error) {
      delete issued.refreshToken;
      await settleUnclearSave(record, tokens.refreshToken, existing, issued.before, save);
      throw error;
    }
    if (!written.ok)
      throw new ChatgptSignInError(
        'store_conflict',
        'The credential record changed while the sign-in completed.',
        true,
      );
    const shared = issued.before?.has(tokens.refreshToken);
    dropReplaced(clientId, tokens.refreshToken, existing, shared);
    await letGo(clientId, save, existing?.record?.idToken);
    try {
      await updateHost((current) => {
        if (current.unclaimedClientId !== clientId) return undefined;
        const { unclaimedClientId: _claimed, ...rest } = current;
        return rest;
      });
    } catch {
      // `begin` ignores an unclaimed client that has a record, so a failed cleanup is harmless.
    }
    return sessionOf(record);
  }

  /**
   * Whether a sign-in has been saved over the one `renewal` renews. The store answers when it can
   * be read; the saves this client has seen land answer when it cannot.
   */
  function isReplaced(clientId: string, renewal: HeldRenewal, read: LookedUp): boolean {
    // Asked after the read: a sign-in may be saved while it runs.
    if (hasSeenReplacement(clientId, renewal)) return true;
    if (read.unknown || read.record === undefined) return false;
    return read.record.idToken !== renewal.record.idToken;
  }

  function savesBegunFor(clientId: string): number {
    return begunSaves.get(clientId) ?? 0;
  }

  /**
   * Whether a save known to have landed replaced what `renewal` renews: one begun after it was
   * read, or one that had its sign-in's record in front of it, which may have begun earlier.
   */
  function hasSeenReplacement(clientId: string, renewal: HeldRenewal): boolean {
    if ((landedSaves.get(clientId) ?? 0) > renewal.seen) return true;
    return replacedSignIns.get(clientId)?.idToken === renewal.record.idToken;
  }

  /** Stops serving a held renewal and settles its token. Only the first caller does either. */
  async function discard(clientId: string, held: HeldRenewal): Promise<void> {
    if (unsaved.get(clientId) !== held) return;
    unsaved.delete(clientId);
    await dropSuperseded(clientId, held.record);
  }

  async function getSession(clientId: string): Promise<Session | undefined> {
    const session = await sessionFor(clientId);
    // A sign-out under way already refuses every token, so it is not reported as signed in.
    if (session === undefined || !signingOut.has(clientId)) return session;
    return { ...session, signedIn: false, expiresAt: undefined };
  }

  async function sessionFor(clientId: string): Promise<Session | undefined> {
    const held = unsaved.get(clientId);
    if (held !== undefined) {
      const read = await lookUp(clientId);
      if (isReplaced(clientId, held, read)) {
        // A sign-out under way is revoking what is held, so it settles it.
        if (!signingOut.has(clientId)) await discard(clientId, held);
      } else if (!held.refused || (!read.unknown && read.record !== undefined))
        return sessionOf(held.record);
    }
    const snapshot = await readSnapshot(clientId);
    return snapshot === undefined ? undefined : sessionOf(snapshot.record);
  }

  function tokenOf(record: CredentialRecord): AccessToken {
    if (record.tokens === null) throw signInAgain();
    return {
      accessToken: record.tokens.accessToken,
      expiresAt: record.tokens.expiresAt,
      planUse: planUseOf(record.scopes),
      scopes: [...record.scopes],
    };
  }

  /**
   * Where a renewal whose write threw, or was refused, stands. `saved`: the write landed.
   * `unsaved`: it is still to be written, over `revision`. `over`: a sign-in, another renewal or a
   * sign-out has replaced it. `unknown`: the store cannot say. `threw` is about the latest write
   * only; an earlier refusal stays on the renewal.
   */
  type Standing =
    | { is: 'saved' | 'unsaved'; revision: string }
    | { is: 'over' }
    | { is: 'unknown'; error: unknown };

  async function standingOf(
    clientId: string,
    renewal: HeldRenewal,
    threw: boolean,
  ): Promise<Standing> {
    let stored: Stored | undefined;
    try {
      stored = await readStored(clientId);
    } catch (error) {
      return hasSeenReplacement(clientId, renewal) ? { is: 'over' } : { is: 'unknown', error };
    }
    // Asked after the read: a sign-in may be saved while it runs.
    if (hasSeenReplacement(clientId, renewal)) return { is: 'over' };
    const record = stored?.record;
    const kept: Standing = { is: 'unsaved', revision: renewal.revision };
    // A record that cannot be read or is gone says nothing about a write that threw, nor about a
    // refusal before it.
    if (stored === undefined || record === undefined) {
      if (!threw) return { is: 'over' };
      if (!renewal.refused) return kept;
      const error = new ChatgptSignInError(
        'store_failed',
        'The credential record cannot be read.',
        true,
        { cause: stored?.problem },
      );
      return { is: 'unknown', error };
    }
    if (record.idToken !== renewal.record.idToken) return { is: 'over' };
    const { revision } = stored;
    // Both tokens: an issuer may rotate the refresh token and repeat the access token.
    if (
      record.tokens?.accessToken === renewal.record.tokens?.accessToken &&
      record.tokens?.refreshToken === renewal.record.tokens?.refreshToken
    )
      return { is: 'saved', revision };
    // This client's own earlier write, which reported that it did not land.
    if (holdsOneOf(renewal.unconfirmed, record)) return { is: 'unsaved', revision };
    // A refusal that moved nothing is the store's, not another writer's.
    return !renewal.refused || revision === renewal.revision ? kept : { is: 'over' };
  }

  /** Tries to save a renewed record the last call could not. Returns the snapshot to continue from. */
  async function settleUnsaved(clientId: string, held: HeldRenewal): Promise<Snapshot | undefined> {
    let threw = false;
    try {
      const written = await store.write(clientId, held.record, held.revision);
      if (written.ok) {
        unsaved.delete(clientId);
        return { record: held.record, revision: written.revision };
      }
      // Marked before the read back, so that nothing describes it while that runs.
      held.refused = true;
    } catch {
      threw = true;
    }
    // Said again, in case the store would not take it when the renewal was first held.
    await claims.settle(clientId, held.spent ?? []);
    const standing = await standingOf(clientId, held, threw);
    // Let go while the read ran, by a sign-in that saved.
    if (unsaved.get(clientId) !== held) return undefined;
    if (standing.is === 'over') {
      await discard(clientId, held);
      return undefined;
    }
    if (standing.is === 'unknown') {
      // A refusal that cannot be explained: nothing is sent until the store answers.
      if (held.refused) throw standing.error;
      return held;
    }
    if (standing.is === 'saved') {
      unsaved.delete(clientId);
      return { record: held.record, revision: standing.revision };
    }
    const moved = { ...held, revision: standing.revision, refused: false };
    unsaved.set(clientId, moved);
    return moved;
  }

  /** Removes the claim of a sign-in that is over, and leaves one the account has since begun. */
  function dropClaim(clientId: string): Promise<void> {
    return claims.drop(clientId, async () => {
      try {
        const stored = await readStored(clientId);
        return stored === undefined || stored.record?.tokens === null;
      } catch {
        return false;
      }
    });
  }

  async function clearTokens(clientId: string, snapshot: Snapshot): Promise<boolean> {
    const written = await store.write(
      clientId,
      { ...snapshot.record, tokens: null, savedAt: now() },
      snapshot.revision,
    );
    return written.ok;
  }

  async function resolveToken(clientId: string): Promise<AccessToken> {
    let held = unsaved.get(clientId);
    let snapshot: Snapshot | undefined;
    let seen = 0;
    for (let round = 0; round < adoptionRounds; round += 1) {
      // Before the record, so that a claim made after it was read stops this one.
      const seenClaims = await claims.view();
      if (held !== undefined) {
        seen = held.seen;
        snapshot = await settleUnsaved(clientId, held);
        held = unsaved.get(clientId);
      }
      let overtaken = false;
      if (snapshot === undefined) {
        seen = savesBegunFor(clientId);
        snapshot = await readSnapshot(clientId);
        overtaken = savesBegunFor(clientId) !== seen;
      }
      if (snapshot === undefined)
        throw new ChatgptSignInError(
          'account_unknown',
          'No account is saved under that client identifier.',
        );
      const { record } = snapshot;
      if (record.tokens === null) throw signInAgain();
      if (record.tokens.expiresAt - renewalWindow > now()) return tokenOf(record);
      // A save that began during the read may be what it returned, and `seen` predates that save,
      // so the record is read again rather than renewed. Each read spends a round: saves that keep
      // landing end in the conflict below, with nothing sent.
      if (overtaken) {
        snapshot = undefined;
        continue;
      }
      const sent = record.tokens.refreshToken;
      const prior = snapshot.spent ?? [];
      const spending = [...new Set([...prior, await sha256Base64Url(sent)])];
      // Unread claims may hold one on this token, and a token not sent is not lost.
      if (seenClaims === 'unreadable') {
        if (record.tokens.expiresAt > now()) return tokenOf(record);
        throw new ChatgptSignInError('store_failed', 'The credential store failed.', true);
      }
      if (seenClaims !== undefined) {
        const theirs = claims.inTheWay(seenClaims, clientId, spending);
        if (theirs !== undefined) {
          // Another client is renewing, or has and could not save. The token in hand may be good.
          if (record.tokens.expiresAt > now()) return tokenOf(record);
          if (claims.inForce(theirs))
            throw new ChatgptSignInError(
              'retryable',
              'Another client is renewing this sign-in.',
              true,
            );
          // Spent and unsaved for a whole claim, with no token left to serve: the sign-in is over.
          // It is cleared, so that what the host reports agrees with what this call says.
          if (!(await clearTokens(clientId, snapshot))) {
            snapshot = undefined;
            continue;
          }
          await dropClaim(clientId);
          throw signInAgain();
        }
        const based = snapshot.revision;
        const unchanged = async () => {
          const stored = await readStored(clientId).catch(() => undefined);
          return stored?.revision === based;
        };
        const taken = await claims.take(seenClaims, clientId, spending, unchanged);
        // A claim that lapsed while it was written no longer holds anyone off.
        if (taken.is === 'moved' || (taken.is === 'claimed' && now() >= taken.until)) {
          snapshot = undefined;
          continue;
        }
      }
      let answer;
      try {
        answer = await postTokenRequest(send, {
          grant_type: 'refresh_token',
          client_id: clientId,
          refresh_token: sent,
          resource: resourceIdentifier,
        });
      } catch (error) {
        await claims.settle(clientId, prior);
        throw error;
      }
      if (!answer.ok) {
        const { failure } = answer;
        const code = failure.kind === 'issuer' && failure.status < 500 ? failure.code : undefined;
        if (code === undefined || !terminalRefreshCodes.has(code)) {
          // No answer to keep, so nothing is gained by holding others off.
          await claims.settle(clientId, prior);
          throw failureError(failure, 'renewal');
        }
        const stored = await readSnapshot(clientId);
        const based = snapshot;
        snapshot = undefined;
        // A record holding this client's own earlier write is not a newer one: its token is spent.
        const own = holdsOneOf(based.unconfirmed, stored?.record);
        if (stored !== undefined && stored.revision !== based.revision && !own) {
          // Another process saved a newer record than the one we sent from: adopt it.
          unsaved.delete(clientId);
          held = undefined;
          continue;
        }
        const target = own ? stored : (held ?? stored);
        if (target === undefined || !(await clearTokens(clientId, target))) continue;
        unsaved.delete(clientId);
        throw signInAgain();
      }
      const { response } = answer;
      const tokens: StoredTokens = {
        accessToken: response.accessToken,
        refreshToken: response.refreshToken ?? sent,
        expiresAt: now() + response.expiresInSeconds * 1000,
      };
      const renewed: CredentialRecord = {
        ...record,
        tokenType: response.tokenType,
        scopes: response.scopes ?? record.scopes,
        tokens,
        savedAt: now(),
      };
      if (response.earliestRefreshAt !== undefined)
        renewed.earliestRefreshAt = response.earliestRefreshAt;
      const baseRevision = snapshot.revision;
      const unconfirmed = new Set(snapshot.unconfirmed).add(pairOf(tokens));
      // An issuer may hand the same refresh token back, and then it is not used up.
      const rotated = tokens.refreshToken !== sent;
      const failed: HeldRenewal = {
        record: renewed,
        revision: baseRevision,
        seen,
        unconfirmed,
        spent: rotated ? spending : prior,
        refused: false,
      };
      snapshot = undefined;
      let threw = false;
      try {
        const written = await store.write(clientId, renewed, baseRevision);
        if (written.ok) {
          unsaved.delete(clientId);
          // A new token moves the claim out of the way by itself; the same one does not.
          if (!rotated) await claims.settle(clientId, []);
          return tokenOf(renewed);
        }
        failed.refused = true;
      } catch {
        threw = true;
      }
      // Before the read back: from the last await there to `unsaved.set`, no sign-in may save.
      await claims.settle(clientId, failed.spent ?? []);
      const standing = await standingOf(clientId, failed, threw);
      if (standing.is === 'saved') {
        unsaved.delete(clientId);
        return tokenOf(renewed);
      }
      // A refusal that cannot be explained may be the store's own, with the token just sent still
      // saved: the renewal is kept, and nothing is sent until the store answers. It is reported too,
      // since another writer may have won, and then nothing keeps it.
      if (standing.is === 'unknown' && failed.refused) {
        leave(clientId);
        unsaved.set(clientId, failed);
        throw standing.error;
      }
      if (standing.is === 'unsaved' || standing.is === 'unknown') {
        // The renewed token is the only live one: hold it, and save it next.
        const moved =
          standing.is === 'unsaved'
            ? { ...failed, revision: standing.revision, refused: false }
            : failed;
        unsaved.set(clientId, moved);
        if (threw) return tokenOf(renewed);
        held = moved;
        continue;
      }
      // What it was renewed from is spent, so it is forgotten before anything else can meet it.
      unsaved.delete(clientId);
      await dropSuperseded(clientId, renewed);
      held = undefined;
    }
    throw new ChatgptSignInError(
      'store_conflict',
      'The credential record kept changing during renewal.',
      true,
    );
  }

  function getAccessToken(clientId: string): Promise<AccessToken> {
    // A sign-out in progress fences renewals: a rotated token would outlive its revocation.
    if (signingOut.has(clientId)) return Promise.reject(signInAgain('signed_out'));
    const running = renewals.get(clientId);
    if (running !== undefined) return running;
    const started = resolveToken(clientId).finally(() => {
      renewals.delete(clientId);
    });
    renewals.set(clientId, started);
    return started;
  }

  /** Revokes a token, joining a revocation of the same one that is still running. */
  function revoke(clientId: string, refreshToken: string): Promise<RevocationOutcome> {
    const running = revoking.get(refreshToken);
    if (running !== undefined) return running;
    const started = requestRevocation(clientId, refreshToken).finally(() => {
      revoking.delete(refreshToken);
    });
    revoking.set(refreshToken, started);
    return started;
  }

  /** Asks the issuer to revoke a token, again after a pause when it could not be reached. */
  async function requestRevocation(
    clientId: string,
    refreshToken: string,
  ): Promise<RevocationOutcome> {
    for (let attempt = 1; attempt <= revocationAttempts; attempt += 1) {
      let answer: Awaited<ReturnType<typeof postRevocation>> = 'unavailable';
      try {
        const { revocationEndpoint } = await discovery();
        if (revocationEndpoint === undefined) return 'not_confirmed';
        answer = await postRevocation(send, revocationEndpoint, {
          token: refreshToken,
          token_type_hint: 'refresh_token',
          client_id: clientId,
        });
      } catch {
        answer = 'unavailable';
      }
      if (answer !== 'unavailable') return answer;
      if (attempt < revocationAttempts) await wait(revocationBackoff * 2 ** (attempt - 1));
    }
    return 'not_confirmed';
  }

  // What follows sends the tokens nothing keeps. A token is sent only when a read, or the write that
  // replaced its record, shows that no saved record holds it and that the saved sign-in does not
  // descend from it: an issuer may end every token of a sign-in with any one of them. A read that
  // fails, or a record that cannot be parsed, proves nothing: the token is not sent, and is reported
  // as not confirmed. Tokens are compared, never revisions, and a record's `idToken` names its
  // sign-in, which renewals keep.

  function noteDropped(clientId: string, outcome: RevocationOutcome): void {
    droppedOutcomes.set(clientId, combine(droppedOutcomes.get(clientId), outcome));
    if (outcome === 'not_confirmed') report({ kind: 'dropped_token_unconfirmed' });
  }

  /** A token that may be live and cannot be sent: whether a saved record needs it is not known. */
  function leave(clientId: string): void {
    noteDropped(clientId, 'not_confirmed');
  }

  /** Starts a revocation that nothing but `settleRevocations` waits for. */
  function drop(clientId: string, refreshToken: string): void {
    const running: Promise<void> = revoke(clientId, refreshToken)
      .then(
        (outcome) => noteDropped(clientId, outcome),
        () => noteDropped(clientId, 'not_confirmed'),
      )
      .finally(() => {
        droppingNow.delete(running);
      });
    droppingNow.add(running);
  }

  /** Reads the record. `unknown` when the store cannot say what, if anything, is saved. */
  async function lookUp(clientId: string): Promise<LookedUp> {
    try {
      const stored = await readStored(clientId);
      if (stored !== undefined && stored.record === undefined) return { unknown: true };
      return { unknown: false, record: stored?.record };
    } catch {
      return { unknown: true };
    }
  }

  /** What the saved sign-in holds now, taken before a code exchange. */
  async function heldTokens(clientId: string): Promise<HeldBefore> {
    // Taken first: a held renewal may be saved, and rotated, while the read runs.
    const held = unsaved.get(clientId)?.record.tokens?.refreshToken;
    const read = await lookUp(clientId);
    if (read.unknown) return undefined;
    return new Set(
      [held, read.record?.tokens?.refreshToken].filter((token) => token !== undefined),
    );
  }

  /** Sends an issued token that `record`, just read, does not keep, unless it was held before. */
  function dropIssued(
    clientId: string,
    refreshToken: string,
    before: HeldBefore,
    record: CredentialRecord | undefined,
  ): void {
    if (record?.tokens?.refreshToken === refreshToken) return;
    if (unsaved.get(clientId)?.record.tokens?.refreshToken === refreshToken) return;
    if (before === undefined) leave(clientId);
    else if (!before.has(refreshToken)) drop(clientId, refreshToken);
  }

  /** A sign-in's token that was never written. */
  async function dropUnsaved(
    clientId: string,
    refreshToken: string,
    before: HeldBefore,
  ): Promise<void> {
    const read = await lookUp(clientId);
    if (read.unknown) leave(clientId);
    else dropIssued(clientId, refreshToken, before, read.record);
  }

  /**
   * After the record `existing` was replaced: the tokens of its sign-in, which include a renewal of
   * it held unsaved. A held renewal of any other sign-in is not this function's. They are sent only
   * when `shared` is `false`. `true` says the issuer
   * handed back a token the saved sign-in already held, so they may belong to the one now saved;
   * `undefined` says the read before the exchange failed.
   */
  function dropReplaced(
    clientId: string,
    kept: string,
    existing: Stored | undefined,
    shared: boolean | undefined,
  ): void {
    const pending = unsaved.get(clientId);
    const held = pending?.record.idToken === existing?.record?.idToken ? pending : undefined;
    if (held !== undefined) unsaved.delete(clientId);
    // What an unreadable record held is replaced too, and nothing can send it.
    if (existing !== undefined && existing.record === undefined) leave(clientId);
    const replaced = new Set<string>();
    if (held?.record.tokens) replaced.add(held.record.tokens.refreshToken);
    // A held renewal used up the token of the record it was made from, so that one is not sent.
    if (
      existing?.record?.tokens &&
      existing.revision !== held?.revision &&
      !holdsOneOf(held?.unconfirmed, existing.record)
    )
      replaced.add(existing.record.tokens.refreshToken);
    replaced.delete(kept);
    for (const refreshToken of replaced) {
      if (shared === false) drop(clientId, refreshToken);
      else leave(clientId);
    }
  }

  /**
   * After a save known to have landed: it is noted, and a renewal held of what it replaced is let
   * go at once, so nothing serves it, and then settled as one that lost its write. A renewal read
   * after the save began, such as one of the sign-in just saved, stays.
   */
  async function letGo(clientId: string, save: number, over: string | undefined): Promise<void> {
    landedSaves.set(clientId, Math.max(save, landedSaves.get(clientId) ?? 0));
    // Kept by save number: a save that reports late does not push out a later one's.
    if (over !== undefined && save > (replacedSignIns.get(clientId)?.save ?? 0))
      replacedSignIns.set(clientId, { save, idToken: over });
    const held = unsaved.get(clientId);
    if (held !== undefined && hasSeenReplacement(clientId, held)) await discard(clientId, held);
  }

  /** A sign-in's save that threw may have been made anyway, so the record is read back. */
  async function settleUnclearSave(
    record: CredentialRecord,
    refreshToken: string,
    existing: Stored | undefined,
    before: HeldBefore,
    save: number,
  ): Promise<void> {
    const { clientId } = record;
    const read = await lookUp(clientId);
    if (read.unknown) {
      // The new token and each one it was to replace may be live, and each is reported.
      const replaced = [existing, unsaved.get(clientId)].filter((each) => each !== undefined);
      const mayBeLive = 1 + replaced.length;
      for (let index = 0; index < mayBeLive; index += 1) leave(clientId);
      return;
    }
    const current = read.record;
    const shared = before?.has(refreshToken);
    if (current?.idToken === record.idToken) {
      dropReplaced(clientId, refreshToken, existing, shared);
      return letGo(clientId, save, existing?.record?.idToken);
    }
    dropIssued(clientId, refreshToken, before, current);
    // Another sign-in's record: this one may have been saved first, and replaced what was there.
    if (existing !== undefined && existing.record?.idToken !== current?.idToken) {
      const kept = current?.tokens?.refreshToken ?? refreshToken;
      dropReplaced(clientId, kept, existing, shared);
    }
  }

  /**
   * A renewed token that lost its write. A record of the same sign-in that still has tokens may
   * depend on it, so it is not sent; if that record holds another token, this one may be live and
   * kept nowhere. A later sign-in's record, a cleared one or none at all does not depend on it.
   */
  async function dropSuperseded(clientId: string, renewed: CredentialRecord): Promise<void> {
    if (renewed.tokens === null) return;
    const read = await lookUp(clientId);
    if (read.unknown) return leave(clientId);
    const tokens = read.record?.tokens;
    if (tokens?.refreshToken === renewed.tokens.refreshToken) return;
    if (tokens && read.record?.idToken === renewed.idToken) return leave(clientId);
    drop(clientId, renewed.tokens.refreshToken);
  }

  async function settleRevocations(): Promise<DroppedTokenRevocation[]> {
    await Promise.all(droppingNow);
    const outcomes = [...droppedOutcomes].map(([clientId, outcome]) => ({ clientId, outcome }));
    droppedOutcomes.clear();
    return outcomes;
  }

  /** One outcome for several revocations: a token the issuer did not confirm outweighs the rest. */
  function combine(
    first: RevocationOutcome | undefined,
    next: RevocationOutcome,
  ): RevocationOutcome {
    if (first === undefined) return next;
    if (first === 'not_confirmed' || next === 'not_confirmed') return 'not_confirmed';
    return first === 'confirmed' || next === 'confirmed' ? 'confirmed' : 'already_invalid';
  }

  /**
   * The store is shared, so the durable record is what is fenced: the tokens are cleared only by a
   * write against the revision whose refresh token was just revoked. A write that loses means another
   * process saved a newer record, whose token is revoked in the next pass. No token is ever cleared
   * without a revocation attempt, and a record that keeps moving is left as it is.
   */
  async function performSignOut(clientId: string): Promise<SignOutResult> {
    // Fence first: no renewal starts here from now on.
    signingOut.add(clientId);
    try {
      await renewals.get(clientId)?.catch(() => undefined);
      const held = unsaved.get(clientId);
      let current: Snapshot | undefined = held ?? (await readSnapshot(clientId));
      if (current === undefined)
        throw new ChatgptSignInError(
          'account_unknown',
          'No account is saved under that client identifier.',
        );
      let revocation: RevocationOutcome | undefined;
      for (let pass = 0; pass < signOutPasses; pass += 1) {
        if (current === undefined || current.record.tokens === null) break;
        const { refreshToken } = current.record.tokens;
        // Read back, a held renewal's own write holds what this run sent or what it used up.
        if (current === held || !holdsOneOf(held?.unconfirmed, current.record))
          revocation = combine(revocation, await revoke(clientId, refreshToken));
        if (await clearTokens(clientId, current)) {
          unsaved.delete(clientId);
          await dropClaim(clientId);
          return { revocation: revocation ?? 'already_invalid', clearedLocally: true };
        }
        current = await readSnapshot(clientId);
      }
      if (current === undefined || current.record.tokens === null) {
        unsaved.delete(clientId);
        await dropClaim(clientId);
        return { revocation: revocation ?? 'already_invalid', clearedLocally: true };
      }
      return { revocation: 'not_confirmed', clearedLocally: false };
    } finally {
      signingOut.delete(clientId);
    }
  }

  /** A second call while one runs joins it and gets its result, or its failure. */
  function signOut(clientId: string): Promise<SignOutResult> {
    const running = signOutRuns.get(clientId);
    if (running !== undefined) return running;
    const started = performSignOut(clientId).finally(() => {
      signOutRuns.delete(clientId);
    });
    signOutRuns.set(clientId, started);
    return started;
  }

  return { begin, complete, getSession, getAccessToken, signOut, settleRevocations };
}
