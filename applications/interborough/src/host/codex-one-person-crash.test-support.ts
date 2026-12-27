/**
 * The process that dies in `codex-one-person.integration.test.ts` (COR-3660): it starts the home it
 * is given on the earlier release, leaves turns of both Codex agents waiting for an approval, prints
 * their reviews as one line of JSON, and stays until the test kills it.
 *
 * Usage: `bun codex-one-person-crash.test-support.ts <root> <workspace id> <host kind>`
 */
import { openCodexHome } from './codex-one-person.test-support.ts';

if (import.meta.main) {
  const [root, workspaceId, kind] = Bun.argv.slice(2);
  if (kind !== 'members' && kind !== 'hosted') throw new Error(`Not a host with members: ${kind}`);
  const home = await openCodexHome(root!, workspaceId!);
  await home.setUp(kind);
  const reviews = await home.leaveWaiting();
  process.stdout.write(`${JSON.stringify({ reviews })}\n`);
}
