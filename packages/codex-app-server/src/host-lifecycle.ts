import { realpathSync } from 'node:fs';
import { basename, dirname, resolve as resolvePath } from 'node:path';

import type { ApprovalContext, CodexApprovalHandlers } from './approvals.ts';
import { CodexHostUnavailableError } from './errors.ts';
import type { CodexBilling, CodexCatalogIdentity } from './host-catalog-store.ts';
import { PINNED_CODEX_VERSION } from './version.ts';

/** How a connection relates to the daemon in its home. */
export type CodexConnectMode = 'start' | 'reuse' | 'reattach';

/** The part of a client the lifecycle needs. */
export interface CodexLifecycleClient {
  readonly closed: Promise<unknown>;
  close(): Promise<void>;
}

export interface CodexHostLifecycleOptions<Client extends CodexLifecycleClient> {
  /**
   * The Codex home this lifecycle owns, resolved to a real path. Within a process, a second live
   * lifecycle on the same home throws `CodexHostUnavailableError` (`home-in-use`) until the first
   * is disposed.
   */
  readonly home: string;
  /** The identity as it is right now. Asked again for every connection. */
  readonly identify: () => Promise<CodexCatalogIdentity>;
  /** Starts or rejoins a client. Called only after the identity checks pass, so a refusal spawns nothing. */
  readonly connect: (
    mode: CodexConnectMode,
    identity: {
      readonly billing: CodexBilling;
      readonly executableVersion: string;
      /** The resolved home. */
      readonly home: string;
    },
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
   *
   * Rotation never restarts the daemon under a turn: when a tracked turn is still open and nothing
   * is connected, a connection that is not a `reattach` is refused with `turns-active`. Recover or
   * abandon the turns first, or reattach.
   */
  connect(request?: CodexConnectRequest): Promise<Client>;
  /** Frees the home so another lifecycle can own it. Further connections are refused. */
  dispose(): void;
  /**
   * Stops new connections, waits for the ones under way, closes every live client (their turns end
   * with the client's closed error), runs `stop`, and then ends every tracked turn that is still open.
   */
  disconnect<Result>(stop: () => Promise<Result>): Promise<Result>;
  /** Clients that are connected and not yet closed. */
  readonly liveConnections: number;
}

/** The homes with a live lifecycle in this process. */
const claimedHomes = new Set<string>();

/**
 * The real path of `home`, which may not exist yet: the nearest existing ancestor is resolved
 * through its symlinks and the missing components are appended, so every spelling of one home
 * gives one answer.
 */
function realHome(home: string): string {
  const absolute = resolvePath(home);
  const missing: string[] = [];
  let ancestor = absolute;
  for (;;) {
    try {
      return resolvePath(realpathSync(ancestor), ...missing);
    } catch {
      const parent = dirname(ancestor);
      if (parent === ancestor) return absolute;
      missing.unshift(basename(ancestor));
      ancestor = parent;
    }
  }
}

export function createCodexHostLifecycle<Client extends CodexLifecycleClient>(
  options: CodexHostLifecycleOptions<Client>,
): CodexHostLifecycle<Client> {
  const { identify, connect, turns } = options;
  const release = options.release ?? PINNED_CODEX_VERSION;
  const home = realHome(options.home);
  if (claimedHomes.has(home)) {
    throw new CodexHostUnavailableError(
      'home-in-use',
      'Another Codex lifecycle in this process already owns this home.',
    );
  }
  claimedHomes.add(home);
  let disposed = false;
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
    dispose() {
      disposed = true;
      claimedHomes.delete(home);
    },
    connect(request = {}) {
      const { billedTo, account, reattach = false } = request;
      // Refused at admission, so a request made during a disconnect never queues behind it and
      // outlives it. The check below still covers work that was queued before the disconnect began.
      if (disposed || disconnecting > 0) {
        return Promise.reject(
          new CodexHostUnavailableError('disconnecting', 'Codex is disconnecting.'),
        );
      }
      return enqueue(async () => {
        if (disposed || disconnecting > 0) {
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
        if (mode === 'start' && turns !== undefined && turns.active().length > 0) {
          throw new CodexHostUnavailableError(
            'turns-active',
            'A Codex turn is still open. Recover or abandon it, or reattach, before starting again.',
          );
        }
        const client = await connect(mode, {
          billing: current.billing,
          executableVersion: current.executableVersion,
          home,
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
export interface CodexTrackableTurn {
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

export interface CodexTrackedTurn {
  readonly threadId: string;
  readonly turnId: string;
  /** Settles exactly once. While the turn's client is gone and a recovery may still follow, it stays pending. */
  readonly settled: Promise<CodexTurnOutcome>;
  /**
   * Ends this turn, and only this one, as `abandoned` and forgets its pending approvals. Call it
   * when the caller is done with the turn: a turn whose client closed first would otherwise stay
   * open and make the lifecycle refuse a new start with `turns-active`. Does nothing once settled.
   */
  end(): void;
}

export interface CodexPendingApproval {
  readonly threadId: string;
  readonly requestId: ApprovalContext['requestId'];
}

export interface CodexActiveTurns {
  /** Follows a running turn until it finishes or is ended. */
  track(turn: CodexTrackableTurn): CodexTrackedTurn;
  /** The turns not yet settled, optionally for one thread. */
  active(threadId?: string): readonly { readonly threadId: string; readonly turnId: string }[];
  /**
   * Rejoins every turn that lost its client, on the thread it started on and no other, through
   * `client`. A turn the server no longer has, or that answers as another thread's turn, ends as
   * `not-resumable`. With `only`, rejoins just that thread's turn and leaves every other lost turn
   * open, for a caller that may rejoin its own turn and no one else's. Resolves with the tracked
   * handle of each turn it rejoined, so the caller that now owns a turn can `end()` it.
   */
  recover(
    client: {
      resumeActiveTurn(threadId: string, turnId: string): Promise<CodexTrackableTurn | undefined>;
    },
    only?: { readonly threadId: string; readonly turnId: string },
  ): Promise<readonly CodexTrackedTurn[]>;
  /** Ends every turn that has not settled, and forgets its pending approvals. */
  abandon(reason?: 'abandoned' | 'disconnected'): void;
  /**
   * Wraps approval handlers so each request is held under the thread it names. A request the server
   * asks again after a reattach (the same thread and request id) shares the first answer instead
   * of asking the caller twice, and a request that names no thread is declined.
   */
  approvals(handlers: CodexApprovalHandlers): CodexApprovalHandlers;
  /** The approvals waiting on `threadId`. */
  pendingApprovals(threadId: string): readonly CodexPendingApproval[];
}

interface TurnRecord {
  readonly threadId: string;
  readonly turnId: string;
  state: 'running' | 'lost' | 'resuming' | 'settled';
  readonly settle: (outcome: CodexTurnOutcome) => void;
  /** The caller's handle on the turn, the same one `track` returned. */
  readonly tracked: CodexTrackedTurn;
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

  async function follow(record: TurnRecord, turn: CodexTrackableTurn): Promise<void> {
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
      const tracked: CodexTrackedTurn = {
        threadId,
        turnId,
        settled: promise,
        end: () => settle(record, { kind: 'ended', reason: 'abandoned' }),
      };
      const record: TurnRecord = { threadId, turnId, state: 'running', settle: resolve, tracked };
      records.add(record);
      void follow(record, turn);
      return tracked;
    },
    active(threadId) {
      return [...records]
        .filter((record) => threadId === undefined || record.threadId === threadId)
        .map(({ threadId: thread, turnId }) => ({ threadId: thread, turnId }));
    },
    async recover(client, only) {
      const rejoined: CodexTrackedTurn[] = [];
      const lost = [...records].filter(
        (record) =>
          record.state === 'lost' &&
          (only === undefined ||
            (record.threadId === only.threadId && record.turnId === only.turnId)),
      );
      for (const record of lost) record.state = 'resuming';
      await Promise.all(
        lost.map(async (record) => {
          let resumed: CodexTrackableTurn | undefined;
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
          rejoined.push(record.tracked);
          void follow(record, resumed);
        }),
      );
      return rejoined;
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
