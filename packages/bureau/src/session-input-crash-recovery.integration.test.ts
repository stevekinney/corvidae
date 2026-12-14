/**
 * Session input admitted before a process dies is delivered, in order and once,
 * by the process that recovers the run, and input left open under a run that
 * had already ended is cancelled by the next boot's sweep (COR-1476).
 *
 * A child process (`test/session-input-crash-child.ts`) admits input and
 * SIGKILLs itself, so whatever the recovering process finds was on disk before
 * the child died. Real processes are the behavior under test, so each scenario
 * runs once at module scope, off Bun's per-test clock, under one hang guard
 * (see `test/hoisted-scenario.ts`).
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createSessionInputDeliveryStore, stopWhen, createAgent } from '@lostgradient/operative';
import { textValueStore } from '@lostgradient/storage';
import { HANG_GUARD_MILLISECONDS, spawnWithHangGuard } from '@lostgradient/testing/hang-guard';
import { createTool, createToolbox } from 'armorer';
import { describe, expect, it } from 'bun:test';
import { z } from 'zod';

import { createBureau } from './create-bureau';
import {
  createSessionInputMailbox,
  SESSION_INPUT_DELIVERY_RETENTION_MS,
} from './session-input-durability';
import { expectScenarioPassed, type ScenarioScope, settleScenario } from './test/hoisted-scenario';
import type { AgentDefinitions } from './agent-catalog';
import { listHeldTasks } from './test';
import {
  createLmdbStorageFixture,
  createSqliteStorageFixture,
  type PersistentBureauStorageFixture,
} from './test/storage-fixtures';
import { readChildJson } from './test/child-output-file';
import type { AgentExecutionReference } from './weft-execution-driver';

const CHILD = join(import.meta.dir, 'test', 'session-input-crash-child.ts');

/** Matches the child's short workflow claim, so recovery can follow a kill quickly. */
const CLAIM_TTL_MS = 200;
const CLAIM_OPTIONS = {
  ownership: 'workflow-lease',
  workflowClaimTtlMs: CLAIM_TTL_MS,
  workflowClaimRenewIntervalMs: 50,
} as const;

const nextTool = createTool({
  name: 'next',
  description: 'continue',
  input: z.object({}),
  execute: async () => 'ok',
});

type Backend = 'sqlite' | 'lmdb';

interface Marker {
  readonly sessionId: string;
  readonly incarnation: string;
  readonly runId: string;
  readonly reference?: AgentExecutionReference;
}

async function runCrashingChild(
  scope: ScenarioScope,
  backend: Backend,
  storagePath: string,
  markerPath: string,
  mode: 'running' | 'ended' = 'running',
): Promise<Marker> {
  const child = spawnWithHangGuard(['bun', CHILD, backend, storagePath, markerPath, mode], {
    stdout: 'pipe',
    stderr: 'pipe',
  });
  scope.onHang(() => child.kill());
  await child.exited;
  const stderr = await new Response(child.stderr).text();
  // The child kills itself, so a clean exit would mean it returned normally
  // instead, which would invalidate the test's premise, not merely fail it.
  expect(child.signalCode ?? stderr).toBe('SIGKILL');
  expect(existsSync(markerPath)).toBe(true);
  return readChildJson<Marker>(markerPath);
}

/** A fixture on the child's store in `directory`, which the test opens after the child is gone. */
function storeAt(backend: Backend, directory: string): PersistentBureauStorageFixture {
  const path = join(directory, backend === 'sqlite' ? 'bureau.sqlite' : 'bureau-lmdb');
  return backend === 'lmdb'
    ? createLmdbStorageFixture({ path })
    : createSqliteStorageFixture({ path });
}

function recoveredScenario(backend: Backend): ReturnType<typeof settleScenario> {
  return settleScenario(async (scope) => {
    const directory = mkdtempSync(join(tmpdir(), `corvidae-session-input-${backend}-`));
    // The child's store, opened here only once the child is gone.
    const store = storeAt(backend, directory);
    const remove = async (): Promise<void> => {
      await store.dispose();
      rmSync(directory, { recursive: true, force: true });
    };
    scope.onHang(remove);
    try {
      const storagePath = store.path;
      const { sessionId, incarnation, runId, reference } = await runCrashingChild(
        scope,
        backend,
        storagePath,
        join(directory, 'marker.json'),
      );
      if (reference === undefined) throw new Error('The child omitted the execution reference.');
      // The killed child's workflow claim must lapse before this process may
      // recover its run; there is no event for that, only its TTL.
      await Bun.sleep(CLAIM_TTL_MS * 10);

      const prompts: { step: number; texts: string[] }[] = [];
      const recovering = await createBureau<AgentDefinitions>({
        id: 'session-input-crash-recovery',
        agents: {
          default: createAgent({
            generate: async ({ step, conversation }) => {
              prompts.push({
                step,
                texts: conversation
                  .getMessages()
                  .filter((message) => message.role === 'user')
                  .map((message) => (typeof message.content === 'string' ? message.content : '')),
              });
              return { content: 'done', toolCalls: [] };
            },
            toolbox: createToolbox([nextTool]),
            stopWhen: stopWhen.noToolCalls(),
          }),
        },
        storage: store.storage,
        durable: true,
        durableOwnership: CLAIM_OPTIONS,
      });
      try {
        await recovering.recovery();
        await recovering.tasks.wait(runId);
        expect(await recovering.execution.result(reference, 'alice')).toMatchObject({
          status: 'completed',
          result: { content: 'done' },
        });
        expect(await recovering.execution.result(reference, 'bob')).toEqual({
          status: 'not-found',
        });
        for (const id of ['input-a', 'input-b']) {
          expect(await recovering.execution.inputReceipt(reference, 'alice', id)).toMatchObject({
            status: 'recorded',
            receipt: { id, state: 'promoted' },
          });
        }
        expect(
          await recovering.execution.start({
            agentName: 'default',
            input: 'Start',
            principal: 'alice',
            commandId: 'start-before-crash',
          }),
        ).toMatchObject({ status: 'admitted', reference });
        // Step 0 was checkpointed by the child, so only step 1 generates again,
        // and it sees each input exactly once, oldest first.
        expect(prompts).toEqual([{ step: 1, texts: ['Start', 'first', 'second'] }]);
      } finally {
        await recovering.dispose();
      }

      // Both inputs are promoted, by the transcript write of the step that held them.
      const storage = await store.reopen();
      try {
        const records = await createSessionInputDeliveryStore(
          textValueStore(storage, { disposeUnderlyingStorage: false }),
          { retentionMs: SESSION_INPUT_DELIVERY_RETENTION_MS, nowMs: Date.now },
        ).read(sessionId);
        expect(Object.values(records).map((record) => record.promotion !== undefined)).toEqual([
          true,
          true,
        ]);

        // The run answered what it was given, so both admitted inputs read `applied`. A recovered
        // run driven twice generates a second time without the inputs the first drive leased, and
        // leaves their receipts short of `applied` (COR-1618).
        const receipts = await createSessionInputMailbox(storage, sessionId, incarnation, 100).list(
          { limit: 10 },
        );
        expect(receipts.map((receipt) => [receipt.idempotencyKey, receipt.state])).toEqual([
          ['input-a', 'applied'],
          ['input-b', 'applied'],
        ]);
      } finally {
        await store.dispose();
      }
    } finally {
      await remove();
    }
  }, HANG_GUARD_MILLISECONDS);
}

/**
 * The child's run had ended, with its terminal session write held, when it
 * admitted the input and died: the input is open, and no run is live. The
 * recovering process has no run to reattach, and its boot sweep cancels the
 * input once recovery has run.
 */
function cancelledScenario(backend: Backend): ReturnType<typeof settleScenario> {
  return settleScenario(async (scope) => {
    const directory = mkdtempSync(join(tmpdir(), `corvidae-session-input-ended-${backend}-`));
    // The child's store, opened here only once the child is gone.
    const store = storeAt(backend, directory);
    const remove = async (): Promise<void> => {
      await store.dispose();
      rmSync(directory, { recursive: true, force: true });
    };
    scope.onHang(remove);
    try {
      const storagePath = store.path;
      const { sessionId, incarnation } = await runCrashingChild(
        scope,
        backend,
        storagePath,
        join(directory, 'marker.json'),
        'ended',
      );
      let generations = 0;
      const recovering = await createBureau<AgentDefinitions>({
        agents: {
          default: createAgent({
            generate: async () => {
              generations += 1;
              return { content: 'done', toolCalls: [] };
            },
            toolbox: createToolbox([nextTool]),
            stopWhen: stopWhen.noToolCalls(),
          }),
        },
        storage: store.storage,
        durable: true,
        durableOwnership: CLAIM_OPTIONS,
      });
      try {
        await recovering.recovery();
        expect(generations).toBe(0);
        expect(listHeldTasks(recovering)).toHaveLength(0);
      } finally {
        await recovering.dispose();
      }

      const storage = await store.reopen();
      try {
        const [receipt] = await createSessionInputMailbox(
          storage,
          sessionId,
          incarnation,
          100,
        ).list({
          limit: 10,
        });
        expect(receipt?.idempotencyKey).toBe('input-a');
        expect(receipt?.state).toBe('cancelled');
      } finally {
        await store.dispose();
      }
    } finally {
      await remove();
    }
  }, HANG_GUARD_MILLISECONDS);
}

const outcomes = {
  sqlite: await recoveredScenario('sqlite'),
  lmdb: await recoveredScenario('lmdb'),
  ended: await cancelledScenario('sqlite'),
};

describe.each(['sqlite', 'lmdb'] as const)(
  'session input delivered by the process that recovers the run, on %s (COR-1476)',
  (backend) => {
    it('delivers both inputs, in admission order, once, at the recovered step', () => {
      expectScenarioPassed(outcomes[backend]);
    });
  },
);

describe('session input left open under a run that had ended when its process died (COR-1476)', () => {
  it('is cancelled by the restarted process once its boot recovery has run', () => {
    expectScenarioPassed(outcomes.ended);
  });
});
