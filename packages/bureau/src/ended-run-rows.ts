/**
 * COR-3683 — the rows of a run whose workflow has settled and whose end its chat never saved: the
 * host stopped in between, every attempt at the save failed, or another host is still about to
 * make it. The run's transcript holds them all. It is one record the run overwrites as it goes, so
 * the engine's checkpoint pruning (`retention.checkpoints`) takes nothing from it.
 */
import type { RuntimeServices } from '@lostgradient/lifecycle';
import type { AgentSession, CheckpointStore } from '@lostgradient/operative';
import { Conversation } from 'conversationalist';

import type { createSessionPersistence } from './bureau-session-persistence';

/**
 * Builds the function that adds to a chat the rows its ended run left in its transcript, by row ID.
 *
 * Only rows are written. How the run ended stays the run's own save to record, which can still land
 * after this one on another host, and an approval the run is waiting for keeps its record.
 *
 * It rejects when storage cannot be read. A transcript that is gone, or that holds no conversation,
 * adds nothing: were it to reject, no start could ever get past it.
 */
export function createEndedRunRows(dependencies: {
  readonly durable:
    { readonly checkpointStore: Pick<CheckpointStore, 'loadConversation'> } | undefined;
  readonly saveSession: ReturnType<typeof createSessionPersistence>['saveSession'];
  readonly runtime: RuntimeServices;
}): (session: AgentSession, runId: string) => Promise<void> {
  const { durable, saveSession, runtime } = dependencies;
  return async (session, runId) => {
    const snapshot = await durable?.checkpointStore.loadConversation(runId);
    if (snapshot === undefined || snapshot === null) return;
    let conversation: Conversation;
    try {
      conversation = Conversation.from(snapshot, { runtime });
    } catch {
      // Damaged, which no later read repairs: as good as gone.
      return;
    }
    const stored = new Set(session.conversationHistory.ids);
    if (conversation.current.ids.every((id) => stored.has(id))) return;
    // Fenced to the chat the run was read from. With its own rows as the base, the save adds the
    // rows the chat lacks and leaves the ones it has.
    await saveSession(
      session.id,
      conversation,
      {},
      undefined,
      conversation.current,
      session.incarnation,
      runId,
    );
  };
}
