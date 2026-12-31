/**
 * COR-3683 — the chat a start is judged against, once the run that ended last has its rows in it.
 *
 * A run's workflow settles before its chat records the end, and until then the chat lacks the
 * follow-ups the run took and its replies. A start compared with it would take a message the run
 * already answered for a new one. So a start waits for that save, and where there is none to wait
 * for (the host stopped, the save failed, another host has it) the rows come from the run's
 * transcript.
 *
 * @module ag-ui-ended-run
 */
import type { AgentSession } from '@lostgradient/operative';

import type { Bureau, BureauInternals } from '../bureau-types/facade.ts';
import { isDurableRunUnsettled } from '../durable-run-waits.ts';

/** What reading a chat after its ended run needs from the Bureau. */
export type EndedRunBureau = {
  readonly tasks: Pick<Bureau['tasks'], 'workflow'>;
  readonly contexts: Pick<Bureau['contexts'], 'get'>;
  readonly internals: Pick<BureauInternals, 'whenTaskRecorded' | 'saveEndedRunRows'>;
};

/** A chat a start may be compared with. */
export type ThreadToStartOn = {
  /** The chat as it stands now, or `undefined` when it was deleted during the wait. */
  readonly session: AgentSession | undefined;
  /**
   * Whether its last run was still going when the chat was read. Admission takes this answer and
   * does not ask again: a run that ends in between leaves rows the start was not compared with.
   */
  readonly live: boolean;
};

function runningRunOf(session: AgentSession | undefined): string | undefined {
  const runId = session?.metadata['lastRunId'];
  return typeof runId === 'string' && session?.metadata['lastRunStatus'] === 'running'
    ? runId
    : undefined;
}

/**
 * The chat `session` with every row of the run that ended last on it, read under the thread's
 * lease. It rejects when that cannot be told, and the caller answers as for a busy chat.
 */
export async function readAfterEndedRun(
  bureau: EndedRunBureau,
  session: AgentSession,
): Promise<ThreadToStartOn> {
  let current: AgentSession | undefined = session;
  let completed: string | undefined;
  for (;;) {
    const runId = runningRunOf(current);
    // Its rows are in the chat, although its end is not recorded there.
    if (current === undefined || runId === undefined || runId === completed) {
      return { session: current, live: false };
    }
    const durable = await bureau.tasks.workflow(runId);
    if (durable === undefined || durable === null) return { session: current, live: false };
    if (isDurableRunUnsettled(durable.status)) return { session: current, live: true };
    // This process's own save, however long it takes, and the settling of the input the run never
    // took: until then the next run is given that input, and a start that sends it again would hold
    // it twice. It rejects when the end is another's to save.
    await bureau.internals.whenTaskRecorded(runId).catch(() => undefined);
    current = await bureau.contexts.get(session.id);
    if (current !== undefined && runningRunOf(current) === runId) {
      await bureau.internals.saveEndedRunRows(current, runId);
      completed = runId;
      current = await bureau.contexts.get(session.id);
    }
  }
}
