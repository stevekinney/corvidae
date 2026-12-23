/**
 * COR-3235 — the run a model call that is not one of its steps is made for: a compaction's summary,
 * a goal's judge, a scorer, the `decide` tool. A host that judges a call by who shaped its run reads
 * `GenerateContext.runId`, and these calls build their own request, so it is carried beside them.
 * Only Bureau sets it, around work it started for that run: no caller can name a run to be judged as.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import type { GenerateFunction } from '@lostgradient/operative';

const runs = new AsyncLocalStorage<string>();

/** Runs `work`, whose model calls that name no run are made for run `runId`. */
export function duringRun<Result>(runId: string, work: () => Result): Result {
  return runs.run(runId, work);
}

/** `generate`, told the run of the work it is called in when the request names none. */
export function forCurrentRun(generate: GenerateFunction): GenerateFunction {
  return (context) => {
    const runId = runs.getStore();
    return generate(
      runId === undefined || context.runId !== undefined ? context : { ...context, runId },
    );
  };
}
