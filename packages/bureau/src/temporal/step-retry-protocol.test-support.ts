/**
 * The lines the step-retry scenario and its test exchange, so the test, which may start processes
 * through the hang guard, starts the crashing Worker the scenario asks for.
 */

/** The line prefix, followed by the Worker's arguments as JSON, on which the scenario asks. */
export const CRASH_WORKER_REQUEST = 'crash-worker ';
/** The line the test answers with once that Worker died by SIGKILL. */
export const CRASH_WORKER_KILLED = 'crash-worker-killed';
