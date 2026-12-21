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
      if (disconnecting > 0) {
        return Promise.reject(
          new CodexHostUnavailableError('disconnecting', 'Codex is disconnecting.'),
        );
      }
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
  readonly requestId: ApprovalContext['requestId'];
  scope: symbol;
  readonly decision: Promise<unknown>;
}

export function createCodexActiveTurns(): CodexActiveTurns {
  const records = new Set<TurnRecord>();
  const approvals = new Map<string, ApprovalEntry>();

  function follow(record: TurnRecord, turn: TrackableTurn): void {
    turn.result.then(
      (result) => {
        if (record.state === 'settled') return;
        record.state = 'settled';
        records.delete(record);
        record.settle({ kind: 'finished', result });
      },
      () => {
        // The client went away. Only a recovery, or abandoning, ends the turn.
        if (record.state === 'running') record.state = 'lost';
      },
    );
  }

  function end(record: TurnRecord, outcome: CodexTurnOutcome): void {
    if (record.state === 'settled') return;
    record.state = 'settled';
    records.delete(record);
    for (const [key, entry] of approvals) {
      if (entry.threadId === record.threadId) approvals.delete(key);
    }
    record.settle(outcome);
  }

  return {
    track(turn) {
      const threadId = turn.threadId;
      const turnId = turn.id;
      const { promise, resolve } = Promise.withResolvers<CodexTurnOutcome>();
      const record: TurnRecord = { threadId, turnId, state: 'running', settle: resolve };
      records.add(record);
      follow(record, turn);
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
            end(record, {
              kind: 'ended',
              reason: 'not-resumable',
              ...(failure === undefined ? {} : { cause: failure }),
            });
            return;
          }
          record.state = 'running';
          follow(record, resumed);
        }),
      );
    },
    abandon(reason = 'abandoned') {
      for (const record of [...records]) end(record, { kind: 'ended', reason });
      approvals.clear();
    },
    approvals(handlers) {
      const scope = Symbol('codex-connection');
      const hold = (
        handler: ((params: never, context: ApprovalContext) => unknown) | undefined,
      ): ((params: never, context: ApprovalContext) => Promise<unknown>) | undefined => {
        if (handler === undefined) return undefined;
        return async (params, context) => {
          const threadId = (params as { threadId?: unknown }).threadId;
          if (typeof threadId !== 'string' || threadId === '') return 'decline';
          const key = JSON.stringify([threadId, context.requestId]);
          const existing = approvals.get(key);
          if (existing !== undefined) {
            existing.scope = scope;
            return existing.decision;
          }
          const entry: ApprovalEntry = {
            threadId,
            requestId: context.requestId,
            scope,
            decision: new Promise((resolve) => resolve(handler(params, context))),
          };
          approvals.set(key, entry);
          entry.decision.catch(() => {
            if (approvals.get(key) === entry) approvals.delete(key);
          });
          return entry.decision;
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
      const commandExecution = hold(handlers.commandExecution as never);
      const fileChange = hold(handlers.fileChange as never);
      if (commandExecution !== undefined) {
        wrapped.commandExecution = commandExecution as NonNullable<
          CodexApprovalHandlers['commandExecution']
        >;
      }
      if (fileChange !== undefined) {
        wrapped.fileChange = fileChange as NonNullable<CodexApprovalHandlers['fileChange']>;
      }
      return wrapped;
    },
    pendingApprovals(threadId) {
      return [...approvals.values()]
        .filter((entry) => entry.threadId === threadId)
        .map(({ requestId }) => ({ threadId, requestId }));
    },
  };
}
