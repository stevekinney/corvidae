import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDefaultRuntimeServices } from '@lostgradient/lifecycle';
import {
  createAgent,
  createSessionInputDeliveryStore,
  ScheduleCompletedEvent,
  ScheduleFailedEvent,
  stopWhen,
} from '@lostgradient/operative';
import { MemoryStorage, textValueStore } from '@lostgradient/storage';
import { decode } from '@lostgradient/weft';
import { createTool, createToolbox } from 'armorer';
import { describe, expect, it } from 'bun:test';
import { z } from 'zod';

import { createBureau } from './create-bureau';
import {
  createSessionInputMailbox,
  SESSION_INPUT_DELIVERY_RETENTION_MS,
} from './session-input-durability';
import { agentFileDirectory } from './sources/agent-file-directory';
import { waitForCondition } from './test';
import { agentFileText, KNOWN_MODEL } from './testing/agent-file-fixtures.test-support';
import { createVendorCatalog } from './testing/vendor-catalog.test-support';
import type { AgentDefinitions } from './agent-catalog';
import type { AgentExecutionReference } from './weft-execution-driver';

type CapturedStore = { records: Array<[string, string]> };
type InputFixture = CapturedStore & {
  marker: { sessionId: string; incarnation: string; runId: string };
};
type ScheduleFixture = CapturedStore & {
  marker: { scheduleId: string; occurrence: number; fireId: string };
};
type WaitFixture = CapturedStore & {
  marker: { runId: string; sessionId: string; reviewId: string };
};

// After both captures and the crashed input writer's process and workflow leases expire.
const RECOVERY_TIME = Date.parse('2026-12-08T09:35:37.000Z');
const scope = 'pre-extraction-compatibility';

function reference(runId: string, sessionId: string): AgentExecutionReference {
  return {
    version: 1,
    run: { kind: 'agent-run', scope, id: runId },
    session: { kind: 'session', scope, id: sessionId },
  };
}

function runtimeAt(now: number) {
  return {
    ...createDefaultRuntimeServices(),
    clock: { now: () => now, nowISO: () => new Date(now).toISOString() },
  };
}

async function restore(fixture: CapturedStore): Promise<MemoryStorage> {
  const storage = new MemoryStorage();
  for (const [key, value] of fixture.records) {
    await storage.put(key, Buffer.from(value, 'base64'));
  }
  return storage;
}

async function fixture<T>(name: string): Promise<T> {
  return Bun.file(join(import.meta.dir, '__fixtures__', 'compatibility', name + '.json')).json();
}

describe('pre-extraction persisted state', () => {
  it('recovers the original inputs and continues the saved session through the driver', async () => {
    const saved = await fixture<InputFixture>('input');
    const storage = await restore(saved);
    const runtime = runtimeAt(RECOVERY_TIME);
    const deadlines = saved.records
      .filter(([key]) => key.startsWith('appcmd:v1:corvidae.bureau.session-input:'))
      .map(([, value]) => decode(Buffer.from(value, 'base64')) as { absoluteDeadlineAt: number });
    expect(deadlines).toHaveLength(2);
    expect(deadlines.every(({ absoluteDeadlineAt }) => RECOVERY_TIME < absoluteDeadlineAt)).toBe(
      true,
    );
    const prompts: Array<{ step: number; texts: string[] }> = [];
    const laterStarted = Promise.withResolvers<void>();
    const releaseLater = Promise.withResolvers<void>();
    const next = createTool({
      name: 'next',
      description: 'continue',
      input: z.object({}),
      execute: async () => 'ok',
    });
    const bureau = await createBureau<AgentDefinitions>({
      id: scope,
      agents: {
        default: createAgent({
          generate: async ({ step, conversation }) => {
            const texts = conversation
              .getMessages()
              .filter((message) => message.role === 'user')
              .map((message) => (typeof message.content === 'string' ? message.content : ''));
            prompts.push({ step, texts });
            if (!texts.includes('another run')) return { content: 'done', toolCalls: [] };
            if (step === 0) {
              laterStarted.resolve();
              await releaseLater.promise;
              return { content: '', toolCalls: [{ name: 'next', arguments: {} }] };
            }
            return {
              content: '',
              toolCalls: [
                {
                  name: 'requestHumanInput',
                  arguments: { signalName: 'new-reply', prompt: 'Continue the session?' },
                },
              ],
            };
          },
          toolbox: createToolbox([next]),
          stopWhen: stopWhen.noToolCalls(),
        }),
      },
      storage,
      runtime,
      durable: true,
      durableOwnership: {
        ownership: 'workflow-lease',
        workflowClaimTtlMs: 200,
        workflowClaimRenewIntervalMs: 50,
      },
    });
    try {
      await bureau.recovery();
      await bureau.tasks.wait(saved.marker.runId);
      const execution = reference(saved.marker.runId, saved.marker.sessionId);
      expect(await bureau.execution.result(execution, 'alice')).toMatchObject({
        status: 'completed',
        result: { content: 'done' },
      });
      expect(await bureau.execution.result(execution, 'bob')).toEqual({ status: 'not-found' });
      for (const id of ['input-a', 'input-b']) {
        expect(await bureau.execution.inputReceipt(execution, 'alice', id)).toMatchObject({
          status: 'recorded',
          receipt: { id, sessionId: saved.marker.sessionId, state: 'promoted' },
        });
      }
      expect(prompts).toEqual([{ step: 1, texts: ['Start', 'first', 'second'] }]);
      const records = await createSessionInputDeliveryStore(
        textValueStore(storage, { disposeUnderlyingStorage: false }),
        { retentionMs: SESSION_INPUT_DELIVERY_RETENTION_MS, nowMs: runtime.clock.now },
      ).read(saved.marker.sessionId);
      expect(Object.values(records).map((record) => record.promotion !== undefined)).toEqual([
        true,
        true,
      ]);
      const receipts = await createSessionInputMailbox(
        storage,
        saved.marker.sessionId,
        saved.marker.incarnation,
        100,
      ).list({ limit: 10 });
      expect(receipts.map((receipt) => [receipt.idempotencyKey, receipt.state])).toEqual([
        ['input-a', 'applied'],
        ['input-b', 'applied'],
      ]);
      const later = await bureau.execution.start({
        agentName: 'default',
        contextId: saved.marker.sessionId,
        input: 'another run',
        principal: 'alice',
        commandId: 'after-extraction',
      });
      if (later.status !== 'admitted') throw new Error('Could not run the upgraded session again');
      expect(later.reference.run.id).not.toBe(saved.marker.runId);
      expect(later.reference.session).toEqual(execution.session);
      expect(await bureau.execution.inputReceipt(later.reference, 'alice', 'input-a')).toEqual({
        status: 'not-found',
      });
      await laterStarted.promise;
      expect(await bureau.execution.result(later.reference, 'alice')).toEqual({
        status: 'not-terminal',
      });
      const followUp = {
        id: 'driver-follow-up',
        principal: 'alice',
        deliveryMode: 'queue',
        payload: 'new input for the later run',
      } as const;
      expect(await bureau.execution.input(later.reference, followUp)).toMatchObject({
        status: 'recorded',
        admission: { outcome: 'admitted', receipt: { state: 'queued' } },
      });
      releaseLater.resolve();
      await waitForCondition(async () => {
        const wait = await bureau.execution.wait(later.reference, 'alice');
        return wait.status === 'waiting';
      }, 'the later run did not park on the new question');
      expect(await bureau.execution.wait(later.reference, 'alice')).toMatchObject({
        status: 'waiting',
        waits: [{ kind: 'human-wait', signalName: 'new-reply' }],
      });
      expect(prompts.at(-1)?.texts).toContain(followUp.payload);
      expect(
        await bureau.execution.inputReceipt(later.reference, 'alice', followUp.id),
      ).toMatchObject({
        status: 'recorded',
        receipt: { id: followUp.id, state: 'promoted' },
      });
      expect(await bureau.execution.inputReceipt(execution, 'alice', followUp.id)).toEqual({
        status: 'not-found',
      });
      expect(await bureau.execution.cancel(later.reference, 'bob')).toEqual({
        status: 'not-found',
      });
      expect(await bureau.execution.cancel(later.reference, 'alice')).toMatchObject({
        status: 'recorded',
      });
      await bureau.tasks.wait(later.reference.run.id);
      expect(await bureau.execution.result(later.reference, 'alice')).toMatchObject({
        status: 'ended',
        workflowStatus: 'cancelled',
      });
      expect(await bureau.execution.result(execution, 'alice')).toMatchObject({
        status: 'completed',
        result: { content: 'done' },
      });
    } finally {
      releaseLater.resolve();
      await bureau.dispose();
    }
  });

  it('restores approvals against each run’s saved agent definition', async () => {
    const saved = await fixture<CapturedStore>('approvals');
    const storage = await restore(saved);
    const directory = await mkdtemp(join(tmpdir(), 'bureau-compatibility-'));
    try {
      for (const name of ['alpha-file', 'bravo-file']) {
        await writeFile(
          join(directory, name + '.md'),
          agentFileText({ model: KNOWN_MODEL }, 'Now.\n'),
        );
      }
      const bureau = await createBureau<AgentDefinitions>({
        agents: {},
        agentSource: agentFileDirectory(directory),
        models: {
          catalog: createVendorCatalog().descriptors,
          generate: () => async () => ({ content: 'ok', toolCalls: [] }),
        },
        storage,
        runtime: runtimeAt(RECOVERY_TIME),
        durable: true,
      });
      try {
        expect(
          Object.fromEntries(
            bureau.reviews.list().map((review) => [review.runId, review.agentName]),
          ),
        ).toEqual({ 'run-older-approval': 'alpha-file', 'run-newest-approval': 'bravo-file' });
      } finally {
        await bureau.dispose();
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('resumes the exact human wait persisted by the old driver', async () => {
    const saved = await fixture<WaitFixture>('human-wait');
    const storage = await restore(saved);
    const generated: number[] = [];
    const bureau = await createBureau<AgentDefinitions>({
      id: scope,
      agents: {
        default: createAgent({
          generate: async ({ step }) => {
            generated.push(step);
            if (step === 0) {
              return {
                content: '',
                toolCalls: [
                  {
                    name: 'requestHumanInput',
                    arguments: { signalName: 'reply', prompt: 'Continue?' },
                  },
                ],
              };
            }
            return { content: 'resumed', toolCalls: [] };
          },
          toolbox: createToolbox([]),
          stopWhen: stopWhen.noToolCalls(),
        }),
      },
      storage,
      runtime: runtimeAt(RECOVERY_TIME),
      durable: true,
      durableOwnership: { ownership: 'none' },
    });
    try {
      await bureau.recovery();
      const execution = reference(saved.marker.runId, saved.marker.sessionId);
      expect(await bureau.execution.wait(execution, 'alice')).toMatchObject({
        status: 'waiting',
        waits: [{ kind: 'human-wait', signalName: 'reply', reviewId: saved.marker.reviewId }],
      });
      expect(await bureau.execution.wait(execution, 'bob')).toEqual({ status: 'not-found' });
      expect(await bureau.execution.result(execution, 'alice')).toEqual({ status: 'not-terminal' });
      expect(generated).toEqual([]);
      const answer = {
        taskId: saved.marker.runId,
        messageId: 'upgraded-answer',
        signalName: 'reply',
        answer: 'continue',
        principal: 'alice',
      };
      const receipt = await bureau.tasks.respond(answer);
      expect(receipt).toMatchObject({
        taskId: saved.marker.runId,
        reviewId: saved.marker.reviewId,
        receipt: 'applied',
      });
      await bureau.tasks.wait(saved.marker.runId);
      expect(await bureau.tasks.respond(answer)).toEqual(receipt);
      expect(await bureau.execution.result(execution, 'alice')).toMatchObject({
        status: 'completed',
        result: { content: 'resumed' },
      });
      expect(generated).toEqual([1]);
    } finally {
      await bureau.dispose();
    }
  });

  it('recovers a scheduled fire without firing the same occurrence twice', async () => {
    const saved = await fixture<ScheduleFixture>('schedule');
    const storage = await restore(saved);
    let now = saved.marker.occurrence;
    const runtime = {
      ...createDefaultRuntimeServices(),
      clock: { now: () => now, nowISO: () => new Date(now).toISOString() },
    };
    let calls = 0;
    let releaseFire: () => void = () => {};
    const fireReleased = new Promise<void>((resolve) => {
      releaseFire = resolve;
    });
    const bureau = await createBureau<AgentDefinitions>({
      id: scope,
      agents: {
        default: createAgent({
          generate: async () => {
            calls += 1;
            await fireReleased;
            return { content: 'recovered', toolCalls: [] };
          },
          toolbox: createToolbox([]),
          stopWhen: stopWhen.noToolCalls(),
        }),
      },
      storage,
      runtime,
      durable: true,
      maintenance: 'manual',
      durableOwnership: { ownership: 'none' },
    });
    try {
      const settled = new Promise<string>((resolve) => {
        bureau.addEventListener(ScheduleCompletedEvent.type, (event) => resolve(event.runId));
        bureau.addEventListener(ScheduleFailedEvent.type, (event) =>
          resolve(`failed:${event.runId}`),
        );
      });
      releaseFire();
      await bureau.recovery();
      expect(await settled).toBe(saved.marker.fireId);
      const execution = reference(
        saved.marker.fireId,
        `sched-${saved.marker.scheduleId}-${saved.marker.fireId}`,
      );
      expect(await bureau.execution.result(execution, 'anonymous:local')).toMatchObject({
        status: 'completed',
        result: { content: 'recovered' },
      });
      expect(await bureau.execution.result(execution, 'bob')).toEqual({ status: 'not-found' });
      const recoveredFire = await bureau.tasks.workflow(saved.marker.fireId);
      expect(recoveredFire?.status).toBe('completed');
      const schedule = await bureau.schedules.get(saved.marker.scheduleId);
      expect(schedule).toMatchObject({
        id: saved.marker.scheduleId,
        status: 'active',
        intervalMs: 60_000,
        lastFireAt: saved.marker.occurrence,
        nextFireAt: saved.marker.occurrence + 60_000,
      });
      const afterRecovery = calls;
      expect(afterRecovery).toBeGreaterThan(0);
      await bureau.maintain(saved.marker.occurrence);
      now = saved.marker.occurrence + 59_999;
      await bureau.maintain(saved.marker.occurrence + 59_999);
      expect(calls).toBe(afterRecovery);
      const unchanged = await bureau.schedules.get(saved.marker.scheduleId);
      expect(unchanged?.lastFireAt).toBe(saved.marker.occurrence);
      const nextSettled = new Promise<string>((resolve) => {
        bureau.addEventListener(ScheduleCompletedEvent.type, (event) => resolve(event.runId));
        bureau.addEventListener(ScheduleFailedEvent.type, (event) =>
          resolve(`failed:${event.runId}`),
        );
      });
      now = saved.marker.occurrence + 60_000;
      await bureau.maintain(now);
      const nextRunId = await nextSettled;
      expect(nextRunId).not.toBe(saved.marker.fireId);
      const nextFire = await bureau.tasks.workflow(nextRunId);
      expect(nextFire?.status).toBe('completed');
      const nextSchedule = await bureau.schedules.get(saved.marker.scheduleId);
      expect(nextSchedule?.lastFireAt).toBe(saved.marker.occurrence + 60_000);
    } finally {
      await bureau.shutdown();
    }
  });
});
