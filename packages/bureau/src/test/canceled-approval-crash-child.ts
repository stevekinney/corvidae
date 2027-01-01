/**
 * COR-3728 — the host that dies around a cancel. On the store `argv[2]` describes (JSON) it asks for
 * an approval, does what `argv[4]` says and kills itself with SIGKILL. `argv[3]` is who cancels. It
 * prints the run, the chat, the review and what the canceler was told first, as JSON.
 *
 * - `ended`: cancels a run that ended on the approval, and dies once the cancel has answered.
 * - `going`: the same for a run that is still going, whose own end is never saved.
 * - `charging`: approves in a run that is still going, and dies while the tool runs.
 * - `canceled-charging`: approves, cancels while the tool runs, and dies there.
 * - `reserved-charging`: approves once the run has ended, for a charge that reserved something, and
 *   dies while the tool runs.
 * - `asked`: dies with a run that is still going and waits, on the chat `page-chat`.
 *
 * Not a test file: it is spawned by `canceled-approvals.slow.test.ts`.
 */
import { writeSync } from 'node:fs';

import { type CANCELERS, openCanceledApprovalHost } from './canceled-approval-host';
import type { EndedRunStore } from './ended-run-host';
import { savesSessionAs } from './session-input-fixtures';

const [, , store, canceler, state] = process.argv;
const goesOn = state === 'going' || state === 'charging' || state === 'asked';
const host = await openCanceledApprovalHost(JSON.parse(store!) as EndedRunStore, {
  goesOn,
  ...(state === 'reserved-charging' ? { released: [] } : {}),
  beforeCharge: async () => {
    die(state === 'canceled-charging' ? await cancel() : undefined);
  },
});
const asked = await host.ask(
  state === 'asked' ? 'page' : canceler === 'an A2A caller' ? 'a2a' : 'task',
);
await (goesOn ? host.modelWaits : host.bureau.internals.whenTaskRecorded(asked.runId));
if (state === 'going') host.seam.holdWrite(savesSessionAs('aborted'));
if (state === 'asked') die(undefined);
if (state?.endsWith('charging') === true) await host.decide(asked.review);
die(await cancel());

function cancel(): Promise<string> {
  return host.cancel(canceler as (typeof CANCELERS)[number], asked.runId);
}

function die(outcome: string | undefined): void {
  writeSync(1, JSON.stringify({ ...asked, outcome }));
  // No `dispose()`, deliberately: SIGKILL cannot be trapped, so nothing is flushed after this line.
  process.kill(process.pid, 'SIGKILL');
}
