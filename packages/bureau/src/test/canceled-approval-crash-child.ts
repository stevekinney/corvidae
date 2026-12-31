/**
 * COR-3728 — the host that dies after a cancel. On the store `argv[2]` describes (JSON) it asks for
 * an approval, cancels the run as `argv[3]` does, and kills itself with SIGKILL once the cancel has
 * answered. With `argv[4]` `going` the run is still going, and its own end is never saved. It prints
 * the run, the chat and the review first, as JSON.
 *
 * Not a test file: it is spawned by `canceled-approvals.slow.test.ts`.
 */
import { writeSync } from 'node:fs';

import { type CANCELERS, openCanceledApprovalHost } from './canceled-approval-host';
import type { EndedRunStore } from './ended-run-host';
import { savesSessionAs } from './session-input-fixtures';

const [, , store, canceler, state] = process.argv;
const goesOn = state === 'going';
const host = await openCanceledApprovalHost(JSON.parse(store!) as EndedRunStore, { goesOn });
const asked = await host.ask(canceler === 'an A2A caller' ? 'a2a' : 'task');
await (goesOn ? host.modelWaits : host.bureau.internals.whenTaskRecorded(asked.runId));
if (goesOn) host.seam.holdWrite(savesSessionAs('aborted'));
const outcome = await host.cancel(canceler as (typeof CANCELERS)[number], asked.runId);
writeSync(1, JSON.stringify({ ...asked, outcome }));
// No `dispose()`, deliberately: SIGKILL cannot be trapped, so nothing is flushed after this line.
process.kill(process.pid, 'SIGKILL');
