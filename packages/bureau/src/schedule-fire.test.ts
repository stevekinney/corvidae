import type { GenerateContext, GenerateFunction, Toolbox } from '@lostgradient/operative';
import {
  AgentScheduledEvent,
  ScheduleCancelledEvent,
  ScheduleCompletedEvent,
  ScheduleFailedEvent,
  SchedulePausedEvent,
  ScheduleResumedEvent,
  createAgent,
  stopWhen,
} from '@lostgradient/operative';
import { createTool, createToolbox } from 'armorer';
import { describe, expect, it } from 'bun:test';
import { getMessages } from 'conversationalist';
import { z } from 'zod';

import { createBureau } from './create-bureau';
import type { AgentDefinitions } from './agent-catalog';
import type { Bureau } from './bureau-types/facade';
import { MemoryStorage } from '@lostgradient/storage';
import { pollUntil } from './schedule-fire-fixtures.test-support';

interface RecordedCall {
  conversationId: string;
  messageCount: number;
  roles: string[];
  userPrompts: string[];
  systemPrompts: string[];
}

/**
 * A generate that records what each fire's agent body saw (conversation id +
 * messages), then returns a final assistant turn so the run stops at step 0.
 */
function createRecordingGenerate(calls: RecordedCall[]): GenerateFunction {
  return async (context: GenerateContext) => {
    const messages = context.conversation.getMessages();
    calls.push({
      conversationId: context.conversation.current.id,
      messageCount: messages.length,
      roles: messages.map((message) => message.role),
      userPrompts: messages
        .filter((message) => message.role === 'user' && typeof message.content === 'string')
        .map((message) => message.content as string),
      systemPrompts: messages
        .filter((message) => message.role === 'system' && typeof message.content === 'string')
        .map((message) => message.content as string),
    });
    return { content: 'acknowledged', toolCalls: [] };
  };
}

function createEmptyToolbox(): Toolbox {
  return createToolbox([], { context: {} }) as unknown as Toolbox;
}

describe('AB-223: schedule definition and fire-terminal lifecycle events', () => {
  it('dispatches SchedulePausedEvent/ScheduleResumedEvent/ScheduleCancelledEvent from Bureau.schedules.pause/resumeSchedule/cancelSchedule', async () => {
    const bureau = await createBureau<AgentDefinitions>({
      agents: {
        default: createAgent({
          generate: createRecordingGenerate([]),
          toolbox: createEmptyToolbox(),
        }),
      },
      storage: new MemoryStorage(),
      durable: true,
    });

    try {
      const paused: SchedulePausedEvent[] = [];
      const resumed: ScheduleResumedEvent[] = [];
      const cancelled: ScheduleCancelledEvent[] = [];
      bureau.addEventListener(SchedulePausedEvent.type, (event) => paused.push(event));
      bureau.addEventListener(ScheduleResumedEvent.type, (event) => resumed.push(event));
      bureau.addEventListener(ScheduleCancelledEvent.type, (event) => cancelled.push(event));

      const summary = await bureau.schedules.create({
        agentName: 'default',
        input: 'paused forever',
        spec: '1h',
      });
      expect(summary).toBeDefined();

      await bureau.schedules.pause(summary!.id);
      await bureau.schedules.resume(summary!.id);
      await bureau.schedules.cancel(summary!.id);

      expect(paused.map((event) => event.scheduleId)).toEqual([summary!.id]);
      expect(resumed.map((event) => event.scheduleId)).toEqual([summary!.id]);
      expect(cancelled.map((event) => event.scheduleId)).toEqual([summary!.id]);
    } finally {
      bureau.dispose();
    }
  });

  it('dispatches AgentScheduledEvent (schedule.created) exactly once from Bureau.schedules.create, carrying scheduleId and the definition summary (AB-298)', async () => {
    const bureau = await createBureau<AgentDefinitions>({
      agents: {
        default: createAgent({
          generate: createRecordingGenerate([]),
          toolbox: createEmptyToolbox(),
        }),
      },
      storage: new MemoryStorage(),
      durable: true,
    });

    try {
      const created: AgentScheduledEvent[] = [];
      bureau.addEventListener(AgentScheduledEvent.type, (event) => created.push(event));

      const summary = await bureau.schedules.create({
        agentName: 'default',
        input: 'daily digest',
        spec: '1h',
        sessionId: 'daily-digest',
      });
      expect(summary).toBeDefined();

      expect(created.map((event) => event.type)).toEqual(['schedule.created']);
      expect(created[0]).toMatchObject({
        agentName: 'default',
        scheduleId: summary!.id,
        spec: { every: '1h' },
        sessionId: 'daily-digest',
      });
    } finally {
      bureau.dispose();
    }
  });
});

/**
 * A durable Bureau whose schedules fire only when the test calls `maintain`, so a fire costs no
 * wall-clock wait. The scheduler poller's own timing is covered once, in
 * `schedule-fire.slow.test.ts`.
 */
async function createManualBureau(agent: AgentDefinitions[string]): Promise<Bureau> {
  return createBureau<AgentDefinitions>({
    agents: { default: agent },
    storage: new MemoryStorage(),
    durable: true,
    maintenance: 'manual',
    durableOwnership: { ownership: 'none' },
  });
}

/**
 * Ticks `scheduleId`'s next occurrence. A fire that finishes clears the schedule's
 * `currentWorkflowId`, so callers wait on what the fire did, not on that field.
 */
async function tickNext(bureau: Bureau, scheduleId: string): Promise<void> {
  const schedule = await bureau.schedules.get(scheduleId);
  const occurrence = schedule?.nextFireAt;
  if (occurrence === null || occurrence === undefined) {
    throw new Error(`Schedule ${scheduleId} has no next occurrence.`);
  }
  await bureau.maintain(occurrence);
}

/** Resolves once `scheduleId` has no fire in flight, after `ran` reports its fire ran. */
async function settled(bureau: Bureau, scheduleId: string, ran: () => boolean): Promise<void> {
  await pollUntil(async () => {
    if (!ran()) return undefined;
    const schedule = await bureau.schedules.get(scheduleId);
    return schedule?.currentWorkflowId === undefined ? true : undefined;
  }, `schedule ${scheduleId}'s fire to finish`);
}

describe('D6 scheduled-fire path (#109), fired by hand', () => {
  it('fires a recurring schedule into a fixed session and accumulates conversation across fires', async () => {
    const sessionId = 'daily-digest';
    const calls: RecordedCall[] = [];
    const bureau = await createManualBureau(
      createAgent({
        generate: createRecordingGenerate(calls),
        toolbox: createEmptyToolbox(),
        instructions: 'You are a scheduled agent.',
        stopWhen: stopWhen.noToolCalls(),
      }),
    );

    try {
      const summary = await bureau.schedules.create({
        agentName: 'default',
        input: 'digest prompt',
        spec: '1m',
        sessionId,
      });
      expect(summary).toBeDefined();

      const recurringCalls = () => calls.filter((call) => call.conversationId === sessionId);
      await tickNext(bureau, summary!.id);
      await settled(bureau, summary!.id, () => recurringCalls().length >= 1);
      await tickNext(bureau, summary!.id);
      await settled(bureau, summary!.id, () => recurringCalls().length >= 2);
      await bureau.schedules.cancel(summary!.id);

      // The FIRST fire into a not-yet-existing recurring session seeds the bureau
      // systemPrompt, exactly as a normal run into a new session does.
      const fires = recurringCalls();
      expect(fires[0]!.systemPrompts).toContain('You are a scheduled agent.');
      // Fire 2's agent body saw fire 1's turn — context accumulated, proving the
      // recurring (session-given) semantics, not a fresh session per fire.
      expect(fires[1]!.messageCount).toBeGreaterThan(fires[0]!.messageCount);

      // The durable proof: the session itself accumulated both fires' user turns,
      // and the systemPrompt was seeded ONCE (not re-appended on the second fire).
      const session = await pollUntil(async () => {
        const stored = await bureau.contexts.get(sessionId);
        if (stored === null || stored === undefined) return undefined;
        const turns = getMessages(stored.conversationHistory).filter(
          (message) => message.role === 'user',
        );
        return turns.length >= 2 ? stored : undefined;
      }, 'the session to hold both fires');
      const messages = getMessages(session.conversationHistory);
      expect(messages.filter((message) => message.role === 'system')).toHaveLength(1);
    } finally {
      await bureau.dispose();
    }
  });

  it('persists a fire that ends on maximum-steps (no final step) so the digest is not lost', async () => {
    // A generate that ALWAYS emits a tool call never satisfies noToolCalls, so the
    // fire runs until it exhausts maximumSteps — its last StepResult.final is
    // false. The session-persist hook must still save (it persists on every
    // completed step, not only the final one), or the fire vanishes from the
    // recurring digest (review: codex Mn69a).
    const sessionId = 'maxsteps-digest';
    const calls: RecordedCall[] = [];
    const recording = createRecordingGenerate(calls);
    const bureau = await createManualBureau(
      createAgent({
        generate: async (context: GenerateContext) => {
          await recording(context);
          return { content: '', toolCalls: [{ name: 'noop', arguments: {} }] };
        },
        toolbox: createToolbox([
          createTool({
            name: 'noop',
            description: 'no-op',
            input: z.object({}),
            execute: async () => 'ok',
          }),
        ]),
        maximumSteps: 1,
        stopWhen: stopWhen.noToolCalls(),
      }),
    );

    try {
      const summary = await bureau.schedules.create({
        agentName: 'default',
        input: 'maxsteps prompt',
        spec: '1m',
        sessionId,
      });
      expect(summary).toBeDefined();

      await tickNext(bureau, summary!.id);
      await settled(bureau, summary!.id, () =>
        calls.some((call) => call.conversationId === sessionId),
      );
      await bureau.schedules.cancel(summary!.id);

      // Despite the fire ending on maximum-steps (no final step), its transcript
      // was persisted to the session — the user turn is durably recorded.
      const session = await bureau.contexts.get(sessionId);
      expect(session).not.toBeNull();
      const userTurns = getMessages(session!.conversationHistory).filter(
        (message) => message.role === 'user',
      );
      expect(userTurns.some((message) => message.content === 'maxsteps prompt')).toBe(true);
    } finally {
      await bureau.dispose();
    }
  });
});

describe('AB-223: fire-terminal lifecycle events, fired by hand', () => {
  it('dispatches ScheduleCompletedEvent, correlated to the fired runId, for a fire that finishes successfully', async () => {
    const calls: RecordedCall[] = [];
    const bureau = await createManualBureau(
      createAgent({
        generate: createRecordingGenerate(calls),
        toolbox: createEmptyToolbox(),
        stopWhen: stopWhen.noToolCalls(),
      }),
    );

    try {
      const completed: ScheduleCompletedEvent[] = [];
      const failed: ScheduleFailedEvent[] = [];
      bureau.addEventListener(ScheduleCompletedEvent.type, (event) => completed.push(event));
      bureau.addEventListener(ScheduleFailedEvent.type, (event) => failed.push(event));

      const summary = await bureau.schedules.create({
        agentName: 'default',
        input: 'completes successfully',
        spec: '1m',
      });
      expect(summary).toBeDefined();

      await tickNext(bureau, summary!.id);
      await pollUntil(() => (completed.length >= 1 ? true : undefined), 'ScheduleCompletedEvent');
      await bureau.schedules.cancel(summary!.id);

      expect(completed[0]!.scheduleId).toBe(summary!.id);
      // A stateless fire's session id embeds its own runId (see
      // `buildScheduledRunServices`), so the correlated runId this event
      // carries is provably the SAME fire whose conversation was recorded.
      expect(calls[0]!.conversationId).toContain(completed[0]!.runId);
      expect(failed).toHaveLength(0);
    } finally {
      await bureau.dispose();
    }
  });

  it('dispatches ScheduleFailedEvent, not ScheduleCompletedEvent, for a fire whose finishReason is a failure classification', async () => {
    const bureau = await createManualBureau(
      createAgent({
        generate: async () => {
          throw new Error('deliberate scheduled-fire failure');
        },
        toolbox: createEmptyToolbox(),
        stopWhen: stopWhen.noToolCalls(),
      }),
    );

    try {
      const completed: ScheduleCompletedEvent[] = [];
      const failed: ScheduleFailedEvent[] = [];
      bureau.addEventListener(ScheduleCompletedEvent.type, (event) => completed.push(event));
      bureau.addEventListener(ScheduleFailedEvent.type, (event) => failed.push(event));

      const summary = await bureau.schedules.create({
        agentName: 'default',
        input: 'always fails',
        spec: '1m',
      });
      expect(summary).toBeDefined();

      await tickNext(bureau, summary!.id);
      await pollUntil(() => (failed.length >= 1 ? true : undefined), 'ScheduleFailedEvent');
      await bureau.schedules.cancel(summary!.id);

      expect(failed[0]!.scheduleId).toBe(summary!.id);
      expect(failed[0]!.runId.length).toBeGreaterThan(0);
      expect(completed).toHaveLength(0);
    } finally {
      await bureau.dispose();
    }
  });
});
