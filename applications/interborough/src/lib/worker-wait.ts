/**
 * What a run waits for its paired Worker for, as its page and its chat say it (COR-3671): the
 * task's own sentence, in the words the Bureau gives whoever is reading, and only while the run goes on.
 *
 * @module worker-wait
 */
import type { AgentSummary } from './bureau-client.ts';
import { isRunning, type TaskView } from './bureau-tasks.ts';

/**
 * How often a run is read again for its wait while the Bureau's feed is not live. While it is, the
 * host's `run.wait-changed` says that the wait began, changed or ended.
 */
export const WORKER_WAIT_READ_MILLISECONDS = 3_000;

/**
 * Whether a run of the agent `name` can wait for a paired Worker. One that isn't listed may, as its
 * file can be gone while its run goes on. `agents` is `undefined` until they were read.
 */
export function usesWorker(
  agents: readonly AgentSummary[] | undefined,
  name: string | null | undefined,
): boolean {
  if (agents === undefined || name === null || name === undefined) return false;
  const agent = agents.find((listed) => listed.name === name);
  return agent === undefined || agent.worker === true;
}

/** Whether a failed run ended at a request to its paired Worker, by the code the host gave the error. */
export function endedOnWorker(code: string | null | undefined): boolean {
  return code === 'ambiguous' || code?.startsWith('worker-') === true;
}

/** What `task` is waiting for its Worker for, or `undefined` when it waits for none. */
export function workerWaitOf(
  task: Pick<TaskView, 'status' | 'workflow' | 'waiting'> | undefined,
): string | undefined {
  return task !== undefined && isRunning(task) ? task.waiting?.message : undefined;
}
