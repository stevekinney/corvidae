import type { ApprovalContext, CodexApprovalHandlers } from './approvals.ts';
import { CodexHostUnavailableError } from './errors.ts';
import type { CodexBilling, CodexCatalogIdentity } from './host-catalog.ts';
import { PINNED_CODEX_VERSION } from './version.ts';

/** How a connection relates to the daemon in its home. */
export type CodexConnectMode = 'start' | 'reuse' | 'reattach';

/** The part of a client the lifecycle needs. */
export interface CodexLifecycleClient {
  readonly closed: Promise<unknown>;
  close(): Promise<void>;
}

export interface CodexHostLifecycleOptions<Client extends CodexLifecycleClient> {
  /** The identity as it is right now. Asked again for every connection. */
  readonly identify: () => Promise<CodexCatalogIdentity>;
  /** Starts or rejoins a client. Called only after the identity checks pass, so a refusal spawns nothing. */
  readonly connect: (
    mode: CodexConnectMode,
    identity: { readonly billing: CodexBilling; readonly executableVersion: string },
  ) => Promise<Client>;
  /** Turns the lifecycle ends, once, when it disconnects. */
  readonly turns?: CodexActiveTurns;
  readonly release?: string;
}

export interface CodexConnectRequest {
  /** The billing mode the caller started its work under; a different one now is refused. */
  readonly billedTo?: CodexBilling;
  /** The account the caller started under; a different one now is refused. */
  readonly account?: string;
  /** Rejoin the daemon's existing server instead of starting or reusing one. */
  readonly reattach?: boolean;
}

export interface CodexHostLifecycle<Client extends CodexLifecycleClient> {
  /**
   * Connects one client. Connections run one at a time, in call order, so the first starts the
   * daemon and the ones that overlap it reuse it. A wrong release, a missing billing mode, or an
   * account or billing mode that differs from `request` rejects with `CodexHostUnavailableError`
   * before `connect` runs; so does a call made while a disconnect is pending.
   */
  connect(request?: CodexConnectRequest): Promise<Client>;
  /**
   * Stops new connections, waits for the ones under way, closes every live client (their turns end
   * with the client's closed error), runs `stop`, and then ends every tracked turn that is still open.
   */
  disconnect<Result>(stop: () => Promise<Result>): Promise<Result>;
  /** Clients that are connected and not yet closed. */
  readonly liveConnections: number;
}

export function createCodexHostLifecycle<Client extends CodexLifecycleClient>(
  options: CodexHostLifecycleOptions<Client>,
): CodexHostLifecycle<Client> {
  const { identify, connect, turns } = options;
  const release = options.release ?? PINNED_CODEX_VERSION;
  const live = new Set<Client>();
  let queue: Promise<unknown> = Promise.resolve();
  let disconnecting = 0;

  function enqueue<Result>(work: () => Promise<Result>): Promise<Result> {
    const run = queue.then(work);
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  return {
    get liveConnections() {
      return live.size;
    },
    connect(request = {}) {
      const { billedTo, account, reattach = false } = request;
      return enqueue(async () => {
        if (disconnecting > 0) {
          throw new CodexHostUnavailableError('disconnecting', 'Codex is disconnecting.');
        }
        const current = await identify();
        if (current.executableVersion === undefined) {
          throw new CodexHostUnavailableError('executable-missing', 'Codex is not installed.');
        }
        if (current.executableVersion !== release) {
          throw new CodexHostUnavailableError(
            'version-mismatch',
            'The installed Codex is not the pinned release.',
          );
        }
        if (current.billing === undefined) {
          throw new CodexHostUnavailableError('unavailable', 'Add a Codex credential first.');
        }
        if (
          (billedTo !== undefined && billedTo !== current.billing) ||
          (account !== undefined && account !== current.account)
        ) {
          throw new CodexHostUnavailableError(
            'identity-changed',
            'The Codex credential changed. Reload Codex models before continuing.',
          );
        }
        const mode: CodexConnectMode = reattach ? 'reattach' : live.size === 0 ? 'start' : 'reuse';
        const client = await connect(mode, {
          billing: current.billing,
          executableVersion: current.executableVersion,
        });
        live.add(client);
        void client.closed.then(
          () => live.delete(client),
          () => live.delete(client),
        );
        return client;
      });
    },
    async disconnect(stop) {
      disconnecting += 1;
      try {
        await queue;
        const clients = [...live];
        await Promise.allSettled(clients.map((client) => client.close()));
        return await stop();
      } finally {
        turns?.abandon('disconnected');
        disconnecting -= 1;
      }
    },
  };
}

/** A turn the registry can follow: the part of `CodexTurn` it reads. */
export interface TrackableTurn {
  readonly id: string;
  readonly threadId: string;
  readonly result: Promise<unknown>;
}

export type CodexTurnOutcome =
  | { readonly kind: 'finished'; readonly result: unknown }
  | {
      readonly kind: 'ended';
      readonly reason: 'abandoned' | 'disconnected' | 'not-resumable';
      readonly cause?: unknown;
    };

export interface TrackedTurn {
  readonly threadId: string;
  readonly turnId: string;
  /** Settles exactly once. While the turn's client is gone and a recovery may still follow, it stays pending. */
  readonly settled: Promise<CodexTurnOutcome>;
}

export interface PendingApproval {
  readonly threadId: string;
  readonly requestId: ApprovalContext['requestId'];
}

export interface CodexActiveTurns {
  /** Follows a running turn until it finishes or is ended. */
  track(turn: TrackableTurn): TrackedTurn;
  /** The turns not yet settled, optionally for one thread. */
  active(threadId?: string): readonly { readonly threadId: string; readonly turnId: string }[];
  /**
   * Rejoins every turn that lost its client, on the thread it started on and no other, through
   * `client`. A turn the server no longer has, or that answers as another thread's turn, ends as
   * `not-resumable`.
   */
  recover(client: {
    resumeActiveTurn(threadId: string, turnId: string): Promise<TrackableTurn | undefined>;
  }): Promise<void>;
  /** Ends every turn that has not settled, and forgets its pending approvals. */
  abandon(reason?: 'abandoned' | 'disconnected'): void;
  /**
   * Wraps approval handlers so each request is held under the thread it names. A request the server
   * asks again after a reattach (the same thread and request id) shares the first answer instead
   * of asking the caller twice, and a request that names no thread is declined.
   */
  approvals(handlers: CodexApprovalHandlers): CodexApprovalHandlers;
  /** The approvals waiting on `threadId`. */
  pendingApprovals(threadId: string): readonly PendingApproval[];
}

interface TurnRecord {
  readonly threadId: string;
  readonly turnId: string;
  state: 'running' | 'lost' | 'resuming' | 'settled';
  readonly settle: (outcome: CodexTurnOutcome) => void;
}

interface ApprovalEntry {
  readonly threadId: string;
  readonly turnId: string;
  readonly requestId: ApprovalContext['requestId'];
  scope: symbol;
  readonly decision: Promise<unknown>;
}

/** The fields of an approval request that say which thread, turn and item it is about. */
interface ApprovalSubject {
  readonly threadId: string;
  readonly turnId: string;
  readonly itemId: string;
  readonly approvalId?: string | null;
}

export function createCodexActiveTurns(): CodexActiveTurns {
  const records = new Set<TurnRecord>();
  const approvals = new Map<string, ApprovalEntry>();

  /** Settles `record` once; every later call is ignored. Its turn's held approvals go with it. */
  function settle(record: TurnRecord, outcome: CodexTurnOutcome): void {
    if (record.state === 'settled') return;
    record.state = 'settled';
    records.delete(record);
    for (const [key, entry] of approvals) {
      if (entry.threadId === record.threadId && entry.turnId === record.turnId) {
        approvals.delete(key);
      }
    }
    record.settle(outcome);
  }

  async function follow(record: TurnRecord, turn: TrackableTurn): Promise<void> {
    let result: unknown;
    try {
      result = await turn.result;
    } catch {
      // The client went away. Only a recovery, or abandoning, ends the turn.
      if (record.state === 'running') record.state = 'lost';
      return;
    }
    settle(record, { kind: 'finished', result });
  }

  return {
    track(turn) {
      const threadId = turn.threadId;
      const turnId = turn.id;
      const { promise, resolve } = Promise.withResolvers<CodexTurnOutcome>();
      const record: TurnRecord = { threadId, turnId, state: 'running', settle: resolve };
      records.add(record);
      void follow(record, turn);
      return { threadId, turnId, settled: promise };
    },
    active(threadId) {
      return [...records]
        .filter((record) => threadId === undefined || record.threadId === threadId)
        .map(({ threadId: thread, turnId }) => ({ threadId: thread, turnId }));
    },
    async recover(client) {
      const lost = [...records].filter((record) => record.state === 'lost');
      for (const record of lost) record.state = 'resuming';
      await Promise.all(
        lost.map(async (record) => {
          let resumed: TrackableTurn | undefined;
          let failure: unknown;
          try {
            resumed = await client.resumeActiveTurn(record.threadId, record.turnId);
          } catch (error) {
            failure = error;
          }
          if (record.state !== 'resuming') return;
          if (
            resumed === undefined ||
            resumed.threadId !== record.threadId ||
            resumed.id !== record.turnId
          ) {
            settle(record, {
              kind: 'ended',
              reason: 'not-resumable',
              ...(failure === undefined ? {} : { cause: failure }),
            });
            return;
          }
          record.state = 'running';
          void follow(record, resumed);
        }),
      );
    },
    abandon(reason = 'abandoned') {
      for (const record of records) settle(record, { kind: 'ended', reason });
      approvals.clear();
    },
    approvals(handlers) {
      const scope = Symbol('codex-connection');
      // A request is the same request only on the same thread, turn and item (and approval) with the
      // same id: a new child counts its ids from the start, so an id alone would reuse an old answer.
      const hold = <Params extends ApprovalSubject, Decision extends string | object>(
        method: string,
        handler:
          ((params: Params, context: ApprovalContext) => Decision | Promise<Decision>) | undefined,
      ): ((params: Params, context: ApprovalContext) => Promise<Decision>) | undefined => {
        if (handler === undefined) return undefined;
        return async (params, context) => {
          const { threadId, turnId, itemId, approvalId } = params;
          if (
            typeof threadId !== 'string' ||
            threadId === '' ||
            typeof turnId !== 'string' ||
            typeof itemId !== 'string'
          ) {
            return 'decline' as Decision;
          }
          const key = JSON.stringify([
            method,
            threadId,
            turnId,
            itemId,
            approvalId ?? null,
            context.requestId,
          ]);
          const existing = approvals.get(key);
          if (existing !== undefined) {
            existing.scope = scope;
            return existing.decision as Promise<Decision>;
          }
          const entry: ApprovalEntry = {
            threadId,
            turnId,
            requestId: context.requestId,
            scope,
            decision: new Promise<Decision>((resolve) => {
              resolve(handler(params, context));
            }),
          };
          approvals.set(key, entry);
          entry.decision.catch(() => {
            if (approvals.get(key) === entry) approvals.delete(key);
          });
          return entry.decision as Promise<Decision>;
        };
      };
      const wrapped: {
        -readonly [Key in keyof CodexApprovalHandlers]: CodexApprovalHandlers[Key];
      } = {
        resolved(requestId) {
          for (const [key, entry] of approvals) {
            if (entry.scope === scope && entry.requestId === requestId) approvals.delete(key);
          }
          handlers.resolved?.(requestId);
        },
      };
      const commandExecution = hold('commandExecution', handlers.commandExecution);
      const fileChange = hold('fileChange', handlers.fileChange);
      if (commandExecution !== undefined) wrapped.commandExecution = commandExecution;
      if (fileChange !== undefined) wrapped.fileChange = fileChange;
      return wrapped;
    },
    pendingApprovals(threadId) {
      return [...approvals.values()]
        .filter((entry) => entry.threadId === threadId)
        .map(({ requestId }) => ({ threadId, requestId }));
    },
  };
}
