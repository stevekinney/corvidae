/**
 * An in-process stand-in for the Codex client, so the tool's tests run no binary. A test drives it
 * by hand: it sends the events a Codex turn would, asks for the approvals one would, and ends the
 * turn or the process when it chooses. Nothing waits on a clock.
 */
import {
  CodexClientClosedError,
  type ApprovalContext,
  type CodexAppServerOptions,
  type CodexTurnEvent,
  type CodexTurnResult,
  type ThreadItem,
  type ThreadStartParams,
} from '@lostgradient/codex-app-server';
import type {
  ChildApprovalGate,
  ChildApprovalOutcome,
  ChildApprovalRequest,
} from '@lostgradient/operative';
import type {
  PeerCallJournal,
  PeerCallJournalEntry,
  PeerCallJournalKey,
} from '@lostgradient/operative/a2a';

import type {
  CodexClientPort,
  CodexThreadPort,
  CodexTurnPort,
  StartCodexClient,
} from './codex-ports.ts';

/** An unbounded queue a test pushes events into and a turn reads from. */
class EventQueue implements AsyncIterable<CodexTurnEvent> {
  readonly #events: CodexTurnEvent[] = [];
  readonly #readers: Array<{
    resolve: (result: IteratorResult<CodexTurnEvent>) => void;
    reject: (error: unknown) => void;
  }> = [];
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

/** What answering `turn/interrupt` does. */
type InterruptBehavior = 'accept' | 'reject' | 'hang';

interface FakeTurn extends CodexTurnPort {
  /** The item Codex completed, as `item/completed` carries it. */
  completeItem(item: Record<string, unknown>): void;
  /** Sends an event the tool must not forward: a delta, an item start, command output. */
  sendNoise(): void;
  /** Ends the turn with `turn/completed` in this status. */
  complete(status: CodexTurnResult['status'], errorMessage?: string): void;
  /** Ends the turn as the client does when the process dies under it. */
  fail(error: Error): void;
}

export interface FakeClient extends CodexClientPort {
  readonly options: CodexAppServerOptions;
  /** What the client was asked, in order: `thread/start`, `turn/start`, `turn/interrupt`, `close`. */
  readonly calls: string[];
  readonly threadParameters: ThreadStartParams[];
  readonly turnInputs: string[];
  /** The parameters each turn was started with. */
  readonly turnParameters: unknown[];
  /** Resolves with the turn once the tool has started it. */
  readonly turnStarted: Promise<FakeTurn>;
  /** Resolves once the tool has started the thread, before it records it or starts the turn. */
  readonly threadStarted: Promise<CodexThreadPort>;
  /** Asks the approval a command needs, as Codex does, and resolves with what the handler answers. */
  askCommand(
    requestId: string | number,
    request?: { command?: string | null; cwd?: string | null; reason?: string | null },
  ): Promise<unknown>;
  /** Asks the approval a file change needs. */
  askFileChange(
    requestId: string | number,
    request?: { reason?: string | null; grantRoot?: string | null },
    fileChange?: ApprovalContext['fileChange'],
  ): Promise<unknown>;
  interruptBehavior: InterruptBehavior;
}

export interface FakeCodex {
  readonly start: StartCodexClient;
  /** Every client started, in order. */
  readonly clients: FakeClient[];
  /** Resolves with the client the next (or an already started) call starts at that position. */
  clientAt(position: number): Promise<FakeClient>;
}

export interface FakeCodexOptions {
  /** Whether `turn/interrupt` is taken, refused, or never answered. Defaults to taken. */
  readonly interruptBehavior?: InterruptBehavior;
}

/** Makes a deferred promise a test settles by hand. */
function deferred<Value>() {
  let resolve!: (value: Value) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<Value>((_resolve, _reject) => {
    resolve = _resolve;
    reject = _reject;
  });
  return { promise, resolve, reject };
}

export function createFakeCodex(fakeOptions: FakeCodexOptions = {}): FakeCodex {
  const clients: FakeClient[] = [];
  const waiting = new Map<number, Array<(client: FakeClient) => void>>();

  function startClient(options: CodexAppServerOptions): FakeClient {
    const position = clients.length;
    const calls: string[] = [];
    const threadParameters: ThreadStartParams[] = [];
    const turnInputs: string[] = [];
    const turnParameters: unknown[] = [];
    const queue = new EventQueue();
    const turnStarted = deferred<FakeTurn>();
    const threadStarted = deferred<CodexThreadPort>();
    let closed = false;
    let turnDone = false;
    const settled = deferred<CodexTurnResult>();
    settled.promise.catch(() => undefined);
    const threadId = `thread-${position + 1}`;
    const turnId = `turn-${position + 1}`;

    const turn: FakeTurn = {
      id: turnId,
      result: settled.promise,
      [Symbol.asyncIterator]: () => queue[Symbol.asyncIterator](),
      async interrupt() {
        calls.push('turn/interrupt');
        if (client.interruptBehavior === 'reject') throw new Error('interrupt refused');
        // A server that never answers: the request stays open until the client closes.
        if (client.interruptBehavior === 'hang') await new Promise<never>(() => undefined);
      },
      completeItem(item) {
        queue.push({
          method: 'item/completed',
          params: { item, threadId, turnId, completedAtMs: 0 },
        } as unknown as CodexTurnEvent);
      },
      sendNoise() {
        queue.push({
          method: 'item/agentMessage/delta',
          params: { threadId, turnId, itemId: 'noise', delta: 'partial' },
        } as unknown as CodexTurnEvent);
        queue.push({
          method: 'item/started',
          params: { item: { type: 'commandExecution', id: 'noise' }, threadId, turnId },
        } as unknown as CodexTurnEvent);
        queue.push({
          method: 'item/commandExecution/outputDelta',
          params: { threadId, turnId, itemId: 'noise', delta: 'SECRET OUTPUT' },
        } as unknown as CodexTurnEvent);
      },
      complete(status, errorMessage) {
        if (turnDone) return;
        turnDone = true;
        const finished = {
          id: turnId,
          status,
          error: errorMessage === undefined ? null : { message: errorMessage },
          items: [],
        };
        queue.push({
          method: 'turn/completed',
          params: { threadId, turn: finished },
        } as unknown as CodexTurnEvent);
        queue.end();
        settled.resolve({ status, turn: finished } as unknown as CodexTurnResult);
      },
      fail(error) {
        if (turnDone) return;
        turnDone = true;
        queue.end(error);
        settled.reject(error);
      },
    };

    const thread: CodexThreadPort = {
      id: threadId,
      async startTurn(input, parameters) {
        calls.push('turn/start');
        turnInputs.push(input);
        turnParameters.push(parameters);
        if (closed) throw new CodexClientClosedError();
        turnStarted.resolve(turn);
        return turn;
      },
    };

    const approvalContext = (requestId: string | number) => ({ requestId });
    const client: FakeClient = {
      options,
      calls,
      threadParameters,
      turnInputs,
      turnParameters,
      turnStarted: turnStarted.promise,
      threadStarted: threadStarted.promise,
      interruptBehavior: fakeOptions.interruptBehavior ?? 'accept',
      async startThread(parameters = {}) {
        calls.push('thread/start');
        threadParameters.push(parameters);
        if (closed) throw new CodexClientClosedError();
        threadStarted.resolve(thread);
        return thread;
      },
      async close() {
        calls.push('close');
        closed = true;
        // The real client fails whatever is open with this error and sends no interrupt.
        turn.fail(new CodexClientClosedError());
      },
      askCommand(requestId, request = {}) {
        const handler = options.approvals?.commandExecution;
        if (handler === undefined) throw new Error('the tool registered no command handler');
        return Promise.resolve(
          handler(
            { threadId, turnId, itemId: 'item', ...request } as never,
            approvalContext(requestId),
          ),
        );
      },
      askFileChange(requestId, request = {}, fileChange) {
        const handler = options.approvals?.fileChange;
        if (handler === undefined) throw new Error('the tool registered no file change handler');
        return Promise.resolve(
          handler({ threadId, turnId, itemId: 'item', ...request } as never, {
            ...approvalContext(requestId),
            ...(fileChange === undefined ? {} : { fileChange }),
          }),
        );
      },
    };
    clients.push(client);
    for (const notify of waiting.get(position) ?? []) notify(client);
    return client;
  }

  return {
    clients,
    start: async (options) => startClient(options),
    clientAt(position) {
      const existing = clients[position];
      if (existing !== undefined) return Promise.resolve(existing);
      return new Promise((resolve) => {
        const list = waiting.get(position) ?? [];
        list.push(resolve);
        waiting.set(position, list);
      });
    },
  };
}

/** A `thread/start`-style `ThreadItem` of the kinds the tool reads. */
export const items = {
  agentMessage: (id: string, text: string): ThreadItem =>
    ({ type: 'agentMessage', id, text }) as unknown as ThreadItem,
  command: (
    id: string,
    command: string,
    exitCode: number | null = 0,
    status = 'completed',
  ): ThreadItem =>
    ({
      type: 'commandExecution',
      id,
      command,
      cwd: '/work',
      exitCode,
      status,
      aggregatedOutput: 'SECRET OUTPUT',
    }) as unknown as ThreadItem,
  fileChange: (id: string, paths: string[], status = 'completed'): ThreadItem =>
    ({
      type: 'fileChange',
      id,
      status,
      changes: paths.map((path) => ({ path, kind: 'update', diff: 'SECRET DIFF' })),
    }) as unknown as ThreadItem,
  reasoning: (id: string): ThreadItem =>
    ({ type: 'reasoning', id, summary: [], content: [] }) as unknown as ThreadItem,
};

/** A journal held in memory, which a test can make fail. */
export function memoryJournal(): PeerCallJournal & {
  readonly entries: Map<string, PeerCallJournalEntry>;
  readonly writes: Array<{ key: PeerCallJournalKey; entry: PeerCallJournalEntry }>;
  failWrites: boolean;
  /** Called as a write begins, so a test can read what had happened by then. */
  beforeWrite: (() => void) | undefined;
} {
  const entries = new Map<string, PeerCallJournalEntry>();
  const writes: Array<{ key: PeerCallJournalKey; entry: PeerCallJournalEntry }> = [];
  const keyOf = (key: PeerCallJournalKey) => `${key.parentRunId}\u0000${key.operationKey}`;
  const journal = {
    entries,
    writes,
    failWrites: false,
    beforeWrite: undefined as (() => void) | undefined,
    async read(key: PeerCallJournalKey) {
      return entries.get(keyOf(key));
    },
    async write(key: PeerCallJournalKey, entry: PeerCallJournalEntry) {
      journal.beforeWrite?.();
      if (journal.failWrites) throw new Error('journal unavailable');
      writes.push({ key, entry });
      entries.set(keyOf(key), entry);
    },
  };
  return journal;
}

export interface FakeApprovals extends ChildApprovalGate {
  readonly requests: ChildApprovalRequest[];
  /** The requests whose review was closed because the turn ended. */
  readonly closed: ChildApprovalRequest[];
  /** Answers the request at `index`, as a person deciding the review would. */
  answer(index: number, outcome: 'approve' | 'deny'): void;
  /** Resolves with the request at `index` once the tool has asked it. */
  requestAt(index: number): Promise<ChildApprovalRequest>;
}

/** A gate that behaves as Bureau's does: open until answered, `closed` once its signal aborts. */
export function createFakeApprovals(): FakeApprovals {
  const requests: ChildApprovalRequest[] = [];
  const closed: ChildApprovalRequest[] = [];
  const answers = new Map<number, (outcome: ChildApprovalOutcome) => void>();
  const waiting = new Map<number, Array<(request: ChildApprovalRequest) => void>>();
  return {
    requests,
    closed,
    request(input) {
      const index = requests.length;
      requests.push(input);
      for (const notify of waiting.get(index) ?? []) notify(input);
      return new Promise<ChildApprovalOutcome>((resolve) => {
        const settle = (outcome: ChildApprovalOutcome) => {
          if (answers.delete(index)) resolve(outcome);
        };
        answers.set(index, settle);
        input.signal.addEventListener(
          'abort',
          () => {
            if (answers.has(index)) closed.push(input);
            settle('closed');
          },
          { once: true },
        );
      });
    },
    answer(index, outcome) {
      const settle = answers.get(index);
      if (settle === undefined) throw new Error(`request ${index} is not open`);
      settle(outcome);
    },
    requestAt(index) {
      const existing = requests[index];
      if (existing !== undefined) return Promise.resolve(existing);
      return new Promise((resolve) => {
        const list = waiting.get(index) ?? [];
        list.push(resolve);
        waiting.set(index, list);
      });
    },
  };
}
