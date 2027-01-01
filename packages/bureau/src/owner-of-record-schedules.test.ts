import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  createAgentSession,
  type GenerateFunction,
  ScheduleCompletedEvent,
  stopWhen,
  SESSION_OWNER_METADATA_KEY,
  createAgent,
} from '@lostgradient/operative';
import { createConversationHistory } from 'conversationalist';
import { createToolbox } from 'armorer';
import { describe, expect, it } from 'bun:test';

import { createBureau } from './create-bureau';
import type { AgentDefinitions } from './agent-catalog';
import type { Bureau } from './bureau-types/facade';
import { MemoryStorage } from '@lostgradient/storage';
import { pollUntil } from './schedule-fire-fixtures.test-support';
import { createSqliteStorageFixture } from './test/storage-fixtures';

// Each schedule fires when the test ticks it with `maintain`, not on the scheduler poller's
// real elapsed time; the poller itself is covered in `schedule-fire.slow.test.ts`.

const generate: GenerateFunction = async () => ({ content: 'acknowledged', toolCalls: [] });

/** The options every Bureau here shares: durable, and maintained only by hand. */
const MANUAL = {
  durable: true,
  maintenance: 'manual',
  durableOwnership: { ownership: 'none' },
} as const;

async function until(condition: () => boolean, what: string): Promise<true> {
  await pollUntil(() => (condition() ? true : undefined), what);
  return true;
}

/** Ticks `scheduleId`'s next occurrence, so the schedule fires once. */
async function tick(bureau: Bureau, scheduleId: string): Promise<void> {
  const schedule = await bureau.schedules.get(scheduleId);
  const occurrence = schedule?.nextFireAt;
  if (occurrence === null || occurrence === undefined) {
    throw new Error(`Schedule ${scheduleId} has no next occurrence.`);
  }
  await bureau.maintain(occurrence);
}

async function openBureau() {
  return createBureau<AgentDefinitions>({
    agents: {
      default: createAgent({
        generate,
        toolbox: createToolbox([], { context: {} }),
        stopWhen: stopWhen.noToolCalls(),
      }),
    },
    storage: new MemoryStorage(),
    ...MANUAL,
  });
}

describe('the owner of a schedule and of its fires (COR-718)', () => {
  it('reads a schedule created with a principal as owned by it, and one without as anonymous:local', async () => {
    const bureau = await openBureau();
    try {
      const owned = await bureau.schedules.create({
        agentName: 'default',
        input: 'owned',
        spec: '1h',
        principal: 'api-key:alice',
      });
      const unowned = await bureau.schedules.create({
        agentName: 'default',
        input: 'unowned',
        spec: '1h',
      });

      expect(await bureau.ownerOf({ kind: 'schedule', id: owned!.id })).toBe('api-key:alice');
      expect(await bureau.ownerOf({ kind: 'schedule', id: unowned!.id })).toBe('anonymous:local');
      expect(await bureau.ownerOf({ kind: 'audit', runId: `schedule:${owned!.id}` })).toBe(
        'api-key:alice',
      );
      await bureau.schedules.cancel(owned!.id);
      await bureau.schedules.cancel(unowned!.id);
    } finally {
      await bureau.dispose();
    }
  });

  it("owns a fire's run and session by the schedule's owner, and audits the scheduler as the actor", async () => {
    const bureau = await openBureau();
    try {
      const completed: ScheduleCompletedEvent[] = [];
      bureau.addEventListener(ScheduleCompletedEvent.type, (event) => completed.push(event));
      const summary = await bureau.schedules.create({
        agentName: 'default',
        input: 'tick',
        spec: '1m',
        principal: 'api-key:alice',
      });
      await tick(bureau, summary!.id);

      expect(await until(() => completed.length >= 1, 'the fire to finish')).toBe(true);
      await bureau.schedules.cancel(summary!.id);
      const fire = completed[0]!;

      expect(await bureau.ownerOf({ kind: 'run', id: fire.runId })).toBe('api-key:alice');
      const sessionId = `sched-${summary!.id}-${fire.runId}`;
      expect(await bureau.ownerOf({ kind: 'session', id: sessionId })).toBe('api-key:alice');
      const session = await bureau.contexts.get(sessionId);
      expect(session?.metadata[SESSION_OWNER_METADATA_KEY]).toBe('api-key:alice');
      expect(session?.metadata['lastRunOwningPrincipals']).toEqual({
        [fire.runId]: 'api-key:alice',
      });

      const fired = await bureau.internals.auditTrail?.query({
        runId: fire.runId,
        type: 'schedule.fired',
      });
      expect(fired).toHaveLength(1);
      expect(fired?.[0]?.principal).toBe('system:scheduler');
      expect(await bureau.ownerOf({ kind: 'audit', runId: fire.runId })).toBe('api-key:alice');
    } finally {
      await bureau.dispose();
    }
  });

  it('owns the fire of a schedule with no principal as anonymous:local', async () => {
    const bureau = await openBureau();
    try {
      const completed: ScheduleCompletedEvent[] = [];
      bureau.addEventListener(ScheduleCompletedEvent.type, (event) => completed.push(event));
      const summary = await bureau.schedules.create({
        agentName: 'default',
        input: 'tick',
        spec: '1m',
      });
      await tick(bureau, summary!.id);

      expect(await until(() => completed.length >= 1, 'the fire to finish')).toBe(true);
      await bureau.schedules.cancel(summary!.id);

      expect(await bureau.ownerOf({ kind: 'run', id: completed[0]!.runId })).toBe(
        'anonymous:local',
      );
    } finally {
      await bureau.dispose();
    }
  });

  it('refuses a fire into a recurring session another principal owns', async () => {
    const bureau = await openBureau();
    try {
      // Alice's schedule names a chat that isn't made yet, and Bob makes it before the first fire.
      const summary = await bureau.schedules.create({
        agentName: 'default',
        input: 'tick',
        spec: '1m',
        sessionId: 'taken-by-bob',
        principal: 'api-key:alice',
      });
      const run = await bureau.tasks.start('default', 'mine', {
        contextId: 'taken-by-bob',
        principal: 'api-key:bob',
      });
      await until(() => bureau.tasks.detail(run.id)?.status !== 'running', 'the run to finish');
      const failed: string[] = [];
      bureau.addEventListener('schedule.failed', (event) => failed.push(event.runId));
      await tick(bureau, summary!.id);

      expect(await until(() => failed.length >= 1, 'the fire to finish')).toBe(true);
      await bureau.schedules.cancel(summary!.id);
      const session = await bureau.contexts.get(run.contextId);
      expect(session?.metadata[SESSION_OWNER_METADATA_KEY]).toBe('api-key:bob');
      expect(JSON.stringify(session?.conversationHistory)).not.toContain('tick');

      // The refused fire is still a fire: it is audited once, and its run is Alice's.
      const refusedRunId = failed[0]!;
      const fired = await bureau.internals.auditTrail?.query({
        runId: refusedRunId,
        type: 'schedule.fired',
      });
      expect(fired?.map((entry) => entry.principal)).toEqual(['system:scheduler']);
      expect(await bureau.ownerOf({ kind: 'run', id: refusedRunId })).toBe('api-key:alice');
      expect(await bureau.ownerOf({ kind: 'audit', runId: refusedRunId })).toBe('api-key:alice');
      // And it tells Alice only that the session was not found, never that Bob owns it.
      const refused = await bureau.tasks.workflow(refusedRunId);
      expect(refused?.error).toContain('was not found');
      expect(refused?.error).not.toMatch(/owner|another principal/i);
    } finally {
      await bureau.dispose();
    }
  });

  it('keeps the owner of a fire’s run and session across a restart', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'owner-of-record-fire-restart-'));
    await using pathFixture = createSqliteStorageFixture({
      path: join(directory, 'bureau.sqlite'),
    });
    const open = () =>
      createBureau<AgentDefinitions>({
        id: 'owner-fire-restart',
        agents: {
          default: createAgent({
            generate,
            toolbox: createToolbox([], { context: {} }),
            stopWhen: stopWhen.noToolCalls(),
          }),
        },
        storage: pathFixture.storage,
        ...MANUAL,
      });
    const first = await open();
    let second: Awaited<ReturnType<typeof open>> | undefined;
    try {
      const completed: ScheduleCompletedEvent[] = [];
      first.addEventListener(ScheduleCompletedEvent.type, (event) => completed.push(event));
      const summary = await first.schedules.create({
        agentName: 'default',
        input: 'tick',
        spec: '1m',
        principal: 'api-key:alice',
      });
      await tick(first, summary!.id);
      expect(await until(() => completed.length >= 1, 'the fire to finish')).toBe(true);
      await first.schedules.cancel(summary!.id);
      const fireRunId = completed[0]!.runId;
      await first.dispose();

      second = await open();
      expect(await second.ownerOf({ kind: 'run', id: fireRunId })).toBe('api-key:alice');
      expect(await second.ownerOf({ kind: 'schedule', id: summary!.id })).toBe('api-key:alice');
      expect(
        await second.ownerOf({ kind: 'session', id: `sched-${summary!.id}-${fireRunId}` }),
      ).toBe('api-key:alice');
      expect(await second.ownerOf({ kind: 'audit', runId: fireRunId })).toBe('api-key:alice');
    } finally {
      await second?.dispose();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('refuses a fire that built its services before another owner created its recurring session', async () => {
    const release = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    const bureau = await createBureau<AgentDefinitions>({
      agents: {
        default: createAgent({
          generate: async ({ conversation }) => {
            if (JSON.stringify(conversation.getMessages()).includes('racing tick')) {
              entered.resolve();
              await release.promise;
            }
            return { content: 'acknowledged', toolCalls: [] };
          },
          toolbox: createToolbox([], { context: {} }),
          stopWhen: stopWhen.noToolCalls(),
        }),
      },
      storage: new MemoryStorage(),
      ...MANUAL,
    });
    try {
      const failed: string[] = [];
      bureau.addEventListener('schedule.failed', (event) => failed.push(event.runId));
      const summary = await bureau.schedules.create({
        agentName: 'default',
        input: 'racing tick',
        spec: '1m',
        sessionId: 'raced-recurring',
        principal: 'api-key:alice',
      });
      await tick(bureau, summary!.id);
      // The fire has built its services and is waiting in generate, and the session does not exist.
      await entered.promise;
      await bureau.schedules.cancel(summary!.id);
      const created = await bureau.tasks.start('default', 'bob got there first', {
        contextId: 'raced-recurring',
        principal: 'api-key:bob',
      });
      expect(created.contextId).toBe('raced-recurring');
      release.resolve();

      expect(await until(() => failed.length >= 1, 'the fire to finish')).toBe(true);
      const session = await bureau.contexts.get('raced-recurring');
      expect(session?.metadata[SESSION_OWNER_METADATA_KEY]).toBe('api-key:bob');
      expect(JSON.stringify(session?.conversationHistory)).not.toContain('racing tick');
      // The failed run says only that the session was not found, never whose it is.
      const failedRun = await bureau.tasks.workflow(failed[0]!);
      const outcome = failedRun?.result as { errorMessage?: string } | undefined;
      expect(outcome?.errorMessage).toContain('not found');
      expect(outcome?.errorMessage).not.toMatch(/owner|another principal/i);
    } finally {
      release.resolve();
      await bureau.dispose();
    }
  });

  it('records a fire refused because its session belongs to a goal, with its owner and audit entry', async () => {
    const bureau = await openBureau();
    try {
      const failed: string[] = [];
      bureau.addEventListener('schedule.failed', (event) => failed.push(event.runId));
      const summary = await bureau.schedules.create({
        agentName: 'default',
        input: 'tick',
        spec: '1m',
        sessionId: 'plain-session-with-goal',
        principal: 'api-key:alice',
      });
      await bureau.internals.sessionStore?.save(
        createAgentSession({
          id: 'plain-session-with-goal',
          agentName: 'default',
          conversationHistory: createConversationHistory({ id: 'plain-session-with-goal' }),
          metadata: { goalRunId: 'some-goal' },
        }),
      );
      await tick(bureau, summary!.id);

      expect(await until(() => failed.length >= 1, 'the fire to finish')).toBe(true);
      await bureau.schedules.cancel(summary!.id);

      const refusedRunId = failed[0]!;
      const fired = await bureau.internals.auditTrail?.query({
        runId: refusedRunId,
        type: 'schedule.fired',
      });
      expect(fired?.map((entry) => entry.principal)).toEqual(['system:scheduler']);
      expect(await bureau.ownerOf({ kind: 'run', id: refusedRunId })).toBe('api-key:alice');
    } finally {
      await bureau.dispose();
    }
  });
});
