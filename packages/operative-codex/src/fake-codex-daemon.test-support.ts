/**
 * An in-process stand-in for a host's Codex daemon, built on the real lifecycle, turn registry and
 * approval router, so the tests exercise the host's own refusals (`turns-active`, `identity-changed`,
 * reattach) and the daemon's survival of a lost client. A test drives it by hand: it sends the
 * events a turn would, asks the approvals one would, parks the connection or the turn start at a
 * barrier, and drops or closes a client when it chooses. Nothing waits on a clock.
 */
import {
  CodexClientClosedError,
  CodexProcessExitedError,
  PINNED_CODEX_VERSION,
  type CodexApprovalHandlers,
  type CodexBilling,
  type CodexCatalogIdentity,
  type CodexConnectMode,
  type CodexTurnEvent,
  type CodexTurnResult,
  type ThreadItem,
  type ThreadStartParams,
  type TurnStatus,
} from '@lostgradient/codex-app-server';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type {
  BoundCodexClient,
  BoundCodexThread,
  BoundCodexTurn,
} from './codex-connection-binding.ts';
import { createCodexRuntime, type CodexHostRuntime } from './create-codex-runtime.ts';

class EventQueue implements AsyncIterable<CodexTurnEvent> {
  readonly #events: CodexTurnEvent[] = [];
  readonly #readers: {
    resolve: (result: IteratorResult<CodexTurnEvent>) => void;
    reject: (error: unknown) => void;
  }[] = [];
  #ended = false;
  #failure: unknown;

  push(event: CodexTurnEvent): void {
    const reader = this.#readers.shift();
    if (reader === undefined) this.#events.push(event);
    else reader.resolve({ value: event, done: false });
  }

  end(error?: unknown): void {
    if (this.#ended) return;
    this.#ended = true;
    this.#failure = error;
    for (const reader of this.#readers.splice(0)) {
      if (error === undefined) reader.resolve({ value: undefined, done: true });
      else reader.reject(error);
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<CodexTurnEvent> {
    return {
      next: () => {
        const event = this.#events.shift();
        if (event !== undefined) return Promise.resolve({ value: event, done: false });
        if (this.#ended) {
          return this.#failure === undefined
            ? Promise.resolve({ value: undefined, done: true })
            : Promise.reject(this.#failure);
        }
        return new Promise((resolve, reject) => this.#readers.push({ resolve, reject }));
      },
    };
  }
}

/** The turn as the daemon holds it: it outlives any one client's view of it. */
class DaemonTurn {
  readonly views = new Set<TurnView>();
  finished: TurnStatus | undefined;
  constructor(
    readonly threadId: string,
    readonly id: string,
    readonly daemon: FakeDaemon,
  ) {}

  /** Delivers `item/completed` to every client attached to the turn. */
  item(item: ThreadItem): void {
    for (const view of this.views) {
      view.queue.push({
        method: 'item/completed',
        params: { item, threadId: this.threadId, turnId: this.id, completedAtMs: 0 },
      } as unknown as CodexTurnEvent);
    }
  }

  /** The turn's result fails for every client attached to it, as an error the daemon reports does. */
  fail(error: unknown): void {
    for (const view of this.views) view.lose(error);
  }

  /** The stream ends cleanly, then the result fails: the client is lost after the last event. */
  failResultAfterStream(error: unknown): void {
    for (const view of this.views) {
      view.queue.end();
      view.lose(error, false);
    }
  }

  /** Ends the turn. A second call is delivered again, as a duplicated `turn/completed` is. */
  complete(status: TurnStatus, error: unknown = null): void {
    const turn = { id: this.id, status, error, items: [] };
    const first = this.finished === undefined;
    this.finished ??= status;
    for (const view of this.views) {
      view.queue.push({
        method: 'turn/completed',
        params: { threadId: this.threadId, turn },
      } as unknown as CodexTurnEvent);
      if (first) {
        view.queue.end();
        view.settle({ status, turn } as unknown as CodexTurnResult);
      }
    }
  }
}

class TurnView implements BoundCodexTurn {
  readonly queue = new EventQueue();
  readonly result: Promise<CodexTurnResult>;
  readonly #resolve: (value: CodexTurnResult) => void;
  readonly #reject: (error: unknown) => void;
  #done = false;

  constructor(
    readonly threadId: string,
    readonly id: string,
    readonly turn: DaemonTurn,
    readonly daemon: FakeDaemon,
  ) {
    const { promise, resolve, reject } = Promise.withResolvers<CodexTurnResult>();
    this.result = promise;
    promise.catch(() => undefined);
    this.#resolve = resolve;
    this.#reject = reject;
  }

  settle(value: CodexTurnResult): void {
    if (this.#done) return;
    this.#done = true;
    this.#resolve(value);
  }

  /** The client went away: this view fails, and the daemon's turn goes on. */
  lose(error: unknown, endStream = true): void {
    if (this.#done) return;
    this.#done = true;
    this.turn.views.delete(this);
    if (endStream) this.queue.end(error);
    this.#reject(error);
  }

  /** The messages a runner steered into this turn, in order. */
  readonly steered: unknown[] = [];

  async steer(input: unknown): Promise<void> {
    this.steered.push(input);
  }

  async interrupt(): Promise<void> {
    this.daemon.counters.interrupts += 1;
    if (this.daemon.interruptBehavior === 'reject') throw new Error('interrupt refused');
    if (this.daemon.interruptBehavior === 'hang') await new Promise<never>(() => undefined);
    this.turn.complete('interrupted');
  }

  [Symbol.asyncIterator](): AsyncIterator<CodexTurnEvent> {
    return this.queue[Symbol.asyncIterator]();
  }
}

class FakeClient implements BoundCodexClient {
  readonly closed: Promise<void>;
  readonly #finish: () => void;
  readonly views = new Set<TurnView>();
  closes = 0;
  ended = false;
  billing?: CodexBilling;

  constructor(
    readonly daemon: FakeDaemon,
    readonly mode: CodexConnectMode,
    /** The handlers the host gave this connection, as the daemon would ask them. */
    readonly approvals: CodexApprovalHandlers,
  ) {
    const { promise, resolve } = Promise.withResolvers<void>();
    this.closed = promise;
    this.#finish = resolve;
  }

  #attach(turn: DaemonTurn): TurnView {
    const view = new TurnView(turn.threadId, turn.id, turn, this.daemon);
    turn.views.add(view);
    this.views.add(view);
    return view;
  }

  async startThread(parameters: ThreadStartParams): Promise<BoundCodexThread> {
    this.daemon.counters.startThreads += 1;
    this.daemon.threadParameters.push({ ...parameters });
    await this.daemon.gates.startThread?.promise;
    return this.#thread(this.daemon.fixedThreadId ?? `thread-${this.daemon.counters.startThreads}`);
  }

  async resumeThread(threadId: string, parameters: ThreadStartParams): Promise<BoundCodexThread> {
    this.daemon.counters.resumedThreads += 1;
    this.daemon.threadParameters.push({ ...parameters });
    return this.#thread(threadId);
  }

  async forkThread(threadId: string): Promise<{ id: string }> {
    this.daemon.counters.forks += 1;
    return { id: `${threadId}-fork` };
  }

  #thread(id: string): BoundCodexThread {
    return {
      id,
      startTurn: async (input, parameters, requestOptions) => {
        this.daemon.turnParameters.push(parameters);
        this.daemon.counters.startTurnCalls += 1;
        // As the client does: a request still unanswered ends when its signal aborts or the client
        // closes.
        const gated = this.daemon.gates.startTurn?.promise;
        if (gated !== undefined) {
          const signal = requestOptions?.signal;
          await new Promise<void>((resolve, reject) => {
            if (signal?.aborted) return reject(signal.reason);
            signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
            void gated.then(resolve);
            void this.closed.then(() => resolve());
          });
        }
        if (this.ended) throw new CodexClientClosedError();
        if (this.daemon.startTurnFailure !== undefined) throw this.daemon.startTurnFailure;
        this.daemon.counters.startTurns += 1;
        this.daemon.inputs.push(input);
        const turn = new DaemonTurn(id, `turn-${this.daemon.counters.startTurns}`, this.daemon);
        this.daemon.turns.set(`${id}/${turn.id}`, turn);
        this.daemon.latest = turn;
        return this.#attach(turn);
      },
    };
  }

  async resumeActiveTurn(threadId: string, turnId: string): Promise<BoundCodexTurn | undefined> {
    this.daemon.counters.resumes += 1;
    await this.daemon.gates.resume?.promise;
    const turn = this.daemon.turns.get(`${threadId}/${turnId}`);
    if (turn === undefined || turn.finished !== undefined) return undefined;
    return this.#attach(turn);
  }

  async close(): Promise<void> {
    this.closes += 1;
    this.daemon.counters.closes += 1;
    this.#end(new CodexClientClosedError());
  }

  /** The connection to the daemon is lost under the client: nothing called `close`. */
  drop(): void {
    this.#end(new CodexProcessExitedError(1, null, ''));
  }

  /**
   * The client ends but its turn views have not heard yet: the returned function delivers `error`
   * to them later, as a stream that reports its failure after the client's own end does.
   */
  dropQuietly(): (error: unknown) => void {
    const views = [...this.views];
    this.ended = true;
    // The result fails now, so the host's registry sees the turn lost; the stream says nothing yet.
    for (const view of views) view.lose(new CodexProcessExitedError(1, null, ''), false);
    this.#finish();
    return (error) => {
      for (const view of views) view.queue.end(error);
    };
  }

  #end(error: unknown): void {
    this.ended = true;
    for (const view of this.views) view.lose(error);
    this.#finish();
  }
}

export interface FakeDaemon {
  readonly runtime: CodexHostRuntime<FakeClient>;
  readonly lifecycle: CodexHostRuntime<FakeClient>['lifecycle'];
  readonly turnsRegistry: CodexHostRuntime<FakeClient>['turns'];
  /** What the host's own records say now. Change it to rotate or replace the account. */
  identity: CodexCatalogIdentity;
  interruptBehavior: 'accept' | 'reject' | 'hang';
  startTurnFailure: unknown;
  /** Makes every new thread carry this id, as a daemon that reused one would. */
  fixedThreadId: string | undefined;
  readonly gates: {
    connect?: PromiseWithResolvers<void>;
    startTurn?: PromiseWithResolvers<void>;
    startThread?: PromiseWithResolvers<void>;
    resume?: PromiseWithResolvers<void>;
  };
  readonly counters: {
    startThreads: number;
    resumedThreads: number;
    /** Requests to create a turn, counted when they arrive, before any barrier holds them. */
    startTurnCalls: number;
    startTurns: number;
    interrupts: number;
    closes: number;
    resumes: number;
    forks: number;
  };
  readonly connects: { mode: CodexConnectMode; billing: CodexBilling }[];
  readonly clients: FakeClient[];
  readonly turns: Map<string, DaemonTurn>;
  readonly threadParameters: ThreadStartParams[];
  readonly inputs: string[];
  /** The parameters each turn was asked for with. */
  readonly turnParameters: unknown[];
  latest: DaemonTurn | undefined;
  /** Asks a command approval on a client's behalf, as the daemon would. */
  askCommand(
    request: { threadId: string; turnId: string; command?: string },
    requestId?: number,
    client?: FakeClient,
  ): Promise<unknown>;
  /** Asks a file-change approval on a client's behalf, as the daemon would. */
  askFileChange(
    request: { threadId: string; turnId: string },
    requestId?: number,
    client?: FakeClient,
  ): Promise<unknown>;
  /**
   * Tells the host's handlers the daemon no longer waits on a request, as it does once answered.
   * Both ask and resolve go to the newest client's handlers unless one is named.
   */
  resolveRequest(requestId: number, client?: FakeClient): void;
  dispose(): void;
}

let homeCounter = 0;

export function createFakeDaemon(): FakeDaemon {
  const clients: FakeClient[] = [];
  const connects: { mode: CodexConnectMode; billing: CodexBilling }[] = [];
  homeCounter += 1;
  const runtime = createCodexRuntime<FakeClient>({
    home: join(tmpdir(), `operative-codex-fake-home-${crypto.randomUUID()}-${homeCounter}`),
    identify: async () => daemon.identity,
    connect: async (mode, approvals, identity) => {
      connects.push({ mode, billing: identity.billing });
      await daemon.gates.connect?.promise;
      const client = new FakeClient(daemon, mode, approvals);
      clients.push(client);
      return client;
    },
  });
  const daemon: FakeDaemon = {
    identity: {
      account: 'account-1',
      revision: 'revision-1',
      billing: 'plan-token',
      executableVersion: PINNED_CODEX_VERSION,
    },
    interruptBehavior: 'accept',
    startTurnFailure: undefined,
    fixedThreadId: undefined,
    gates: {},
    counters: {
      startThreads: 0,
      resumedThreads: 0,
      startTurnCalls: 0,
      startTurns: 0,
      interrupts: 0,
      closes: 0,
      resumes: 0,
      forks: 0,
    },
    connects,
    clients,
    turns: new Map(),
    threadParameters: [],
    inputs: [],
    turnParameters: [],
    latest: undefined,
    turnsRegistry: runtime.turns,
    lifecycle: runtime.lifecycle,
    runtime,
    askCommand: (request, requestId = 7, client = clients.at(-1)) =>
      Promise.resolve(
        client?.approvals.commandExecution?.(
          { kind: 'command', itemId: 'item-1', ...request } as never,
          { requestId },
        ),
      ),
    askFileChange: (request, requestId = 7, client = clients.at(-1)) =>
      Promise.resolve(
        client?.approvals.fileChange?.({ kind: 'file', itemId: 'item-2', ...request } as never, {
          requestId,
        }),
      ),
    resolveRequest: (requestId, client = clients.at(-1)) => client?.approvals.resolved?.(requestId),
    dispose: () => runtime.dispose(),
  };
  return daemon;
}

/** `item/completed` payloads of the kinds a run reads. */
export const fakeItems = {
  agentMessage: (id: string, text: string): ThreadItem =>
    ({ type: 'agentMessage', id, text }) as unknown as ThreadItem,
  command: (id: string, command: string, output: string): ThreadItem =>
    ({
      type: 'commandExecution',
      id,
      command,
      cwd: '/work',
      exitCode: 0,
      status: 'completed',
      aggregatedOutput: output,
    }) as unknown as ThreadItem,
  fileChange: (id: string, paths: string[]): ThreadItem =>
    ({
      type: 'fileChange',
      id,
      status: 'completed',
      changes: paths.map((path) => ({ path, kind: { type: 'update' }, diff: '' })),
    }) as unknown as ThreadItem,
};
