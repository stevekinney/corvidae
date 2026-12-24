/** A value read from the host's store together with the revision a later write must name. */
export interface StoredValue {
  value: unknown;
  revision: string;
}

export type StoreWriteResult = { ok: true; revision: string } | { ok: false; reason: 'conflict' };

/**
 * The host's storage. Both operations must be atomic. `write` takes the revision it expects the
 * key to hold (`undefined` for a key that must not exist yet) and returns `{ ok: false }` when the
 * key has moved, so two processes cannot both save a renewal. Any other failure should throw.
 *
 * A started sign-in lives in the store too, so `begin` and `complete` can run in different
 * processes or Worker isolates. `savePending` keeps a value under its state until `expiresAt`
 * (milliseconds since the epoch; the store may drop it afterwards). `takePending` returns the value
 * and deletes it in one atomic step, so a state is single-use; it returns `undefined` for a state
 * it does not hold. The pending value holds the PKCE verifier: protect it like a credential.
 */
export interface CredentialStore {
  read(key: string): Promise<StoredValue | undefined>;
  write(
    key: string,
    value: unknown,
    expectedRevision: string | undefined,
  ): Promise<StoreWriteResult>;
  savePending(state: string, value: unknown, expiresAt: number): Promise<void>;
  takePending(state: string): Promise<unknown>;
}

export type FetchImplementation = (input: string, init?: RequestInit) => Promise<Response>;

/** The tokens of one registration. `null` after a terminal refresh error or a sign-out. */
export interface StoredTokens {
  accessToken: string;
  refreshToken: string;
  /** Milliseconds since the epoch at which the access token stops being valid. */
  expiresAt: number;
}

/** Persisted format, version 1: one record per issued client identifier. */
export interface CredentialRecord {
  version: 1;
  clientId: string;
  hostId: string;
  issuer: string;
  subject: string;
  email?: string;
  /** Kept after tokens are cleared: it names the account for `id_token_hint`. */
  idToken: string;
  tokenType: string;
  scopes: string[];
  tokens: StoredTokens | null;
  /** Reported by the issuer as `earliest_refresh_at`. Kept, never acted on. */
  earliestRefreshAt?: number;
  savedAt: number;
}

/** The persisted host identifier record, shared by every registration. */
export interface HostRecord {
  version: 1;
  hostId: string;
  /**
   * A client identifier the issuer registered whose sign-in has not completed yet. The next sign-in
   * that names no account reuses it, so a rejected first exchange does not orphan a registration.
   */
  unclaimedClientId?: string;
  /**
   * For each client identifier, the latest claim to renew its sign-in, so that clients sharing a
   * store do not send one refresh token twice. Absent until a renewal is claimed.
   */
  renewals?: Record<string, RenewalClaim>;
}

/** A client's claim to renew a sign-in, kept in the host record. It names no token. */
export interface RenewalClaim {
  /** A random value the claiming client chose for itself. */
  holder: string;
  /** SHA-256 digests of the refresh tokens the holder has sent, or is about to send. */
  tokens: string[];
  /**
   * Milliseconds since the epoch at which the claim ends. One more than two minutes ahead of the
   * reader's clock is read as ended.
   */
  until: number;
  /**
   * True once the holder has an answer it has not saved. The digests are then of spent tokens, so no
   * other client sends one, however old the claim is.
   */
  spent?: boolean;
}

/** What the package tells the host about a situation it recovered from by itself. */
export type Diagnostic =
  | {
      kind: 'host_record_replaced';
      /** Why the stored host record could not be read. */
      reason: 'record_malformed' | 'record_version_unsupported';
    }
  /** A refresh token a sign-in did not keep, or replaced, that was not confirmed revoked. */
  | { kind: 'dropped_token_unconfirmed' };

export type PlanUse = 'granted' | 'not_granted';

/** What the host may see of a signed-in account: no token values. */
export interface Session {
  clientId: string;
  subject: string;
  email: string | undefined;
  scopes: string[];
  planUse: PlanUse;
  /**
   * False after a terminal refresh error or a sign-out, and while a sign-out runs: sign in again
   * with this `clientId`. A renewal another client spent and never saved counts as such an error,
   * once its claim and the saved access token have both run out.
   */
  signedIn: boolean;
  expiresAt: number | undefined;
}

export interface AccessToken {
  accessToken: string;
  expiresAt: number;
  planUse: PlanUse;
  scopes: string[];
}

/** A started sign-in. The authorization URL carries the secrets; this handle carries none. */
export interface PendingAttempt {
  state: string;
  redirectUri: string;
  /** The saved account the attempt reauthorizes, or `undefined` for a new registration. */
  clientId: string | undefined;
  expiresAt: number;
}

export interface BeginSignInResult {
  /** Open it in the system browser, and never write it to a log: it can carry `id_token_hint`. */
  authorizationUrl: URL;
  attempt: PendingAttempt;
}

export type RevocationOutcome = 'confirmed' | 'already_invalid' | 'not_confirmed';

/**
 * A revocation started for a refresh token that a sign-in or a renewal received, or replaced, and
 * that no record was left holding. It names no token.
 */
export interface DroppedTokenRevocation {
  clientId: string;
  outcome: RevocationOutcome;
}

export interface SignOutResult {
  /**
   * What the issuer reported. Tokens are cleared locally whether or not it confirms, unless the
   * stored record keeps changing during sign-out: then `clearedLocally` is false.
   */
  revocation: RevocationOutcome;
  /**
   * False only when another process kept saving new tokens through every pass: the record is left
   * as it stands, nothing is cleared that was not first sent for revocation, and `revocation` is
   * `not_confirmed`. Sign out again.
   */
  clearedLocally: boolean;
}
