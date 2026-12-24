import type { ChatgptSignIn, ChatgptSignInOptions } from './client.ts';
import { createChatgptSignIn } from './client.ts';
import { ChatgptSignInError } from './errors.ts';
import type { CredentialStore, DroppedTokenRevocation, SignOutResult } from './types.ts';

/** The one connection a workflow serves: who owns it and the installation it lives in. */
export interface AccountScope {
  owner: string;
  installation: string;
}

/**
 * What the host knows about the connection right now. The workflow reads it fresh at the start of
 * every operation and again after every await, and keeps none of it. `epoch` is the host's own
 * counter, advanced on every sign-out, sign-in, revocation, replacement and disconnect. `epoch`
 * and `deploymentAvailable` mean what they mean in `@lostgradient/model-connections`'
 * `DiscoverySnapshot`, so a host maps one onto the other without translation.
 */
export interface AccountAuthoritySnapshot {
  owner: string;
  installation: string;
  /** A non-empty string, as the discovery snapshot requires. */
  epoch: string;
  /** The host withdrew the connection. */
  revoked: boolean;
  /** The deployment may hold a ChatGPT credential at all: a local home, never a remote one. */
  deploymentAvailable: boolean;
}

export type AccountAuthorityResult =
  { ok: true; value: AccountAuthoritySnapshot } | { ok: false; reason: 'malformed' };

/** The callback listener a runtime supplies. The package's own loopback listener fits it. */
export interface AccountCallbackListener {
  port: number;
  expectState(state: string): void;
  callback: Promise<URLSearchParams | string>;
  close(): Promise<void>;
}

/** Why the workflow refused. A fixed vocabulary: never text taken from the issuer or the store. */
export type AccountRefusalReason =
  | 'closed'
  | 'ineligible'
  | 'revoked'
  | 'owner_mismatch'
  | 'epoch_changed'
  | 'account_changed'
  | 'authority_unavailable'
  | 'authority_malformed'
  | 'cancelled'
  | 'state_unknown'
  | 'state_expired'
  | 'authorization_denied'
  | 'issuer_invalid'
  | 'issuer_unavailable'
  | 'store_failed'
  | 'not_signed_in'
  | 'signed_out'
  | 'reauthorize'
  | 'plan_not_granted'
  | 'catalog_failed'
  | 'sign_in_failed';

/** What the host is told. It holds no token, no authorization URL and no error. */
export type AccountTransition =
  | { kind: 'signed-in'; epoch: string }
  | { kind: 'signed-out'; epoch: string }
  | { kind: 'reauthorize'; epoch: string }
  | { kind: 'cancelled'; epoch: string | undefined }
  | { kind: 'refused'; reason: AccountRefusalReason; epoch: string | undefined };

/** A refusal or failure the workflow reports. The message is fixed by the reason and holds no cause. */
export class ChatgptAccountError extends Error {
  readonly reason: AccountRefusalReason;
  /** True when the same call can succeed later without the person signing in again. */
  readonly retryable: boolean;

  constructor(reason: AccountRefusalReason, retryable = false) {
    super(`The ChatGPT account refused the call (${reason}).`);
    this.name = 'ChatgptAccountError';
    this.reason = reason;
    this.retryable = retryable;
  }
}

/** The persisted pointer to the saved account (the host's `chatgpt-account` record). */
export interface AccountPointer {
  version: 1;
  clientId: string;
  signedOut?: boolean;
  /** Written by an earlier host to cache its model list. Read past, never kept. */
  catalog?: unknown;
}

export type ParsedAccountPointer =
  | { ok: true; clientId: string; signedOut: boolean }
  | { ok: false; reason: 'malformed' | 'unsupported_version' };

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function own(record: Record<string, unknown>, name: string): unknown {
  return Object.hasOwn(record, name) ? record[name] : undefined;
}

/** Reads a stored pointer, own properties only. Anything it cannot place is refused, never guessed. */
export function parseAccountPointer(value: unknown): ParsedAccountPointer {
  if (!isObject(value)) return { ok: false, reason: 'malformed' };
  const version = own(value, 'version');
  if (version !== 1)
    return { ok: false, reason: typeof version === 'number' ? 'unsupported_version' : 'malformed' };
  const clientId = own(value, 'clientId');
  const signedOut = own(value, 'signedOut');
  if (typeof clientId !== 'string' || clientId === '') return { ok: false, reason: 'malformed' };
  if (signedOut !== undefined && typeof signedOut !== 'boolean')
    return { ok: false, reason: 'malformed' };
  return { ok: true, clientId, signedOut: signedOut === true };
}

/** Reads what the host's authority answered, own properties only. A malformed answer is refused. */
export function parseAccountAuthority(value: unknown): AccountAuthorityResult {
  if (!isObject(value)) return { ok: false, reason: 'malformed' };
  const owner = own(value, 'owner');
  const installation = own(value, 'installation');
  const epoch = own(value, 'epoch');
  const revoked = own(value, 'revoked');
  const deploymentAvailable = own(value, 'deploymentAvailable');
  if (
    typeof owner !== 'string' ||
    owner === '' ||
    typeof installation !== 'string' ||
    installation === '' ||
    typeof epoch !== 'string' ||
    epoch === '' ||
    typeof revoked !== 'boolean' ||
    typeof deploymentAvailable !== 'boolean'
  )
    return { ok: false, reason: 'malformed' };
  return { ok: true, value: { owner, installation, epoch, revoked, deploymentAvailable } };
}

export interface ChatgptAccountOptions<Catalog = never> {
  scope: AccountScope;
  /** The host's durable store. The sign-in package and the pointer both live in it. */
  store: CredentialStore;
  fetch: ChatgptSignInOptions['fetch'];
  applicationName: string;
  now?: () => number;
  wait?: (milliseconds: number) => Promise<void>;
  renewalWindowMilliseconds?: number;
  attemptLifetimeMilliseconds?: number;
  /** The sign-in package's hook for sanitized diagnostics. A throw is ignored. */
  onDiagnostic?: ChatgptSignInOptions['onDiagnostic'];
  /** The store key of the account pointer. Defaults to `chatgpt-account`. */
  pointerKey?: string;
  /** Reads the host's authority. Called fresh; its answer is never kept. */
  authority: () => Promise<unknown>;
  /**
   * Starts the callback listener. Called only after the host's authority admitted the call, so an
   * ineligible home starts none. The signal aborts when the attempt is cancelled.
   */
  listen: (options: { signal: AbortSignal }) => Promise<AccountCallbackListener>;
  /** Told of each sanitized transition. A throw is ignored. */
  notify?: (transition: AccountTransition) => void;
  /** Fetches the host's catalog with a bearer token the workflow never keeps. */
  fetchCatalog?: (token: string, signal: AbortSignal) => Promise<Catalog>;
}

export interface BegunAccountSignIn {
  attemptId: string;
  /** Open it in the system browser. It can carry `id_token_hint`: never log it. */
  authorizationUrl: string;
  /** Settles once; never rejects. */
  completion: Promise<AccountSignInOutcome>;
}

export type AccountSignInOutcome =
  { status: 'completed' } | { status: 'refused'; reason: AccountRefusalReason };

export type AccountState =
  'unavailable' | 'none' | 'signed-out' | 'reauthorize' | 'plan-not-granted' | 'signed-in';

/** What the host may see of the account: no token, no identifier of the credential. */
export interface AccountView {
  state: AccountState;
  /** Why the account is `unavailable`. */
  reason?: AccountRefusalReason;
  email?: string;
  /** The issuer's subject for the signed-in account: an identity, never a credential. */
  accountId?: string;
  pending: boolean;
}

export type CatalogResult<Catalog> =
  { ok: true; catalog: Catalog } | { ok: false; reason: AccountRefusalReason };

export interface ChatgptAccount<Catalog = never> {
  /** Starts one sign-in; a second start cancels the first and discards its verifier. */
  begin(): Promise<BegunAccountSignIn>;
  /** Abandons a sign-in still waiting for its callback. A completing one is left to finish. */
  cancel(attemptId: string): Promise<void>;
  /** The saved account, from storage alone. */
  active(): Promise<AccountView>;
  /** A usable access token, renewed first inside the window. Never returned after a sign-out. */
  accessToken(): Promise<string>;
  /** Fetches the host's catalog; the reply is dropped when the account changed meanwhile. */
  refreshCatalog(): Promise<CatalogResult<Catalog>>;
  signOut(): Promise<SignOutResult>;
  /** The sign-in package's `settleRevocations`. Neither `idle` nor `close` waits for them. */
  settleRevocations(): Promise<DroppedTokenRevocation[]>;
  /** Settles once every started sign-in has settled. */
  idle(): Promise<void>;
  close(): Promise<void>;
}

interface Attempt {
  readonly id: string;
  readonly state: string;
  readonly epoch: string;
  readonly listener: AccountCallbackListener;
  readonly controller: AbortController;
  cancelled: boolean;
  completing: boolean;
  completion: Promise<AccountSignInOutcome>;
}

interface Active {
  epoch: string;
  clientId: string;
}

const pointerRetries = 3;

function reasonOf(error: unknown): AccountRefusalReason {
  if (error instanceof ChatgptAccountError) return error.reason;
  if (!(error instanceof ChatgptSignInError)) return 'sign_in_failed';
  switch (error.code) {
    case 'state_unknown':
      return 'state_unknown';
    case 'state_expired':
      return 'state_expired';
    case 'authorization_denied':
      return 'authorization_denied';
    case 'id_token_invalid':
    case 'account_mismatch':
    case 'client_mismatch':
    case 'code_rejected':
    case 'code_missing':
    case 'registration_incomplete':
      return 'issuer_invalid';
    case 'retryable':
    case 'begin_again':
    case 'response_malformed':
    case 'configuration':
      return 'issuer_unavailable';
    case 'store_failed':
    case 'store_conflict':
      return 'store_failed';
    case 'sign_in_again':
      return 'reauthorize';
    case 'listener_closed':
    case 'listener_aborted':
      return 'cancelled';
    default:
      return 'sign_in_failed';
  }
}

/**
 * The host-independent ChatGPT account workflow for one connection: begin, complete, active
 * account, renewal, catalog refresh and disconnect, over `@lostgradient/chatgpt-sign-in`. The host
 * injects its store, issuer transport, clock, listener and authority. Authorization is read from
 * the authority at entry and again after every await; nothing about it is held in the instance.
 */
export function createChatgptAccount<Catalog = never>(
  options: ChatgptAccountOptions<Catalog>,
): ChatgptAccount<Catalog> {
  // Snapshot the caller's objects before the first await.
  const scope: AccountScope = {
    owner: options.scope.owner,
    installation: options.scope.installation,
  };
  const { store, authority, listen, notify, fetchCatalog } = options;
  const pointerKey = options.pointerKey ?? 'chatgpt-account';
  const signIn: ChatgptSignIn = createChatgptSignIn({
    store,
    fetch: options.fetch,
    applicationName: options.applicationName,
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.wait === undefined ? {} : { wait: options.wait }),
    ...(options.renewalWindowMilliseconds === undefined
      ? {}
      : { renewalWindowMilliseconds: options.renewalWindowMilliseconds }),
    ...(options.attemptLifetimeMilliseconds === undefined
      ? {}
      : { attemptLifetimeMilliseconds: options.attemptLifetimeMilliseconds }),
    ...(options.onDiagnostic === undefined ? {} : { onDiagnostic: options.onDiagnostic }),
  });

  let attempt: Attempt | undefined;
  let closed = false;
  const running = new Set<Promise<unknown>>();
  let queue: Promise<unknown> = Promise.resolve();

  function inOrder<T>(operation: () => Promise<T>): Promise<T> {
    const next = queue.then(operation, operation);
    queue = next.catch(() => undefined);
    return next;
  }

  function emit(transition: AccountTransition): void {
    try {
      notify?.(transition);
    } catch {
      // A host's hook must not break the workflow.
    }
  }

  /** Reads the authority afresh and refuses unless it admits this scope. */
  async function admitted(allowRevoked = false): Promise<AccountAuthoritySnapshot> {
    let raw: unknown;
    try {
      raw = await authority();
    } catch {
      throw new ChatgptAccountError('authority_unavailable', true);
    }
    const parsed = parseAccountAuthority(raw);
    if (!parsed.ok) throw new ChatgptAccountError('authority_malformed');
    const snapshot = parsed.value;
    if (snapshot.owner !== scope.owner || snapshot.installation !== scope.installation)
      throw new ChatgptAccountError('owner_mismatch');
    if (!snapshot.deploymentAvailable) throw new ChatgptAccountError('ineligible');
    if (snapshot.revoked && !allowRevoked) throw new ChatgptAccountError('revoked');
    return snapshot;
  }

  async function readPointer(): Promise<
    { pointer: ParsedAccountPointer; revision: string } | undefined
  > {
    let stored;
    try {
      stored = await store.read(pointerKey);
    } catch {
      throw new ChatgptAccountError('store_failed', true);
    }
    return stored === undefined
      ? undefined
      : { pointer: parseAccountPointer(stored.value), revision: stored.revision };
  }

  /** The pointer an operation targeted: the revision it read and the account that revision names. */
  interface PointerBase {
    readonly revision: string | undefined;
    readonly clientId: string | undefined;
  }

  async function pointerBase(): Promise<PointerBase> {
    const stored = await readPointer();
    return {
      revision: stored?.revision,
      clientId: stored?.pointer.ok === true ? stored.pointer.clientId : undefined,
    };
  }

  /**
   * Saves the pointer against the revision the operation targeted and returns the new revision. A
   * conflict re-reads the pointer: another write to the same account is adopted, but a
   * replacement by another account is refused unless this write installs an account (`installs`,
   * a completed sign-in), so a stale operation never overwrites a newer account.
   */
  async function writePointer(
    clientId: string,
    signedOut: boolean,
    base: PointerBase,
    installs = false,
  ): Promise<string> {
    let expected = base;
    for (let round = 0; round < pointerRetries; round += 1) {
      let written;
      try {
        written = await store.write(
          pointerKey,
          { version: 1, clientId, ...(signedOut ? { signedOut: true } : {}) },
          expected.revision,
        );
      } catch {
        throw new ChatgptAccountError('store_failed', true);
      }
      if (written.ok) return written.revision;
      const current = await pointerBase();
      if (!installs && current.clientId !== expected.clientId)
        throw new ChatgptAccountError('account_changed');
      expected = current;
    }
    throw new ChatgptAccountError('store_failed', true);
  }

  /**
   * The signed-in account right now. The authority is read again after the pointer, so the answer
   * is the authority's at the point of use, not before the storage read.
   */
  async function requireActive(): Promise<Active> {
    const first = await admitted();
    const stored = await readPointer();
    const second = await admitted();
    if (second.epoch !== first.epoch) throw new ChatgptAccountError('epoch_changed');
    if (stored === undefined || !stored.pointer.ok) throw new ChatgptAccountError('not_signed_in');
    if (stored.pointer.signedOut) throw new ChatgptAccountError('signed_out');
    return { epoch: second.epoch, clientId: stored.pointer.clientId };
  }

  async function discard(target: Attempt): Promise<void> {
    target.cancelled = true;
    target.controller.abort();
    await target.listener.close().catch(() => undefined);
    // The verifier dies with the attempt: nothing later can complete this state.
    await store.takePending(target.state).catch(() => undefined);
    if (attempt === target) attempt = undefined;
  }

  async function settle(target: Attempt): Promise<AccountSignInOutcome> {
    let epoch: string | undefined = target.epoch;
    const refuse = (reason: AccountRefusalReason): AccountSignInOutcome => {
      if (reason === 'cancelled') emit({ kind: 'cancelled', epoch });
      else emit({ kind: 'refused', reason, epoch });
      return { status: 'refused', reason };
    };
    try {
      let query: URLSearchParams | string;
      try {
        query = await target.listener.callback;
      } catch {
        return refuse('cancelled');
      }
      // Every way an attempt ends (cancel, supersede, close, sign-out) goes through `discard`.
      if (target.cancelled) return refuse('cancelled');
      // One snapshot, taken before the first await: the state check and the completion read the
      // same values even if the listener's object changes afterwards.
      const parameters = new URLSearchParams(typeof query === 'string' ? query : query.toString());
      if (parameters.get('state') !== target.state) {
        return refuse('state_unknown');
      }
      target.completing = true;
      const matches = (snapshot: AccountAuthoritySnapshot): boolean =>
        snapshot.epoch === target.epoch;
      let first: AccountAuthoritySnapshot;
      try {
        first = await admitted();
      } catch (error) {
        await store.takePending(target.state).catch(() => undefined);
        return refuse(reasonOf(error));
      }
      epoch = first.epoch;
      if (!matches(first)) {
        await store.takePending(target.state).catch(() => undefined);
        return refuse('epoch_changed');
      }
      let clientId: string;
      try {
        const session = await signIn.complete(parameters);
        clientId = session.clientId;
      } catch (error) {
        return refuse(reasonOf(error));
      }
      // The package saved a credential before handing control back: take it back unless the host
      // still admits exactly this attempt.
      const undo = async (reason: AccountRefusalReason): Promise<AccountSignInOutcome> => {
        await signIn.signOut(clientId).catch(() => undefined);
        return refuse(reason);
      };
      try {
        const second = await admitted();
        epoch = second.epoch;
        if (!matches(second)) return await undo('epoch_changed');
      } catch (error) {
        return await undo(reasonOf(error));
      }
      let installed: PointerBase;
      try {
        const written = await writePointer(clientId, false, await pointerBase(), true);
        installed = { revision: written, clientId };
      } catch (error) {
        return await undo(reasonOf(error));
      }
      // Rolling back only ever replaces the pointer this sign-in installed, never a newer one.
      const rollback = () => writePointer(clientId, true, installed).catch(() => undefined);
      try {
        const third = await admitted();
        epoch = third.epoch;
        if (!matches(third)) {
          await rollback();
          return await undo('epoch_changed');
        }
      } catch (error) {
        await rollback();
        return await undo(reasonOf(error));
      }
      emit({ kind: 'signed-in', epoch: target.epoch });
      return { status: 'completed' };
    } finally {
      await discard(target);
    }
  }

  async function start(): Promise<BegunAccountSignIn> {
    if (closed) throw new ChatgptAccountError('closed');
    const before = await admitted();
    if (attempt?.completing === true) await attempt.completion;
    else if (attempt !== undefined) await discard(attempt);
    const controller = new AbortController();
    const listener = await listen({ signal: controller.signal });
    try {
      const stored = await readPointer();
      const clientId = stored?.pointer.ok === true ? stored.pointer.clientId : undefined;
      const open = (id: string | undefined) =>
        signIn.begin({
          redirectPort: listener.port,
          ...(id === undefined ? {} : { clientId: id }),
        });
      let begun: Awaited<ReturnType<ChatgptSignIn['begin']>>;
      try {
        begun = await open(clientId);
      } catch (error) {
        // A pointer whose record is gone starts a new registration instead.
        if (
          clientId === undefined ||
          !(error instanceof ChatgptSignInError) ||
          error.code !== 'account_unknown'
        )
          throw error;
        begun = await open(undefined);
      }
      let after: AccountAuthoritySnapshot | undefined;
      let failure: unknown;
      try {
        after = await admitted();
      } catch (error) {
        failure = error;
      }
      if (after === undefined || after.epoch !== before.epoch) {
        await store.takePending(begun.attempt.state).catch(() => undefined);
        throw failure ?? new ChatgptAccountError('epoch_changed');
      }
      listener.expectState(begun.attempt.state);
      const created: Attempt = {
        id: crypto.randomUUID(),
        state: begun.attempt.state,
        epoch: before.epoch,
        listener,
        controller,
        cancelled: false,
        completing: false,
        completion: Promise.resolve({ status: 'refused', reason: 'cancelled' }),
      };
      if (closed) {
        await store.takePending(created.state).catch(() => undefined);
        throw new ChatgptAccountError('closed');
      }
      attempt = created;
      created.completion = settle(created);
      running.add(created.completion);
      void created.completion.finally(() => running.delete(created.completion));
      return {
        attemptId: created.id,
        authorizationUrl: begun.authorizationUrl.toString(),
        completion: created.completion,
      };
    } catch (error) {
      controller.abort();
      await listener.close().catch(() => undefined);
      throw error instanceof ChatgptAccountError || error instanceof ChatgptSignInError
        ? new ChatgptAccountError(reasonOf(error), error.retryable)
        : new ChatgptAccountError('sign_in_failed');
    }
  }

  /** A renewal, which `close` waits out: it may be sending a token and saving what comes back. */
  function renew(): Promise<{ token: string; active: Active }> {
    const renewing = renewNow();
    const over = renewing.then(
      () => undefined,
      () => undefined,
    );
    running.add(over);
    void over.finally(() => running.delete(over));
    return renewing;
  }

  async function renewNow(): Promise<{ token: string; active: Active }> {
    if (closed) throw new ChatgptAccountError('closed');
    const before = await requireActive();
    let token;
    try {
      token = await signIn.getAccessToken(before.clientId);
    } catch (error) {
      const reason = reasonOf(error);
      if (reason === 'reauthorize') emit({ kind: 'reauthorize', epoch: before.epoch });
      throw new ChatgptAccountError(reason, error instanceof ChatgptSignInError && error.retryable);
    }
    // The reply is only good if the host still admits the same account it asked for.
    let after: Active;
    try {
      after = await requireActive();
    } catch (error) {
      throw new ChatgptAccountError(
        reasonOf(error),
        error instanceof ChatgptAccountError && error.retryable,
      );
    }
    if (after.epoch !== before.epoch || after.clientId !== before.clientId)
      throw new ChatgptAccountError('epoch_changed');
    if (token.planUse !== 'granted') throw new ChatgptAccountError('plan_not_granted');
    return { token: token.accessToken, active: after };
  }

  async function readView(pending: boolean): Promise<AccountView> {
    let stored;
    try {
      stored = await readPointer();
    } catch {
      return { state: 'unavailable', reason: 'store_failed', pending };
    }
    if (stored === undefined || !stored.pointer.ok) return { state: 'none', pending };
    if (stored.pointer.signedOut) return { state: 'signed-out', pending };
    let session;
    try {
      session = await signIn.getSession(stored.pointer.clientId);
    } catch {
      return { state: 'reauthorize', pending };
    }
    if (session === undefined) return { state: 'none', pending };
    const email = session.email === undefined ? {} : { email: session.email };
    if (!session.signedIn) return { state: 'reauthorize', ...email, pending };
    if (session.planUse !== 'granted') return { state: 'plan-not-granted', ...email, pending };
    return { state: 'signed-in', ...email, accountId: session.subject, pending };
  }

  return {
    begin: () =>
      inOrder(start).catch((error: unknown) => {
        const refusal =
          error instanceof ChatgptAccountError ? error : new ChatgptAccountError('sign_in_failed');
        emit({ kind: 'refused', reason: refusal.reason, epoch: undefined });
        throw refusal;
      }),
    async cancel(attemptId) {
      const waiting = attempt;
      if (waiting === undefined || waiting.id !== attemptId || waiting.completing) return;
      await discard(waiting);
    },
    async active() {
      const pending = attempt !== undefined;
      let first: AccountAuthoritySnapshot;
      try {
        first = await admitted();
      } catch (error) {
        return { state: 'unavailable', reason: reasonOf(error), pending: false };
      }
      const view = await readView(pending);
      // The saved account is exposed only if the host still admits it after the storage reads.
      try {
        const second = await admitted();
        if (second.epoch !== first.epoch)
          return { state: 'unavailable', reason: 'epoch_changed', pending: false };
      } catch (error) {
        return { state: 'unavailable', reason: reasonOf(error), pending: false };
      }
      return view;
    },
    async accessToken() {
      const renewed = await renew();
      return renewed.token;
    },
    async refreshCatalog() {
      if (fetchCatalog === undefined) return { ok: false, reason: 'catalog_failed' };
      try {
        const { token, active } = await renew();
        const controller = new AbortController();
        const catalog = await fetchCatalog(token, controller.signal);
        const after = await requireActive();
        if (after.epoch !== active.epoch || after.clientId !== active.clientId)
          return { ok: false, reason: 'epoch_changed' };
        return { ok: true, catalog };
      } catch (error) {
        return {
          ok: false,
          reason: error instanceof ChatgptAccountError ? error.reason : 'catalog_failed',
        };
      }
    },
    signOut() {
      return inOrder(async () => {
        if (closed) throw new ChatgptAccountError('closed');
        const snapshot = await admitted(true);
        const waiting = attempt;
        if (waiting?.completing === true) await waiting.completion;
        else if (waiting !== undefined) await discard(waiting);
        const stored = await readPointer();
        if (stored === undefined || !stored.pointer.ok) {
          emit({ kind: 'signed-out', epoch: snapshot.epoch });
          return { revocation: 'already_invalid', clearedLocally: true };
        }
        const { clientId } = stored.pointer;
        // Fence first: from here a late renewal or catalog reply finds the account signed out. The
        // write targets the pointer read above, so a newer account installed meanwhile is refused.
        const fenced: PointerBase = {
          revision: await writePointer(clientId, true, { revision: stored.revision, clientId }),
          clientId,
        };
        const restore = () => writePointer(clientId, false, fenced).catch(() => undefined);
        let result: SignOutResult;
        try {
          result = await signIn.signOut(clientId);
        } catch (error) {
          if (!(error instanceof ChatgptSignInError) || error.code !== 'account_unknown') {
            await restore();
            throw new ChatgptAccountError(reasonOf(error), true);
          }
          result = { revocation: 'already_invalid', clearedLocally: true };
        }
        if (!result.clearedLocally) {
          await restore();
          return result;
        }
        emit({ kind: 'signed-out', epoch: snapshot.epoch });
        return result;
      });
    },
    settleRevocations: () => signIn.settleRevocations(),
    async idle() {
      while (running.size > 0) await Promise.all(running);
    },
    async close() {
      closed = true;
      await queue;
      if (attempt !== undefined && !attempt.completing) await discard(attempt);
      while (running.size > 0) await Promise.all(running);
    },
  };
}
