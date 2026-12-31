/**
 * COR-3683 — the host that dies. It runs a chat's opening message and a follow-up to the end on
 * the store `argv[2]` describes (JSON), and kills itself with SIGKILL when the run's workflow has
 * committed its end and the chat's save of the run is about to be written.
 *
 * Not a test file: it is spawned by `ended-run-crash-recovery.slow.test.ts`.
 */
import { type EndedRunStore, openEndedRunHost } from './ended-run-host';

const host = await openEndedRunHost(JSON.parse(process.argv[2]!) as EndedRunStore, [
  'First.',
  'Answer.',
]);
await host.endWithSaveHeld();
const workflow = await host.bureau.tasks.workflow(await host.lastRunId());
if (workflow?.status !== 'completed') {
  process.stderr.write(`child: the workflow is ${String(workflow?.status)}\n`);
  process.exit(3);
}
// No `dispose()`, deliberately: SIGKILL cannot be trapped, so nothing is flushed after this line.
process.kill(process.pid, 'SIGKILL');
