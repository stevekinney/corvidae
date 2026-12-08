/**
 * COR-1476 — the child half of the session-input SIGKILL recovery tests.
 *
 * Stands up a real durable Bureau on the backend named by `argv[2]` (`sqlite` or
 * `lmdb`) at the path `argv[3]`, writes the marker file at `argv[4]`, and kills
 * itself with SIGKILL in the state `argv[5]` names:
 *
 * - `running` (the default): a run whose first step commits and whose second
 *   step hangs, with two session inputs admitted while it hangs. The inputs are
 *   admitted and durable, and the run is mid-step with nothing delivered, when
 *   the process dies: the recovering process's run must deliver them.
 * - `ended`: a run that has finished, with the write that marks its session
 *   completed held so the session still reads as running, and one session
 *   input admitted into that window. The process dies the moment the
 *   admission is durable, before the submit reads liveness and before the run's
 *   end settles anything: the input is open, no run is live, and the
 *   recovering process's boot sweep must cancel it.
 *
 * Not a test file: it is spawned by `session-input-crash-recovery.integration.test.ts`.
 */
import { publishChildFile } from './child-output-file';

import { createDefaultRuntimeServices } from '@lostgradient/lifecycle';
import { stopWhen, createAgent } from '@lostgradient/operative';
import { LMDBStorage } from '@lostgradient/storage-lmdb';
import { BunSQLiteStorage } from '@lostgradient/storage-bun-sqlite';
import { createTool, createToolbox } from 'armorer';
import { z } from 'zod';

import { createBureau } from '../create-bureau';
import { admitsSessionInput, savesSessionAs, seamStorage } from './session-input-fixtures';
import type { AgentDefinitions } from '../agent-catalog';
import type { AgentExecutionReference } from '../weft-execution-driver';
import { startTaskFrom } from './task-start-request.ts';
import { awakeTurns } from '@lostgradient/testing/wait-until';

const [backend, storagePath, markerPath, mode = 'running'] = process.argv.slice(2);
if (
  (backend !== 'sqlite' && backend !== 'lmdb') ||
  storagePath === undefined ||
  markerPath === undefined ||
  (mode !== 'running' && mode !== 'ended')
) {
  process.stderr.write(
    'usage: session-input-crash-child <sqlite|lmdb> <storagePath> <markerPath> [running|ended]\n',
  );
  process.exit(2);
}

const runtime = createDefaultRuntimeServices();
const nextTool = createTool({
  name: 'next',
  description: 'continue',
  input: z.object({}),
  execute: async () => 'ok',
});
// A short workflow claim, so a later process can recover this one's run soon
// after it is killed (the parent waits out the TTL first).
const durableOwnership = {
  ownership: 'workflow-lease',
  workflowClaimTtlMs: 200,
  workflowClaimRenewIntervalMs: 50,
} as const;

function killNow(
  sessionId: string,
  incarnation: string,
  runId: string,
  reference?: AgentExecutionReference,
): never {
  // Written synchronously so it is on disk before the kill.
  publishChildFile(markerPath!, JSON.stringify({ sessionId, incarnation, runId, reference }));
  // No `bureau.dispose()`, deliberately: SIGKILL cannot be trapped, so no cleanup
  // or flush runs after this line.
  process.kill(process.pid, 'SIGKILL');
  throw new Error('unreachable');
}

async function submit(
  bureau: Awaited<ReturnType<typeof createBureau>>,
  sessionId: string,
  id: string,
  payload: string,
): Promise<string> {
  const outcome = await bureau.contexts.input(sessionId, {
    id,
    principal: 'alice',
    deliveryMode: 'steer',
    payload,
  });
  return outcome.outcome;
}

if (mode === 'running') {
  let stepOneStarted = false;
  const bureau = await createBureau<AgentDefinitions>({
    id: 'session-input-crash-recovery',
    agents: {
      default: createAgent({
        generate: async ({ step }) => {
          if (step === 0)
            return { content: 'step 0', toolCalls: [{ name: 'next', arguments: {} }] };
          stepOneStarted = true;
          return new Promise<never>(() => {});
        },
        toolbox: createToolbox([nextTool]),
      }),
    },
    storage: backend === 'lmdb' ? new LMDBStorage(storagePath) : new BunSQLiteStorage(storagePath),
    durable: true,
    durableOwnership,
  });

  const run = await bureau.execution.start({
    agentName: 'default',
    input: 'Start',
    principal: 'alice',
    commandId: 'start-before-crash',
  });
  if (run.status !== 'admitted') throw new Error(`Could not start the run: ${run.status}`);
  for await (const _turn of awakeTurns()) {
    if (stepOneStarted) break;
    await new Promise<void>((resolve) => runtime.timers.setTimeout(resolve, 10));
  }
  if (!stepOneStarted) {
    process.stderr.write('child: the run never reached its second step\n');
    process.exit(3);
  }

  const outcomes: string[] = [];
  for (const [id, payload] of [
    ['input-a', 'first'],
    ['input-b', 'second'],
  ] as const) {
    const input = await bureau.execution.input(run.reference, {
      id,
      principal: 'alice',
      deliveryMode: 'steer',
      payload,
    });
    outcomes.push(input.status === 'recorded' ? input.admission.outcome : input.status);
  }
  if (outcomes.some((outcome) => outcome !== 'admitted')) {
    process.stderr.write(`child: expected both inputs admitted, got ${outcomes.join(',')}\n`);
    process.exit(4);
  }
  const { reference } = run;
  const session = await bureau.contexts.get(reference.session.id);
  killNow(reference.session.id, session?.incarnation ?? '', reference.run.id, reference);
}

// `ended`: the run finishes; its terminal session write is held so the session
// still reads as running; the input is admitted into that window; the process
// dies as soon as the admission is durable.
const seam = seamStorage(
  backend === 'lmdb' ? new LMDBStorage(storagePath) : new BunSQLiteStorage(storagePath),
);
const bureau = await createBureau<AgentDefinitions>({
  agents: {
    default: createAgent({
      maximumSteps: 1,
      generate: async () => ({ content: 'done', toolCalls: [] }),
      toolbox: createToolbox([nextTool]),
      stopWhen: stopWhen.noToolCalls(),
    }),
  },
  storage: seam.storage,
  durable: true,
  durableOwnership,
  // Ends the run on its first reply, as `completed`.
});
const heldTerminalSave = seam.holdWrite(savesSessionAs('completed'));
const run = await startTaskFrom(bureau, {
  agentName: 'default',
  input: 'Start',
  principal: 'alice',
});
await heldTerminalSave.reached;
const endedSession = await bureau.contexts.get(run.contextId);
void seam
  .awaitWriteCommitted(admitsSessionInput)
  .then(() => killNow(run.contextId, endedSession?.incarnation ?? '', run.id));
const outcome = await submit(bureau, run.contextId, 'input-a', 'too late');
// Unreachable when the admission commits: the kill lands first.
process.stderr.write(`child: survived the admission, which answered ${outcome}\n`);
process.exit(5);
