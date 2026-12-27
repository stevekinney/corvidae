import {
  CodexClientClosedError,
  CodexProcessExitedError,
  CodexRestartedError,
  isCredentialRejected,
  type CodexApprovalHandlers,
  type CodexAppServerOptions,
  type CodexTrackedTurn,
} from '@lostgradient/codex-app-server';
import {
  classifyProviderFailure,
  ProviderFailure,
  type ProviderFailureCode,
} from '@lostgradient/model-connections';

import type { CodexApprovalRoute } from './codex-approval-router.ts';
import type {
  BoundCodexClient,
  BoundCodexThread,
  BoundCodexTurn,
  CodexConnectionBinding,
  CodexLease,
  CodexRefusalReason,
} from './codex-connection-binding.ts';
import {
  DEFAULT_INTERRUPT_WAIT_MILLISECONDS,
  realInterruptTimer,
  type InterruptTimer,
} from './create-codex-delegation-tool.ts';
import { CodexConnectionRefusedError } from './errors.ts';

/** What a host passes to hold the existing runners to one authorized connection. */
export interface CodexBoundStartsOptions {
  /** The connection revision, account and billing source every client the runners open is held to. */
  readonly binding: CodexConnectionBinding;
  /** How long a stop waits for Codex to answer `turn/interrupt`. Defaults to five seconds. */
  readonly interruptWaitMilliseconds?: number | undefined;
  /** The wait itself, replaceable by a test. Defaults to a real timer. */
  readonly interruptTimer?: InterruptTimer | undefined;
}

/**
 * The functions that hold `createCodexSessionRunner` and `createCodexDelegationTool` to one
 * authorized connection revision. They are the runners' own injection points: nothing else of a
 * runner changes, so each mode keeps one runner path with its registry, journal, events and
 * checkpoints.
 */
export interface CodexBoundStarts {
  /**
   * Opens one client under the binding, for the runner's `start` (and `connectTurn`) option.
   * Authorization is read first and refuses with {@link CodexConnectionRefusedError}; the client
   * the runner gets guards every thread, turn and approval after it.
   */
  start(options: CodexAppServerOptions): Promise<BoundCodexClient>;
  /**
   * Opens one client that rejoins a saved turn, for the runner's `reconnectTurn` option. The turn
   * is rejoined through the host's registry, so an approval asked again after the reattach shares
   * its first answer, and only the saved thread and turn are rejoined.
   */
  reconnect(
    options: CodexAppServerOptions,
  ): Promise<Pick<BoundCodexClient, 'resumeActiveTurn' | 'close'>>;
}

function isClientLoss(error: unknown): boolean {
  return (
    error instanceof CodexClientClosedError ||
    error instanceof CodexProcessExitedError ||
    error instanceof CodexRestartedError
  );
}

/**
 * Builds the `start` and `reconnect` functions that hold a runner to `binding`. Every client they
 * open is guarded the same way: the host is asked again right before a turn is created or rejoined
 * and again once it exists, after an approval is answered, and on every send, so a connection the
 * host replaced, revoked or moved to another epoch stops the turn and ends the call refused. The
 * client is released exactly once on every path, and a turn that arrives after its call ended is
 * stopped while its client still exists.
 */
export function createCodexBoundStarts(options: CodexBoundStartsOptions): CodexBoundStarts {
  const { binding } = options;
  const wait = options.interruptWaitMilliseconds ?? DEFAULT_INTERRUPT_WAIT_MILLISECONDS;
  const timer = options.interruptTimer ?? realInterruptTimer;
  const { runtime } = binding;

  async function connect(
    runner: CodexAppServerOptions,
    reattach: boolean,
  ): Promise<BoundCodexClient> {
    // Copied before the first await: the runner owns what it passed.
    const approvals: CodexApprovalHandlers | undefined = runner.approvals;
    const checked = await binding.check();
    if (!checked.ok) throw new CodexConnectionRefusedError(checked.reason);
    const leased = await binding.lease(reattach ? { reattach: true } : undefined);
    if (!leased.ok) throw leased.startFailure ?? new CodexConnectionRefusedError(leased.reason);
    return guard(leased.lease, approvals);
  }

  function guard(
    lease: CodexLease,
    approvals: CodexApprovalHandlers | undefined,
  ): BoundCodexClient {
    const { client } = lease;
    let closed = false;
    let ended = false;
    const finished = new Set<string>();
    let refusal: CodexRefusalReason | undefined;
    let creating: Promise<void> | undefined;
    const routes = new Map<string, CodexApprovalRoute>();
    const live = new Map<string, BoundCodexTurn>();
    const tracked: CodexTrackedTurn[] = [];
    const interruptions = new WeakMap<BoundCodexTurn, Promise<void>>();
    const markEnded = (): void => {
      ended = true;
    };
    void client.closed.then(markEnded, markEnded);

    const assertOpen = (): void => {
      if (closed) throw new CodexClientClosedError();
    };
    const refused = (): CodexConnectionRefusedError =>
      new CodexConnectionRefusedError(refusal ?? 'runtime-unavailable');

    /** Asks the turn to stop once, however many paths ask; the wait for its answer is bounded. */
    function stop(
      turn: BoundCodexTurn,
      requestOptions?: Parameters<BoundCodexTurn['interrupt']>[0],
    ) {
      let pending = interruptions.get(turn);
      if (pending === undefined) {
        pending = (async () => {
          const waiting = new AbortController();
          try {
            await Promise.race([
              turn.interrupt(requestOptions).catch(() => undefined),
              timer(wait, waiting.signal),
            ]);
          } finally {
            waiting.abort();
          }
        })();
        interruptions.set(turn, pending);
      }
      return pending;
    }

    /** The host no longer authorizes the call: stop its turns, and end it refused. */
    function revoke(reason: CodexRefusalReason): void {
      refusal ??= reason;
      for (const turn of live.values()) void stop(turn);
    }

    /**
     * Whether an approval may still be answered: the host has not refused the call. Whether the call
     * is still open is the route's business, not this check's: releasing a route (a cancelled or
     * finished call) declines its requests and its late answers, and a parked route stays open.
     */
    const answerable = (): boolean => refusal === undefined;

    async function answered<Answer>(answer: Answer): Promise<Answer | 'decline'> {
      if (!answerable()) return 'decline';
      if (answer === 'decline' || answer === 'cancel') return answer;
      // The person may have answered long after the connection was replaced or revoked.
      const checked = await binding.check();
      if (!answerable()) return 'decline';
      if (!checked.ok) {
        revoke(checked.reason);
        return 'decline';
      }
      return answer;
    }

    const handlers: CodexApprovalHandlers = {
      resolved: (requestId) => approvals?.resolved?.(requestId),
      async commandExecution(params, context) {
        if (!answerable()) return 'decline';
        const answer = await approvals?.commandExecution?.(params, context);
        return answered(answer ?? 'decline');
      },
      async fileChange(params, context) {
        if (!answerable()) return 'decline';
        const answer = await approvals?.fileChange?.(params, context);
        return answered(answer ?? 'decline');
      },
    };

    function routeFor(threadId: string): CodexApprovalRoute {
      const existing = routes.get(threadId);
      if (existing !== undefined) return existing;
      const route = runtime.approvals.register(threadId, handlers);
      if (route === undefined) throw new CodexConnectionRefusedError('thread-busy');
      routes.set(threadId, route);
      return route;
    }

    /** The turn as the runner sees it: a revocation reaches it as the refusal, not as a stop. */
    function view(turn: BoundCodexTurn, recorded: Promise<void>): BoundCodexTurn {
      live.set(turn.id, turn);
      // The turn settles for the runner only after the host has its failure record, if it has one.
      const result = turn.result.then(
        async (outcome) => {
          finished.add(turn.id);
          await recorded;
          if (refusal !== undefined) throw refused();
          return outcome;
        },
        async (error: unknown) => {
          await recorded;
          throw error;
        },
      );
      result.catch(() => undefined);
      return {
        id: turn.id,
        threadId: turn.threadId,
        result,
        interrupt: (requestOptions) => stop(turn, requestOptions),
        steer: async (message, requestOptions) => {
          assertOpen();
          // A follow-up message is new input to the connection: the host is asked again first, and a
          // change goes the same way as any other revocation (the turn is stopped, the call refused).
          const checked = await binding.check();
          if (!checked.ok) {
            revoke(checked.reason);
            throw refused();
          }
          if (refusal !== undefined) throw refused();
          assertOpen();
          return turn.steer(message, requestOptions);
        },
        async *[Symbol.asyncIterator]() {
          // A stream that fails reaches the runner only after the host has its failure record, since a
          // runner that sees the failure here may never read the result. A consumer that stops early
          // is not held back by it. A stream that ends cleanly is followed by the (gated) result.
          try {
            yield* turn;
          } catch (error) {
            await recorded;
            throw error;
          }
          if (refusal !== undefined) throw refused();
        },
      };
    }

    /** Authorization read once the turn exists: a change during the start stops it. */
    async function confirm(turn: BoundCodexTurn, recorded: Promise<void>): Promise<BoundCodexTurn> {
      const checked = await binding.check();
      if (!checked.ok || closed) {
        if (!checked.ok) revoke(checked.reason);
        await stop(turn);
        if (closed && checked.ok) throw new CodexClientClosedError();
        throw refused();
      }
      return view(turn, recorded);
    }

    /**
     * The failure the provider gave a turn that has settled, or `undefined` when it gave none. A
     * turn this call asked to stop (a person's cancel, or the host's refusal, which stops it) and a
     * client that went away are not the provider's failure: they are a decision or the lifecycle.
     */
    async function failureOf(turn: BoundCodexTurn): Promise<ProviderFailureCode | undefined> {
      let failure: ProviderFailureCode | undefined;
      try {
        const result = await turn.result;
        if (result.status === 'failed') {
          failure = isCredentialRejected(result) ? 'reauthorize' : 'uncertain-completion';
        } else if (result.status === 'interrupted') {
          failure = 'transient';
        }
      } catch (error) {
        if (!isClientLoss(error)) failure = classifyProviderFailure(error);
      }
      return interruptions.has(turn) ? undefined : failure;
    }

    /**
     * Keeps the host's admitted operation open until the turn settles, so a failure that arrives
     * after the turn exists is reported to the host's failure record by admission itself, before
     * the turn settles for the runner. Resolves when that is done; a refusal here is the runner's
     * business through `confirm`, not a second report.
     */
    async function outlast(turn: BoundCodexTurn): Promise<void> {
      const failure = await failureOf(turn);
      if (failure !== undefined) throw new ProviderFailure(failure);
    }

    function wrapThread(thread: BoundCodexThread): BoundCodexThread {
      return {
        id: thread.id,
        async startTurn(input, parameters, requestOptions) {
          assertOpen();
          const route = routeFor(thread.id);
          // Authorization is read again here, immediately before the turn is created. The callback
          // returns for an ended call or a lost client and never throws for them: a throw is
          // recorded with the host as a provider failure and would spend its selection.
          const created = Promise.withResolvers<BoundCodexTurn>();
          const creation = binding.dispatch(async () => {
            if (closed) return undefined;
            try {
              const turn = await thread.startTurn(input, parameters, requestOptions);
              if (closed) {
                // The call ended while the turn was being created: stop it while the client exists.
                await stop(turn);
                return undefined;
              }
              created.resolve(turn);
              // The admitted operation stays open until the turn settles, so a failure that comes
              // later reaches the host's failure record, as one at creation does.
              await outlast(turn);
              return turn;
            } catch (error) {
              // A cancel ends the request itself: a decision, like a lost client, and nothing the
              // host's selection is spent on.
              if (closed || isClientLoss(error) || requestOptions?.signal?.aborted === true) {
                return undefined;
              }
              throw error;
            }
          });
          const recorded = creation.then(() => undefined);
          // The call is being created until the turn exists or the operation ended without one.
          creating = Promise.race([created.promise, creation]).then(
            () => undefined,
            () => undefined,
          );
          const first = await Promise.race([
            created.promise.then((turn) => ({ turn })),
            creation.then((dispatched) => ({ dispatched })),
          ]);
          if ('dispatched' in first && !first.dispatched.ok) {
            throw new CodexConnectionRefusedError(
              first.dispatched.reason,
              first.dispatched.failure,
            );
          }
          const turn =
            'turn' in first ? first.turn : first.dispatched.ok ? first.dispatched.value : undefined;
          if (turn === undefined) {
            requestOptions?.signal?.throwIfAborted();
            throw new CodexClientClosedError();
          }
          route.bindTurn(turn.id);
          tracked.push(runtime.turns.track(turn));
          return confirm(turn, recorded);
        },
      };
    }

    async function authorized(): Promise<void> {
      assertOpen();
      const checked = await binding.check();
      if (!checked.ok) throw new CodexConnectionRefusedError(checked.reason);
      assertOpen();
    }

    /** Releases the client. Safe to call again: the lease closes the client once. */
    async function release(bounds?: { readonly deadline?: Promise<unknown> }): Promise<void> {
      closed = true;
      // A client that ended by itself with its turn still running leaves the turn to be rejoined:
      // the host's registry holds it as lost, and its pending approvals stay answerable. Closing a
      // client this call still held ends the call's own turns and its routes.
      const parked =
        ended && refusal === undefined && [...live.keys()].some((turn) => !finished.has(turn));
      for (const route of routes.values()) {
        if (parked) route.park();
        else route.release();
      }
      if (!ended) for (const turn of tracked) turn.end();
      try {
        if (creating !== undefined) {
          const waiting = new AbortController();
          try {
            await Promise.race([creating, bounds?.deadline ?? timer(wait, waiting.signal)]);
          } finally {
            waiting.abort();
          }
        }
      } finally {
        await lease.release();
      }
    }

    return {
      ...(client.billing === undefined ? {} : { billing: client.billing }),
      closed: client.closed,
      close: release,
      async startThread(parameters, requestOptions) {
        await authorized();
        const thread = await client.startThread(parameters, requestOptions);
        assertOpen();
        return wrapThread(thread);
      },
      async resumeThread(threadId, parameters, requestOptions) {
        await authorized();
        const thread = await client.resumeThread(threadId, parameters, requestOptions);
        assertOpen();
        return wrapThread(thread);
      },
      async forkThread(threadId, parameters, requestOptions) {
        await authorized();
        return client.forkThread(threadId, parameters, requestOptions);
      },
      async resumeActiveTurn(threadId, turnId, requestOptions) {
        await authorized();
        const route = routeFor(threadId);
        let captured: BoundCodexTurn | undefined;
        let asked = false;
        // Only the saved thread and turn are rejoined: the registry's other lost turns stay open
        // for their own calls and their own authorization.
        const rejoined = await runtime.turns.recover(
          {
            resumeActiveTurn: async (resumedThread, resumedTurn) => {
              asked = true;
              captured = await client.resumeActiveTurn(resumedThread, resumedTurn, requestOptions);
              return captured;
            },
          },
          { threadId, turnId },
        );
        // This call now owns the rejoined record: ending the call ends it, so a rejoined turn whose
        // interrupt fails does not stay open and refuse the next start as `turns-active`.
        tracked.push(...rejoined);
        if (!asked) {
          // The registry holds no lost record of it (the host restarted): rejoin it directly.
          captured = await client.resumeActiveTurn(threadId, turnId, requestOptions);
          if (captured !== undefined) tracked.push(runtime.turns.track(captured));
        }
        if (captured === undefined) {
          route.release();
          routes.delete(threadId);
          return undefined;
        }
        assertOpen();
        route.bindTurn(captured.id);
        // A rejoined turn is held to the host the same way: its later failure is recorded too.
        const rejoinedTurn = captured;
        const recorded = binding.dispatch(() => outlast(rejoinedTurn)).then(() => undefined);
        return confirm(captured, recorded);
      },
    };
  }

  return {
    start: (runner) => connect(runner, false),
    reconnect: (runner) => connect(runner, true),
  };
}
