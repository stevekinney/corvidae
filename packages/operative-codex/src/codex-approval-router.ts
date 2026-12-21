import type { CodexApprovalHandlers } from '@lostgradient/codex-app-server';

/** One run's claim on the approvals of one thread. */
export interface CodexApprovalRoute {
  /** Names the turn this route serves. Requests that name another turn are declined. */
  bindTurn(turnId: string): void;
  /** Ends the route: waiting and later requests are declined. Safe to call again. */
  release(): void;
  /**
   * Leaves the route open for a run that lost its client but may rejoin its turn: an approval
   * already waiting on a person can still be answered, and a new route for the same thread takes
   * this one's place. Does nothing once the route has ended.
   */
  park(): void;
  /** Whether the route has ended. */
  readonly released: boolean;
}

/** Sends each approval a Codex client asks to the one run that owns its thread and turn. */
export interface CodexApprovalRouter {
  /**
   * The handlers the host gives its Codex clients (through `CodexActiveTurns.approvals`). A request
   * that names no registered thread, or a turn other than the one its route is bound to, is declined
   * and asks nobody.
   */
  readonly handlers: CodexApprovalHandlers;
  /**
   * Routes the approvals of one thread to `handlers`, the run's own. Returns `undefined` when a
   * route for the thread is already open: one thread has one running turn.
   */
  register(threadId: string, handlers: CodexApprovalHandlers): CodexApprovalRoute | undefined;
}

interface Registered {
  readonly handlers: CodexApprovalHandlers;
  readonly turn: PromiseWithResolvers<string | undefined>;
  released: boolean;
  parked: boolean;
}

/**
 * Routes each approval a Codex client asks to the one run that owns its thread and turn. The host
 * builds one router next to its `CodexActiveTurns` and passes `router.handlers` to
 * `turns.approvals`; every run registers its thread here, so an approval answers only the turn that
 * asked it, whichever client carries the request.
 */
export function createCodexApprovalRouter(): CodexApprovalRouter {
  const routes = new Map<string, Registered>();

  /** The route that owns this request, once it has the turn the request names; else `undefined`. */
  async function owner(threadId: unknown, turnId: unknown): Promise<Registered | undefined> {
    if (typeof threadId !== 'string' || typeof turnId !== 'string') return undefined;
    const registered = routes.get(threadId);
    if (registered === undefined) return undefined;
    // A request can arrive before the run has the turn it started; it waits for the answer to that.
    const bound = await registered.turn.promise;
    return registered.released || bound === undefined || bound !== turnId ? undefined : registered;
  }

  /** Which run took each request, so that its resolution goes to that run and no other. */
  const taken = new Map<unknown, Registered>();

  const handlers: CodexApprovalHandlers = {
    async commandExecution(params, context) {
      const registered = await owner(params.threadId, params.turnId);
      const handle = registered?.handlers.commandExecution;
      if (registered === undefined || handle === undefined) return 'decline';
      taken.set(context.requestId, registered);
      const answer = await handle(params, context);
      return registered.released ? 'decline' : answer;
    },
    async fileChange(params, context) {
      const registered = await owner(params.threadId, params.turnId);
      const handle = registered?.handlers.fileChange;
      if (registered === undefined || handle === undefined) return 'decline';
      taken.set(context.requestId, registered);
      const answer = await handle(params, context);
      return registered.released ? 'decline' : answer;
    },
    resolved(requestId) {
      const registered = taken.get(requestId);
      taken.delete(requestId);
      registered?.handlers.resolved?.(requestId);
    },
  };

  return {
    handlers,
    register(threadId, own) {
      // One thread has one running turn: only a route its run parked can be taken over.
      if (routes.get(threadId)?.parked === false) return undefined;
      const registered: Registered = {
        handlers: own,
        turn: Promise.withResolvers<string | undefined>(),
        released: false,
        parked: false,
      };
      routes.set(threadId, registered);
      return {
        get released() {
          return registered.released;
        },
        bindTurn: (turnId) => registered.turn.resolve(turnId),
        park() {
          if (!registered.released) registered.parked = true;
        },
        release() {
          if (registered.released) return;
          registered.released = true;
          registered.turn.resolve(undefined);
          // A later run on the same thread may already own the entry; only this route's own goes.
          if (routes.get(threadId) === registered) routes.delete(threadId);
        },
      };
    },
  };
}
