import type { RuntimeServices } from '@lostgradient/lifecycle';
import {
  type AgentSession,
  type CheckpointStore,
  isFailureFinishReason,
  type SessionStore,
  type SessionSummary,
} from '@lostgradient/operative';
import type { RegistryAgnosticEngine } from '@lostgradient/weft';
import {
  Conversation,
  type ConversationHistory,
  createConversationHistory,
  getOwn,
} from 'conversationalist';
import { appendConversationMessages } from './provider-resolution.ts';
import type { DiagnosticSink } from './bureau-types/options';
import { BureauError } from './bureau-errors.ts';
import { isJsonObject } from './approval-state-records';
import { committedFireApprovalIds } from './scheduled-fire-review-state';
import { serializeUnknownError } from './serialization';

export function reservedStartCapability(
  durable: { engine: RegistryAgnosticEngine } | undefined,
  ownership: { ownership?: string | undefined } | undefined,
) {
  const engine = durable?.engine;
  const reservedStartsSupported = engine !== undefined && ownership?.ownership !== 'none';
  return {
    reservedStartsSupported,
    async reserveStartClaim(runId: string) {
      if (!reservedStartsSupported || !engine)
        throw new BureauError(
          'Reserved starts require durable workflow-lease ownership',
          'CONFLICT',
        );
      return engine.reserveStartClaim(runId);
    },
  };
}

/** What {@link endedReviewSessionOrListed} reads and writes. */
interface EndedReviewStores {
  readonly sessions: SessionStore;
  readonly engine: RegistryAgnosticEngine;
  readonly checkpoints: CheckpointStore;
  readonly runtime: RuntimeServices;
  readonly diagnose: DiagnosticSink;
}

/**
 * The session a boot reads its approvals from. A run ends in the engine before its session says so,
 * and a host can stop between the two: the session still reads `running`, and no recovery takes an
 * ended run up, so nothing but this read would list its approval. The end is written here, so the
 * boot restores the approval as any ended run's. One session that cannot be read is reported and
 * left as it was listed, and the others are still restored.
 */
export async function endedReviewSessionOrListed(
  listed: SessionSummary,
  stores: EndedReviewStores,
): Promise<AgentSession | SessionSummary> {
  try {
    return (await recordEndOfReviewSession(listed, stores)) ?? listed;
  } catch (error) {
    stores.diagnose({
      level: 'error',
      scope: 'approval-recovery',
      message: `[bureau] Could not record the end of the run session "${listed.id}" waits on, so its tool approvals are not restored this boot: ${serializeUnknownError(error)}`,
      cause: error,
    });
    return listed;
  }
}

/** The rows of `history` that wait on an approval, as a merge base: the session's copy of one stays. */
function waitingRowsOf(history: ConversationHistory): ConversationHistory {
  const waiting = history.ids.flatMap((id) => {
    const message = getOwn(history.messages, id);
    return message?.toolResult?.outcome === 'action_required' ? [[id, message] as const] : [];
  });
  return {
    ...createConversationHistory({ id: history.id }),
    ids: waiting.map(([id]) => id),
    messages: Object.fromEntries(waiting),
  };
}

/** Whether the session says its run `runId` is going on while it holds an approval of it. */
function waitsOnRunningRun(metadata: SessionSummary['metadata'], runId: string): boolean {
  const overrides = metadata['pendingApprovalOverrides'];
  return (
    metadata['lastRunId'] === runId &&
    metadata['lastRunStatus'] === 'running' &&
    isJsonObject(overrides) &&
    Object.keys(overrides).some((id) => id.startsWith(`approval:${runId}:`))
  );
}

async function recordEndOfReviewSession(
  listed: SessionSummary,
  { sessions, engine, checkpoints, runtime }: EndedReviewStores,
): Promise<AgentSession | undefined> {
  const runId = listed.metadata['lastRunId'];
  if (typeof runId !== 'string' || !waitsOnRunningRun(listed.metadata, runId)) return undefined;
  const workflow = await engine.get(runId);
  if (
    !workflow ||
    workflow.status !== 'completed' ||
    workflow.type !== 'agentRun' ||
    !workflow.input ||
    typeof workflow.input !== 'object' ||
    !Object.hasOwn(workflow.input, 'sessionId') ||
    !Object.hasOwn(workflow.input, 'runId') ||
    (workflow.input as { sessionId?: unknown }).sessionId !== listed.id ||
    (workflow.input as { runId?: unknown }).runId !== runId
  )
    return undefined;
  const original = await sessions.load(listed.id);
  if (!original || original.metadata['lastRunId'] !== runId) return undefined;
  // The host that ran it may still be closing, and its own save has landed since the listing.
  if (!waitsOnRunningRun(original.metadata, runId)) return original;
  const snapshot = await checkpoints.loadConversation(runId, { strict: true });
  if (!snapshot) return undefined;
  const conversationHistory = Conversation.from(snapshot, { runtime }).current;
  // Strict: a step skipped as unreadable is an approval taken for one no step asks for.
  const asked = committedFireApprovalIds(
    runId,
    await checkpoints.loadSteps(runId, { strict: true }),
  );
  const result = workflow.result as
    { finishReason?: unknown; errorMessage?: unknown } | null | undefined;
  const finishReason = typeof result?.finishReason === 'string' ? result.finishReason : undefined;
  const lastRunStatus =
    finishReason === 'aborted'
      ? 'aborted'
      : isFailureFinishReason(finishReason)
        ? 'error'
        : 'completed';
  const record = () =>
    sessions.update(
      listed.id,
      (session) => {
        if (
          !session ||
          session.incarnation !== original.incarnation ||
          !waitsOnRunningRun(session.metadata, runId)
        )
          return undefined;
        const overrides = session.metadata['pendingApprovalOverrides'];
        return {
          ...session,
          // The run's rows are the newest there are, but for an answer given meanwhile to a question
          // of an earlier run.
          conversationHistory: appendConversationMessages(
            session.conversationHistory,
            conversationHistory,
            waitingRowsOf(conversationHistory),
          ),
          metadata: {
            ...session.metadata,
            pendingApprovalOverrides: Object.fromEntries(
              Object.entries(isJsonObject(overrides) ? overrides : {}).filter(
                ([id]) => !id.startsWith(`approval:${runId}:`) || asked.has(id),
              ),
            ),
            lastRunStatus,
            ...(finishReason === undefined ? {} : { lastFinishReason: finishReason }),
            ...(lastRunStatus === 'error' && typeof result?.errorMessage === 'string'
              ? { lastError: result.errorMessage }
              : {}),
          },
        };
      },
      // The approval was asked when the session was last saved, not at this boot.
      { refreshActivity: false },
    );
  let failure: { readonly error: unknown } | undefined;
  try {
    await record();
  } catch (error) {
    failure = { error };
  }
  // Read back: the write may have landed though it failed, or lost to the closing host's own save.
  const recorded = await sessions.load(listed.id);
  if (
    recorded?.incarnation === original.incarnation &&
    recorded.metadata['lastRunId'] === runId &&
    recorded.metadata['lastRunStatus'] !== 'running'
  )
    return recorded;
  if (failure !== undefined) throw failure.error;
  return undefined;
}
