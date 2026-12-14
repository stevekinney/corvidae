import type { RequestOptions } from './connection.ts';
import type { CodexDiagnosticHook } from './diagnostics.ts';
import type { ServerNotification } from './protocol/ServerNotification.ts';
import type { Thread } from './protocol/v2/Thread.ts';
import type { ThreadForkResponse } from './protocol/v2/ThreadForkResponse.ts';
import type { ThreadResumeResponse } from './protocol/v2/ThreadResumeResponse.ts';
import type { ThreadStartResponse } from './protocol/v2/ThreadStartResponse.ts';
import type { TurnStartParams } from './protocol/v2/TurnStartParams.ts';
import type { TurnStartResponse } from './protocol/v2/TurnStartResponse.ts';
import { CodexTurn, userInputs, type CodexInput, type RequestSender } from './turn.ts';

/** What a thread request returned: the thread, and the model, sandbox and approval settings it runs under. */
export type CodexThreadSession = ThreadStartResponse | ThreadResumeResponse | ThreadForkResponse;

export type CodexTurnParameters = Omit<TurnStartParams, 'threadId' | 'input'>;

export type RouteOutcome = 'delivered' | 'buffered' | 'unrouted';

/** The id of the turn a notification belongs to, when its parameters name one. */
export function turnIdOf(params: unknown): string | undefined {
  if (typeof params !== 'object' || params === null) return undefined;
  const record = params as Record<string, unknown>;
  if (typeof record['turnId'] === 'string') return record['turnId'];
  const turn = record['turn'];
  if (typeof turn === 'object' && turn !== null) {
    const id = (turn as Record<string, unknown>)['id'];
    if (typeof id === 'string') return id;
  }
  return undefined;
}

/**
 * A conversation with Codex. It owns the routing of the thread's notifications to its running
 * turns, including the ones that arrive after the server accepted `turn/start` but before the
 * response that names the turn.
 */
export class CodexThread {
  readonly id: string;
  readonly thread: Thread;
  readonly session: CodexThreadSession;
  readonly #sender: RequestSender;
  readonly #turns = new Map<string, CodexTurn>();
  readonly #report: CodexDiagnosticHook;
  /**
   * Events that arrived while a turn was starting and matched no registered turn yet. Each start
   * takes only its own turn's events; the rest wait for the start that owns them, so overlapping
   * starts on one thread drop nothing. Whatever no start claims is reported once the last ends.
   */
  #early: ServerNotification[] = [];
  #starting = 0;
  #failure: Error | undefined;

  constructor(
    sender: RequestSender,
    session: CodexThreadSession,
    report: CodexDiagnosticHook = () => {},
  ) {
    this.#sender = sender;
    this.#report = report;
    this.session = session;
    this.thread = session.thread;
    this.id = session.thread.id;
  }

  /** Starts a turn and resolves once the server has accepted it, with its events already queued. */
  async startTurn(
    input: CodexInput,
    parameters: CodexTurnParameters = {},
    options?: RequestOptions,
  ): Promise<CodexTurn> {
    if (this.#failure !== undefined) throw this.#failure;
    this.#starting += 1;
    try {
      const response = await this.#sender.request<TurnStartResponse>(
        'turn/start',
        { ...parameters, threadId: this.id, input: userInputs(input) },
        options,
      );
      // The response can be matched in the same read as a response whose continuation closes the
      // client, so `failTurns` may already have run: a turn registered now would never settle.
      if (this.#failure !== undefined) throw this.#failure;
      const turn = new CodexTurn(this.#sender, this.id, response.turn);
      this.#turns.set(turn.id, turn);
      const own: ServerNotification[] = [];
      this.#early = this.#early.filter((event) => {
        if (turnIdOf(event.params) !== turn.id) return true;
        own.push(event);
        return false;
      });
      for (const event of own) this.#deliver(turn, event);
      return turn;
    } finally {
      this.#starting -= 1;
      if (this.#starting === 0) {
        const unclaimed = this.#early;
        this.#early = [];
        for (const event of unclaimed) {
          const turnId = turnIdOf(event.params);
          this.#report({
            kind: 'unrouted-notification',
            method: event.method,
            ...(turnId === undefined ? {} : { turnId }),
          });
        }
      }
    }
  }

  /** Takes over a turn shown as running in the native resume response. */
  activeTurn(turnId: string): CodexTurn | undefined {
    if (this.#failure !== undefined) throw this.#failure;
    const existing = this.#turns.get(turnId);
    if (existing !== undefined) return existing;
    const snapshot = this.thread.turns.find(
      (turn) => turn.id === turnId && turn.status === 'inProgress',
    );
    if (snapshot === undefined) return undefined;
    const turn = new CodexTurn(this.#sender, this.id, snapshot);
    this.#turns.set(turn.id, turn);
    return turn;
  }

  /** Hands a notification for this thread to its turn, or holds it while a turn is starting. */
  route(event: ServerNotification): RouteOutcome {
    const turn = this.#turns.get(turnIdOf(event.params) ?? '');
    if (turn !== undefined) {
      this.#deliver(turn, event);
      return 'delivered';
    }
    if (this.#starting > 0) {
      this.#early.push(event);
      return 'buffered';
    }
    return 'unrouted';
  }

  /** Ends every open turn with `error`, and fails the handle for good: later turns throw `error`. */
  failTurns(error: Error): void {
    this.#failure ??= error;
    this.interruptTurns(error);
  }

  /** Ends every open turn with `error` and leaves the handle usable, as a restart does. */
  interruptTurns(error: Error): void {
    for (const turn of this.#turns.values()) turn.fail(error);
    this.#turns.clear();
  }

  #deliver(turn: CodexTurn, event: ServerNotification): void {
    if (turn.deliver(event)) this.#turns.delete(turn.id);
  }
}
