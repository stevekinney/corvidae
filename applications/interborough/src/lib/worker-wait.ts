/**
 * What a run waits for its paired Worker for, as its page and its chat say it (COR-3671): the
 * task's own sentence, in the words the Bureau gives whoever is reading, and only while the run goes on.
 *
 * @module worker-wait
 */
import { isRunning, type TaskView } from './bureau-tasks.ts';

/**
 * How often a run that is going on is read again for its wait. The wait is the state of the Worker at
 * the time of the read, kept nowhere, so nothing announces that it began, changed or ended.
 */
export const WORKER_WAIT_READ_MILLISECONDS = 3_000;

/** What `task` is waiting for its Worker for, or `undefined` when it waits for none. */
export function workerWaitOf(
  task: Pick<TaskView, 'status' | 'workflow' | 'waiting'> | undefined,
): string | undefined {
  return task !== undefined && isRunning(task) ? task.waiting?.message : undefined;
}
