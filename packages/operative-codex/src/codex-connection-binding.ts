import {
  CodexHostUnavailableError,
  CodexStartError,
  type CodexActiveTurns,
  type CodexAppServerClient,
  type CodexBilling,
  type CodexConnectRequest,
  type CodexLifecycleClient,
  type CodexTurn,
  type CodexTurnParameters,
  type RequestOptions,
  type ThreadStartParams,
} from '@lostgradient/codex-app-server';
import {
  parseModelConnection,
  type AdmissionReason,
  type AdmissionRequest,
  type DispatchResult,
  type ModelConnection,
  type ProviderAdmission,
  type ProviderFailureCode,
} from '@lostgradient/model-connections';

import type { CodexApprovalRouter } from './codex-approval-router.ts';

/** What a request to the daemon may carry: the caller's way to stop waiting. */
type BoundCodexRequestOptions = RequestOptions;

/** A turn the runtime can follow, steer and stop: the part of `CodexTurn` a run reads. */
export type BoundCodexTurn = Pick<
  CodexTurn,
  'id' | 'threadId' | 'result' | 'steer' | 'interrupt' | typeof Symbol.asyncIterator
>;

/** A thread the runtime opened for one run. */
export interface BoundCodexThread {
  /** The thread's identifier. */
  readonly id: string;
  /** Starts one turn on the thread. */
  startTurn(
    input: string,
    parameters?: CodexTurnParameters,
    options?: BoundCodexRequestOptions,
  ): Promise<BoundCodexTurn>;
}

/** What a run needs of one Codex client: `CodexAppServerClient` fits. */
export interface BoundCodexClient extends CodexLifecycleClient {
  /** The billing source the host chose for this client, when it says. A different one is refused. */
  readonly billing?: CodexBilling;
  /** As `CodexClientPort.close`: `deadline` ends the wait for a turn still being created. */
  close(options?: { readonly deadline?: Promise<unknown> }): Promise<void>;
  /** Opens a new thread. */
  startThread(
    parameters: ThreadStartParams,
    options?: BoundCodexRequestOptions,
  ): Promise<BoundCodexThread>;
  /** Reopens a saved thread. */
  resumeThread(
    threadId: string,
    parameters: ThreadStartParams,
    options?: BoundCodexRequestOptions,
  ): Promise<BoundCodexThread>;
  /** Copies a thread up to the turn named by `lastTurnId`. */
  forkThread(
    threadId: string,
    parameters?: Parameters<CodexAppServerClient['forkThread']>[1],
    options?: BoundCodexRequestOptions,
  ): Promise<{ readonly id: string }>;
  /** Rejoins a turn still running on the daemon, or `undefined` when it has none. */
  resumeActiveTurn(
    threadId: string,
    turnId: string,
    options?: BoundCodexRequestOptions,
  ): Promise<BoundCodexTurn | undefined>;
}

/**
 * The host's Codex runtime, injected: its lifecycle (which owns the Codex home and refuses an
 * account or billing change), its turn registry and the router its clients' approvals go through.
 * A `CodexHostLifecycle` and a `CodexActiveTurns` from `@lostgradient/codex-app-server` fit.
 */
export interface CodexRuntime {
  /** Connects one client, refusing an account or billing source that changed. */
  readonly lifecycle: { connect(request?: CodexConnectRequest): Promise<BoundCodexClient> };
  /** Follows each turn until it ends, and rejoins one whose client went away. */
  readonly turns: Pick<CodexActiveTurns, 'track' | 'recover'>;
  /** Routes each approval to the run that owns its thread and turn. */
  readonly approvals: CodexApprovalRouter;
}

/** Why a run did not start or could not go on. A code only: never a message from a provider. */
export type CodexRefusalReason =
  | AdmissionReason
  | CodexHostUnavailableError['reason']
  | 'epoch-changed'
  | 'billing-mismatch'
  | 'runtime-unavailable'
  | 'thread-busy';

/** What the host's own records say about the connection a run started under. */
export interface CodexConnectionBindingOptions {
  /** The host's admission, which judges the connection before every turn and records failures. */
  readonly admission: ProviderAdmission;
  /** The descriptor the run was authorized under, with the revision it carries. Copied at once. */
  readonly connection: ModelConnection;
  /** The admission claim, including the selection the person made. Copied at once. */
  readonly request: AdmissionRequest;
  /**
   * The account label the Codex runtime's `identify()` reports for this connection. It is the same
   * non-secret label the host records as `AdmissionSnapshot.accountId`; the lifecycle refuses a
   * daemon whose identity names another account before it connects anything.
   */
  readonly account: string;
  /** The host's Codex runtime. */
  readonly runtime: CodexRuntime;
  /**
   * The host's authorization epoch for this principal, workspace and connection: it advances on
   * every sign-out, sign-in, revoke, replace and disconnect. The binding reads it once, when it is
   * created and so authorized, and refuses every later check, turn, approval answer and reconnect
   * once the host reports another, even before its first send: it keeps no counter of its own. An
   * epoch that cannot be read at creation leaves every check refused as `authority-unavailable`.
   */
  readonly readEpoch: () => Promise<string | number>;
}

type CodexAuthorization =
  { readonly ok: true } | { readonly ok: false; readonly reason: CodexRefusalReason };

export interface CodexLease {
  readonly client: BoundCodexClient;
  /**
   * Closes the client, once. A client that already ended by itself is not closed again. Safe to
   * call again.
   */
  release(): Promise<void>;
  /** Whether this run asked for the client to be released. */
  readonly released: boolean;
}

type CodexLeaseResult =
  | { readonly ok: true; readonly lease: CodexLease }
  | {
      readonly ok: false;
      readonly reason: CodexRefusalReason;
      /** Why Codex could not start: its message tells a person what to do and holds no secret. */
      readonly startFailure?: CodexStartError;
    };

type CodexDispatchResult<Value> =
  | { readonly ok: true; readonly value: Value }
  | {
      readonly ok: false;
      readonly reason: CodexRefusalReason;
      readonly failure?: ProviderFailureCode;
    };

/**
 * One connection revision, bound to one account and billing source. Every method asks the host
 * again: nothing it learned earlier is trusted after an `await`.
 */
export interface CodexConnectionBinding {
  readonly connectionId: string;
  readonly revision: number;
  readonly account: string;
  readonly billedTo: CodexBilling;
  readonly runtime: CodexRuntime;
  /**
   * Reads the host's authorization now, against the epoch this binding was authorized under: the
   * first check binds it, and no run re-baselines it.
   */
  check(): Promise<CodexAuthorization>;
  /**
   * Connects one client through the lifecycle, for exactly this account and billing source. A
   * lifecycle that now reports another account or billing source refuses, and nothing connects.
   */
  lease(options?: { readonly reattach?: boolean }): Promise<CodexLeaseResult>;
  /**
   * Admits the connection and runs `run` once with it. A thrown failure is recorded by the host
   * (through the admission's failure port) as a stable code, never a message. `run` must return
   * for a cancellation: a throw spends the host's selection.
   */
  dispatch<Value>(run: () => Promise<Value>): Promise<CodexDispatchResult<Value>>;
}

const workloads: readonly string[] = ['interactive', 'unattended'];
const environments: readonly string[] = ['user-installation', 'customer-worker', 'saas'];

function ownText(source: object, field: string): string {
  const value = Object.hasOwn(source, field) ? Reflect.get(source, field) : undefined;
  if (typeof value !== 'string' || value === '') {
    throw new TypeError(`The Codex connection request needs a "${field}".`);
  }
  return value;
}

/** Copies a claim before the first await, reading own properties only and checking each. */
function snapshotRequest(input: unknown): AdmissionRequest {
  if (typeof input !== 'object' || input === null) {
    throw new TypeError('The Codex connection request must be an object.');
  }
  const workload = ownText(input, 'workload');
  const environment = ownText(input, 'environment');
  if (!workloads.includes(workload) || !environments.includes(environment)) {
    throw new TypeError('The Codex connection request names an unknown workload or environment.');
  }
  return Object.freeze({
    principal: ownText(input, 'principal'),
    workspace: ownText(input, 'workspace'),
    operation: ownText(input, 'operation'),
    deployment: ownText(input, 'deployment'),
    workload: workload as AdmissionRequest['workload'],
    environment: environment as AdmissionRequest['environment'],
    mode: ownText(input, 'mode') as AdmissionRequest['mode'],
    billing: ownText(input, 'billing') as AdmissionRequest['billing'],
    selectionId: ownText(input, 'selectionId'),
  });
}

/** The Codex credential kind a connection's mode and billing select, or `undefined` for none. */
function billedToOf(connection: ModelConnection): CodexBilling | undefined {
  if (connection.runtime === 'hosted' || connection.purpose !== 'agent-harness') return undefined;
  if (connection.auth === 'plan' && connection.billing === 'plan') return 'plan-token';
  if (connection.auth === 'api-key' && connection.billing === 'api-key') return 'api-key';
  return undefined;
}

function unavailableReason(error: unknown): CodexRefusalReason {
  return error instanceof CodexHostUnavailableError ? error.reason : 'runtime-unavailable';
}

/**
 * Binds a Codex run to the connection revision the host authorized. The descriptor and the claim
 * are copied once, here, and every later check admits that same claim again: a replaced connection
 * is refused as a stale revision, never followed to its replacement. Throws a `TypeError` naming a
 * field (never a value) for a descriptor or claim that is malformed, contradicts itself, or selects
 * a mode Codex cannot run: only a plan token or an API key, on a runtime the host owns, for an
 * `agent-harness` purpose.
 */
export function createCodexConnectionBinding(
  options: CodexConnectionBindingOptions,
): CodexConnectionBinding {
  const { admission, runtime, readEpoch } = options;
  const parsed = parseModelConnection(options.connection);
  if (!parsed.ok) {
    throw new TypeError(
      `The Codex connection is malformed: ${parsed.issues.map((issue) => `${issue.code} ${issue.path}`).join(', ')}.`,
    );
  }
  const connection: ModelConnection = Object.freeze({ ...parsed.value });
  const request = snapshotRequest(options.request);
  const account = options.account;
  if (typeof account !== 'string' || account === '') {
    throw new TypeError('The Codex connection binding needs an account label.');
  }
  if (request.mode !== connection.auth || request.billing !== connection.billing) {
    throw new TypeError('The Codex connection request contradicts the connection it names.');
  }
  const billedTo = billedToOf(connection);
  if (billedTo === undefined) {
    throw new TypeError(
      'The Codex connection must be an agent-harness plan or API-key connection on a runtime the host owns.',
    );
  }

  if (typeof readEpoch !== 'function') {
    throw new TypeError('The Codex connection binding needs a "readEpoch" function.');
  }

  // The epoch the binding was authorized under: read once, here, when the binding is created, and
  // shared by every run. Nothing reads it again as a baseline, so a change between creating the
  // binding and its first send is refused. A read that fails here fails every check closed: the
  // binding was never authorized, and the host creates another.
  const authorizedEpoch: Promise<string | number> = (async () => readEpoch())();
  authorizedEpoch.catch(() => undefined);

  return {
    connectionId: connection.id,
    revision: connection.revision,
    account,
    billedTo,
    runtime,
    async check() {
      try {
        const expected = await authorizedEpoch;
        if ((await readEpoch()) !== expected) return { ok: false, reason: 'epoch-changed' };
        const admitted = await admission.admit(connection, request);
        if (!admitted.ok) return { ok: false, reason: admitted.record.reason as AdmissionReason };
        const { handle } = admitted;
        // The handle is never revealed: Codex reads its own credential from the host.
        if (
          handle.connectionId !== connection.id ||
          handle.mode !== connection.auth ||
          handle.billing !== connection.billing ||
          handle.purpose !== connection.purpose
        ) {
          return { ok: false, reason: 'claim-mismatch' };
        }
        // The epoch is read again once admission is done, so a change during it is not missed.
        if ((await readEpoch()) !== expected) return { ok: false, reason: 'epoch-changed' };
      } catch {
        return { ok: false, reason: 'authority-unavailable' };
      }
      return { ok: true };
    },
    async lease(leaseOptions) {
      let client: BoundCodexClient;
      try {
        client = await runtime.lifecycle.connect({
          billedTo,
          account,
          ...(leaseOptions?.reattach === true ? { reattach: true } : {}),
        });
      } catch (error) {
        return {
          ok: false,
          reason: unavailableReason(error),
          ...(error instanceof CodexStartError ? { startFailure: error } : {}),
        };
      }
      let closing: Promise<void> | undefined;
      let asked = false;
      // A client that ended by itself (its process exited, or the host's lifecycle closed it) is
      // already released: closing it again would count a second release.
      const ended = (): void => void (closing ??= Promise.resolve());
      void client.closed.then(ended, ended);
      const release = (): Promise<void> => {
        asked = true;
        return (closing ??= client.close().catch(() => undefined));
      };
      if (client.billing !== undefined && client.billing !== billedTo) {
        await release();
        return { ok: false, reason: 'billing-mismatch' };
      }
      return {
        ok: true,
        lease: {
          client,
          release,
          get released() {
            return asked;
          },
        },
      };
    },
    async dispatch<Value>(run: () => Promise<Value>): Promise<CodexDispatchResult<Value>> {
      let dispatched: DispatchResult<Value>;
      try {
        // The epoch is read immediately before admission judges the call.
        if ((await readEpoch()) !== (await authorizedEpoch)) {
          return { ok: false, reason: 'epoch-changed' };
        }
        dispatched = await admission.dispatch(connection, request, async () => run());
      } catch {
        return { ok: false, reason: 'authority-unavailable' };
      }
      if (dispatched.ok) return { ok: true, value: dispatched.value };
      const { record } = dispatched;
      return record.outcome === 'failed' && record.failure !== undefined
        ? { ok: false, reason: 'runtime-unavailable', failure: record.failure }
        : { ok: false, reason: record.reason as AdmissionReason };
    },
  };
}
