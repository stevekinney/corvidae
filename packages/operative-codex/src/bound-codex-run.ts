import {
  CodexClientClosedError,
  CodexProcessExitedError,
  CodexRestartedError,
  isCredentialRejected,
  type CodexTurnEvent,
  type CodexTurnResult,
  type ThreadStartParams,
} from '@lostgradient/codex-app-server';
import { classifyProviderFailure, type ProviderFailureCode } from '@lostgradient/model-connections';

import type {
  CodexApprovalAnswer,
  CodexApprovalRequest,
  CodexApprovalRoute,
  CodexRoutedApproval,
} from './codex-approval-router.ts';
import type {
  BoundCodexTurn,
  CodexConnectionBinding,
  CodexLease,
  CodexRefusalReason,
} from './codex-connection-binding.ts';
import { RESULT_ITEM_LIMIT, summarizeItem, type CodexItemSummary } from './codex-items.ts';
import {
  DEFAULT_INTERRUPT_WAIT_MILLISECONDS,
  realInterruptTimer,
  type InterruptTimer,
} from './create-codex-delegation-tool.ts';

/** How a run ended. Exactly one is delivered, however many ways the run was asked to end. */
export type CodexRunOutcome =
  | {
      readonly status: 'completed';
      readonly threadId: string;
      readonly turnId: string;
      /** Codex's last completed message, or an empty string when it said none. */
      readonly message: string;
      readonly changedFiles: readonly string[];
      readonly items: readonly CodexItemSummary[];
      readonly truncatedItems?: number;
    }
  | {
      readonly status: 'failed';
      /** A stable code. Never a provider's message, which can repeat a credential. */
      readonly code: ProviderFailureCode;
      readonly threadId?: string;
      readonly turnId?: string;
    }
  | { readonly status: 'cancelled'; readonly threadId?: string; readonly turnId?: string }
  | { readonly status: 'refused'; readonly reason: CodexRefusalReason }
  | {
      readonly status: 'ended';
      readonly reason: 'abandoned' | 'disconnected' | 'not-resumable';
      readonly threadId?: string;
      readonly turnId?: string;
    };

/**
 * What `reconnect` did: `resumed` rejoined the turn, `not-lost` found nothing to rejoin, `refused`
 * ended the run because the host no longer authorizes it, and `ended` ended it for another reason.
 */
export type CodexReconnectResult = 'resumed' | 'not-lost' | 'refused' | 'ended';

/** One Codex turn under one connection revision. */
export interface CodexRun {
  /** The run's identifier, which approvals carry as `childId`. */
  readonly id: string;
  /** The thread and turn once the turn has started, or `undefined` when the run ended before it. */
  readonly started: Promise<{ readonly threadId: string; readonly turnId: string } | undefined>;
  /** Settles once with the run's only outcome, after the runtime has been released. */
  readonly settled: Promise<CodexRunOutcome>;
  /**
   * Settles when a recoverable run lost its client and waits for `reconnect` (or `cancel`). A run
   * that has not lost its client has a promise that stays pending.
   */
  readonly lost: Promise<void>;
  /** Asks Codex to stop and ends the run as `cancelled`. Safe to call again. */
  cancel(): Promise<void>;
  /**
   * Rejoins the daemon's turn on its original thread after the client went away. Authorization is
   * read again first, and the run is refused (and its turn left to the host) when the connection
   * was replaced or revoked meanwhile.
   */
  reconnect(): Promise<CodexReconnectResult>;
}

export interface CodexRunSpecification {
  readonly id: string;
  readonly binding: CodexConnectionBinding;
  readonly input: string;
  /** The thread the turn runs on: a new one, or the saved one named by `resume`. */
  readonly thread: { readonly resume?: string; readonly parameters: ThreadStartParams };
  /** Whether the run waits for `reconnect` when its client goes away, or fails at once. */
  readonly recoverable: boolean;
  /** Decides an approval. It receives no credential and names this run's account, child and turn. */
  readonly approve: (request: CodexApprovalRequest) => Promise<CodexApprovalAnswer>;
  /** Told of each completed item, once per item, as a summary. Never its output. */
  readonly onItem?: ((item: CodexItemSummary) => void) | undefined;
  readonly interruptWaitMilliseconds?: number | undefined;
  readonly interruptTimer?: InterruptTimer | undefined;
  /** Runs once when the run is over and its runtime is released. */
  readonly onSettled?: (() => void) | undefined;
}

/** A run that was refused before it began: it touched no host state and holds nothing. */
export function refusedCodexRun(id: string, reason: CodexRefusalReason): CodexRun {
  return {
    id,
    started: Promise.resolve(undefined),
    settled: Promise.resolve({ status: 'refused', reason }),
    lost: new Promise<void>(() => undefined),
    cancel: () => Promise.resolve(),
    reconnect: () => Promise.resolve('not-lost'),
  };
}

type RunState = 'running' | 'lost' | 'reconnecting';

const answers: readonly unknown[] = ['accept', 'decline', 'cancel'];

function isClientLoss(error: unknown): boolean {
  return (
    error instanceof CodexClientClosedError ||
    error instanceof CodexProcessExitedError ||
    error instanceof CodexRestartedError
  );
}

function codeOfResult(result: CodexTurnResult): ProviderFailureCode {
  if (isCredentialRejected(result)) return 'reauthorize';
  return result.status === 'interrupted' ? 'transient' : 'uncertain-completion';
}

/**
 * Starts one run. Every await on the way (the authorization, the connection, the thread, the turn,
 * an approval answer, a reconnect) is followed by a check that the run is still the one it was and
 * that the host still authorizes it; every terminal path goes through one `finish`, which releases
 * the client, the approval route and the tracked turn once.
 */
export function startCodexRun(specification: CodexRunSpecification): CodexRun {
  // Copied before the first await: the caller owns what it passed.
  const { id, binding, input, recoverable, approve } = specification;
  const threadParameters: ThreadStartParams = { ...specification.thread.parameters };
  const resumeThread = specification.thread.resume;
  const wait = specification.interruptWaitMilliseconds ?? DEFAULT_INTERRUPT_WAIT_MILLISECONDS;
  const timer = specification.interruptTimer ?? realInterruptTimer;
  const { runtime } = binding;

  const started = Promise.withResolvers<{ threadId: string; turnId: string } | undefined>();
  const outcome = Promise.withResolvers<CodexRunOutcome>();
  let lostSignal = Promise.withResolvers<void>();
  let terminal: Promise<CodexRunOutcome> | undefined;
  let cancelRequested = false;
  let state: RunState = 'running';
  let epoch: string | number | undefined;
  let lease: CodexLease | undefined;
  let route: CodexApprovalRoute | undefined;
  let tracked: ReturnType<CodexConnectionBinding['runtime']['turns']['track']> | undefined;
  let turn: BoundCodexTurn | undefined;
  let threadId: string | undefined;
  let revoking: Promise<void> | undefined;
  const interruptions = new WeakMap<BoundCodexTurn, Promise<void>>();
  const seen = new Set<string>();
  const items: CodexItemSummary[] = [];
  const changedFiles = new Set<string>();
  let truncatedItems = 0;
  let message = '';

  const ids = (): { threadId?: string; turnId?: string } => ({
    ...(threadId === undefined ? {} : { threadId }),
    ...(turn === undefined ? {} : { turnId: turn.id }),
  });

  /** The one terminal path. The first outcome wins and every later call returns it. */
  function finish(result: CodexRunOutcome): Promise<CodexRunOutcome> {
    if (terminal !== undefined) return terminal;
    const releasing = lease;
    terminal = (async () => {
      route?.release();
      tracked?.end();
      try {
        await releasing?.release();
      } finally {
        started.resolve(undefined);
        outcome.resolve(result);
        specification.onSettled?.();
      }
      return result;
    })();
    return terminal;
  }

  /** Takes a lease for the run, or releases it at once when the run ended while it was connecting. */
  function adopt(incoming: CodexLease): boolean {
    if (terminal !== undefined) {
      void incoming.release();
      return false;
    }
    lease = incoming;
    void (async () => {
      // Whether the client's end is a clean close or a failure, it is the end of this attempt.
      await incoming.client.closed.catch(() => undefined);
      await onLost(incoming);
    })();
    return true;
  }

  async function onLost(gone: CodexLease): Promise<void> {
    // A client we closed ourselves, or one an older attempt held, is not a loss of this run.
    if (terminal !== undefined || gone !== lease || gone.released) return;
    if (!recoverable) {
      await finish({ status: 'failed', code: 'runtime-unavailable', ...ids() });
      return;
    }
    if (state === 'running') {
      state = 'lost';
      lostSignal.resolve();
    }
  }

  /** Asks the turn to stop once, however many paths ask; the wait for its answer is bounded. */
  function interrupt(active: BoundCodexTurn): Promise<void> {
    let pending = interruptions.get(active);
    if (pending === undefined) {
      pending = (async () => {
        const waiting = new AbortController();
        try {
          await Promise.race([
            active.interrupt().catch(() => undefined),
            timer(wait, waiting.signal),
          ]);
        } finally {
          waiting.abort();
        }
      })();
      interruptions.set(active, pending);
    }
    return pending;
  }

  /** The connection was replaced, revoked or its epoch moved: stop Codex and end refused. */
  function revoke(reason: CodexRefusalReason): Promise<void> {
    revoking ??= (async () => {
      if (turn !== undefined && state === 'running') await interrupt(turn);
      await finish({ status: 'refused', reason });
    })();
    return revoking;
  }

  async function fail(error: unknown): Promise<void> {
    if (terminal !== undefined) return;
    await finish({ status: 'failed', code: classifyProviderFailure(error), ...ids() });
  }

  async function decide(routed: CodexRoutedApproval): Promise<CodexApprovalAnswer> {
    if (terminal !== undefined) return 'decline';
    let answer: unknown;
    try {
      answer = await approve({
        account: binding.account,
        connectionId: binding.connectionId,
        revision: binding.revision,
        childId: id,
        ...routed,
      });
    } catch {
      return 'decline';
    }
    if (terminal !== undefined || !answers.includes(answer)) return 'decline';
    if (answer !== 'accept') return answer as CodexApprovalAnswer;
    // The person may have answered long after the connection was replaced or revoked.
    const check = await binding.check(epoch);
    if (terminal !== undefined) return 'decline';
    if (!check.ok) {
      void revoke(check.reason);
      return 'decline';
    }
    return 'accept';
  }

  function collect(event: CodexTurnEvent): void {
    if (event.method !== 'item/completed') return;
    const { item } = event.params;
    // The same item delivered twice is one item.
    if (seen.has(item.id)) return;
    seen.add(item.id);
    const summary = summarizeItem(item);
    if (items.length < RESULT_ITEM_LIMIT) items.push(summary);
    else truncatedItems += 1;
    if (item.type === 'agentMessage') message = item.text;
    if (item.type === 'fileChange' && item.status === 'completed') {
      for (const change of item.changes) changedFiles.add(change.path);
    }
    try {
      specification.onItem?.(summary);
    } catch {
      // A listener that throws must not end the run.
    }
  }

  async function settleTurn(result: CodexTurnResult, active: BoundCodexTurn): Promise<void> {
    if (result.status === 'completed') {
      await finish({
        status: 'completed',
        threadId: active.threadId,
        turnId: active.id,
        message,
        changedFiles: [...changedFiles],
        items: [...items],
        ...(truncatedItems === 0 ? {} : { truncatedItems }),
      });
    } else if (result.status === 'interrupted' && revoking !== undefined) {
      // The host revoked the run and stopped the turn: the revocation, not the stop, is its end.
      await revoking;
    } else if (result.status === 'interrupted' && cancelRequested) {
      await finish({ status: 'cancelled', ...ids() });
    } else {
      await finish({ status: 'failed', code: codeOfResult(result), ...ids() });
    }
  }

  async function consume(active: BoundCodexTurn, owner: CodexLease): Promise<void> {
    let result: CodexTurnResult;
    try {
      for await (const event of active) {
        if (terminal !== undefined || owner !== lease) return;
        collect(event);
      }
      result = await active.result;
    } catch (error) {
      // An attempt that is no longer the run's must not settle it.
      if (terminal !== undefined || owner !== lease) return;
      if (owner.released || isClientLoss(error)) await onLost(owner);
      else await fail(error);
      return;
    }
    if (terminal !== undefined || owner !== lease) return;
    await settleTurn(result, active);
  }

  async function begin(): Promise<void> {
    if (cancelRequested) {
      await finish({ status: 'cancelled' });
      return;
    }
    const checked = await binding.check();
    if (terminal !== undefined) return;
    if (!checked.ok) {
      await finish({ status: 'refused', reason: checked.reason });
      return;
    }
    epoch = checked.epoch;
    const leased = await binding.lease();
    if (!leased.ok) {
      await finish({ status: 'refused', reason: leased.reason });
      return;
    }
    if (!adopt(leased.lease)) return;
    const owner = leased.lease;
    const thread =
      resumeThread === undefined
        ? await owner.client.startThread(threadParameters)
        : await owner.client.resumeThread(resumeThread, threadParameters);
    if (terminal !== undefined) return;
    threadId = thread.id;
    const claimed = runtime.approvals.register(thread.id, decide);
    if (claimed === undefined) {
      await finish({ status: 'refused', reason: 'thread-busy' });
      return;
    }
    route = claimed;
    // Authorization is read again here, immediately before the turn is created.
    const dispatched = await binding.dispatch(() => thread.startTurn(input), epoch);
    if (terminal !== undefined) return;
    if (!dispatched.ok) {
      await finish(
        dispatched.failure === undefined
          ? { status: 'refused', reason: dispatched.reason }
          : { status: 'failed', code: dispatched.failure, ...ids() },
      );
      return;
    }
    turn = dispatched.value;
    claimed.bindTurn(turn.id);
    const following = runtime.turns.track(turn);
    tracked = following;
    void (async () => {
      const ended = await following.settled;
      if (ended.kind === 'ended') await finish({ status: 'ended', reason: ended.reason, ...ids() });
    })();
    started.resolve({ threadId: thread.id, turnId: turn.id });
    // And once more now that the turn exists: a change during the start stops it.
    const after = await binding.check(epoch);
    if (terminal !== undefined) return;
    if (!after.ok) {
      await revoke(after.reason);
      return;
    }
    await consume(turn, owner);
  }

  async function reconnect(): Promise<CodexReconnectResult> {
    if (!recoverable || terminal !== undefined || state !== 'lost' || turn === undefined) {
      return 'not-lost';
    }
    state = 'reconnecting';
    const original = { threadId, turnId: turn.id };
    const checked = await binding.check(epoch);
    if (terminal !== undefined) return 'ended';
    if (!checked.ok) {
      await finish({ status: 'refused', reason: checked.reason });
      return 'refused';
    }
    const leased = await binding.lease({ reattach: true });
    if (!leased.ok) {
      await finish({ status: 'refused', reason: leased.reason });
      return 'refused';
    }
    if (!adopt(leased.lease)) return 'ended';
    const owner = leased.lease;
    let captured: BoundCodexTurn | undefined;
    await runtime.turns.recover({
      resumeActiveTurn: async (resumedThread, resumedTurn) => {
        const resumed = await owner.client.resumeActiveTurn(resumedThread, resumedTurn);
        // Only the turn this run started, on the thread it started on, is this run's.
        if (resumedThread === original.threadId && resumedTurn === original.turnId) {
          captured = resumed;
        }
        return resumed;
      },
    });
    if (terminal !== undefined) return 'ended';
    if (captured === undefined) {
      await finish({ status: 'ended', reason: 'not-resumable', ...ids() });
      return 'ended';
    }
    turn = captured;
    const after = await binding.check(epoch);
    if (terminal !== undefined) return 'ended';
    if (!after.ok) {
      await revoke(after.reason);
      return 'refused';
    }
    state = 'running';
    lostSignal = Promise.withResolvers<void>();
    void consume(captured, owner);
    return 'resumed';
  }

  async function cancel(): Promise<void> {
    cancelRequested = true;
    if (terminal !== undefined) {
      await terminal;
      return;
    }
    // A turn that is already running is asked to stop; before that there is nothing to stop.
    if (turn !== undefined && state === 'running') await interrupt(turn);
    await finish({ status: 'cancelled', ...ids() });
  }

  void begin().catch(fail);

  return {
    id,
    started: started.promise,
    settled: outcome.promise,
    get lost() {
      return lostSignal.promise;
    },
    cancel,
    reconnect,
  };
}
