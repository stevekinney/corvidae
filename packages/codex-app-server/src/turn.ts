import { AsyncQueue } from './async-queue.ts';
import type { RequestOptions } from './connection.ts';
import type { ServerNotification } from './protocol/ServerNotification.ts';
import type { Turn } from './protocol/v2/Turn.ts';
import type { TurnStatus } from './protocol/v2/TurnStatus.ts';
import type { UserInput } from './protocol/v2/UserInput.ts';

/** What a turn sends back to its caller: every notification the server scoped to the turn. */
export type CodexTurnEvent = ServerNotification;

/** How a turn ended: the server's final `Turn`, whose `status` is the outcome. */
export interface CodexTurnResult {
  readonly status: TurnStatus;
  readonly turn: Turn;
}

/** Text becomes one text input; anything else is passed as the protocol's own `UserInput`s. */
export type CodexInput = string | readonly UserInput[];

export function userInputs(input: CodexInput): UserInput[] {
  return typeof input === 'string'
    ? [{ type: 'text', text: input, text_elements: [] }]
    : [...input];
}

export interface RequestSender {
  request<Result>(method: string, params?: unknown, options?: RequestOptions): Promise<Result>;
}

/**
 * One running turn. Iterating it yields, in the order the server sent them, the notifications for
 * this turn (item started, item completed, deltas, diffs, errors) and ends with `turn/completed`.
 * Events queue until read, so a caller that never iterates still gets `result`. When the client
 * closes or the child ends first, the iteration throws that error and `result` rejects with it.
 */
export class CodexTurn implements AsyncIterable<CodexTurnEvent> {
  readonly id: string;
  readonly threadId: string;
  /** The turn as `turn/start` returned it, before any event. */
  readonly started: Turn;
  readonly result: Promise<CodexTurnResult>;
  readonly #queue = new AsyncQueue<CodexTurnEvent>();
  readonly #sender: RequestSender;
  #resolve!: (result: CodexTurnResult) => void;
  #reject!: (error: unknown) => void;

  constructor(sender: RequestSender, threadId: string, started: Turn) {
    this.#sender = sender;
    this.threadId = threadId;
    this.id = started.id;
    this.started = started;
    this.result = new Promise((resolve, reject) => {
      this.#resolve = resolve;
      this.#reject = reject;
    });
    // A caller that only iterates must not see an unhandled rejection from `result`.
    this.result.catch(() => {});
  }

  [Symbol.asyncIterator](): AsyncIterator<CodexTurnEvent> {
    return this.#queue[Symbol.asyncIterator]();
  }

  /** Adds input to the running turn. */
  async steer(input: CodexInput, options?: RequestOptions): Promise<void> {
    await this.#sender.request(
      'turn/steer',
      { threadId: this.threadId, input: userInputs(input), expectedTurnId: this.id },
      options,
    );
  }

  /** Asks the server to stop the turn; the sequence then ends with the `interrupted` status. */
  async interrupt(options?: RequestOptions): Promise<void> {
    await this.#sender.request(
      'turn/interrupt',
      { threadId: this.threadId, turnId: this.id },
      options,
    );
  }

  /** Delivers one event; returns true when it was the last. */
  deliver(event: CodexTurnEvent): boolean {
    this.#queue.push(event);
    if (event.method !== 'turn/completed') return false;
    const { turn } = event.params;
    this.#queue.end();
    this.#resolve({ status: turn.status, turn });
    return true;
  }

  fail(error: Error): void {
    this.#queue.end(error);
    this.#reject(error);
  }
}
