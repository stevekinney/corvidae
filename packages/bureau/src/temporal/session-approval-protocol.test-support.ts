/**
 * The lines the tool-approval scenario and its test exchange, so the test, which may start
 * processes through the hang guard, starts and kills the Activity Workers the scenario asks for.
 */

/** The line prefix, followed by the Worker's arguments as JSON, on which the scenario asks. */
export const APPROVAL_WORKER_START = 'approval-worker-start ';
/** The line on which the scenario asks the test to kill the Worker it started last. */
export const APPROVAL_WORKER_KILL = 'approval-worker-kill';
/** The line the test answers either request with once it is done. */
export const APPROVAL_WORKER_DONE = 'approval-worker-done';
/** The prefix of each line naming a test the scenario verified. */
export const APPROVAL_VERIFIED = 'verified: ';
