/**
 * Scheduled fires that wait on Weft's scheduler poller for more than the fast lane's budget: a
 * stateless interval fire is started by the poller itself and runs with a fresh session per fire,
 * and a fire that is in flight when its Bureau stops is recovered by the next Bureau over the same
 * storage, not cancelled with its schedule.
 *
 * Each fire is started by the poller on real elapsed time (a `1s` schedule on a one-second poll),
 * so these are slow by nature and live in the `test:slow` lane (COR-1576). The first occurrence is
 * due one second after the schedule is created and fires on the first poll tick after that, so a
 * fire lands between one and two seconds after creation, depending on where the ticks fall (the
 * first occurrence reliably fires now that a tick's own lateness is no longer a missed fire,
 * COR-1616). What a fire does once it has started (a recurring session that accumulates, a fire
 * that ends on maximum-steps, the completed and failed lifecycle events) is asserted in
 * `schedule-fire.test.ts`, where the test ticks the schedule by hand instead of waiting on the
 * poller.
 */

import type {
  GenerateContext,
  GenerateFunction,
  GenerateResponse,
  Toolbox,
} from '@lostgradient/operative';
import { stopWhen, createAgent } from '@lostgradient/operative';
import { createToolbox } from 'armorer';
import { describe, expect, it } from 'bun:test';
import { getMessages } from 'conversationalist';
import { createBureau } from './create-bureau';
import type { AgentDefinitions } from './agent-catalog';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { MemoryStorage } from '@lostgradient/storage';
import { createSqliteStorageFixture } from './test/storage-fixtures';

/** Real-wall-clock poll — `engine.schedule` ticks fire on actual elapsed time. */
async function waitForReal(condition: () => boolean | Promise<boolean>): Promise<true> {
  await waitUntil(condition, { message: 'waitForReal' });
  return true;
}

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

describe('D6 scheduled-fire path (#109)', () => {
  it('fires a stateless interval schedule and runs the agent with a fresh session per fire', async () => {
    const calls: RecordedCall[] = [];
    const bureau = await createBureau<AgentDefinitions>({
      agents: {
        default: createAgent({
          generate: createRecordingGenerate(calls),
          toolbox: createEmptyToolbox(),
          instructions: 'You are a scheduled agent.',
          stopWhen: stopWhen.noToolCalls(),
        }),
      },
      storage: new MemoryStorage(),
      durable: true,
    });

    try {
      // A bare duration shorthand ('1s') is registered as an interval
      // ({ every: '1s' }), not cron — see toScheduleSpec.
      const summary = await bureau.schedules.create({
        agentName: 'default',
        input: 'stateless tick prompt',
        spec: '1s',
      });
      expect(summary).toBeDefined();

      const fired = await waitForReal(() => calls.length >= 1);
      // Stop further fires before asserting so the count is stable.
      await bureau.schedules.cancel(summary!.id);

      expect(fired).toBe(true);
      // The agent body actually ran with the scheduled prompt.
      expect(calls[0]!.userPrompts).toContain('stateless tick prompt');
      // A fresh per-fire session still seeds the bureau systemPrompt, exactly as
      // a normal run into a new session does: [system, user].
      expect(calls[0]!.systemPrompts).toContain('You are a scheduled agent.');
      expect(calls[0]!.roles).toEqual(['system', 'user']);
      // Each stateless fire mints its own session id, so no two fires collide.
      const ids = calls.map((call) => call.conversationId);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids[0]!.startsWith('sched-')).toBe(true);
    } finally {
      bureau.dispose();
    }
  });

  it('recovers an in-flight scheduled fire across a bureau restart without cancelling it', async () => {
    const database = createSqliteStorageFixture();

    try {
      let bureauACall: RecordedCall | undefined;
      const bureauA = await createBureau<AgentDefinitions>({
        agents: {
          default: createAgent({
            generate: async (context: GenerateContext) => {
              const messages = context.conversation.getMessages();
              bureauACall = {
                conversationId: context.conversation.current.id,
                messageCount: messages.length,
                roles: messages.map((message) => message.role),
                userPrompts: messages
                  .filter(
                    (message) => message.role === 'user' && typeof message.content === 'string',
                  )
                  .map((message) => message.content as string),
                systemPrompts: messages
                  .filter(
                    (message) => message.role === 'system' && typeof message.content === 'string',
                  )
                  .map((message) => message.content as string),
              };
              return new Promise<never>(() => {});
            },
            toolbox: createEmptyToolbox(),
            instructions: 'You are a recoverable scheduled agent.',
            stopWhen: stopWhen.noToolCalls(),
          }),
        },
        storage: database.storage,
        durable: true,
      });

      const schedule = await bureauA.schedules.create({
        agentName: 'default',
        input: 'recover this scheduled fire',
        spec: '1s',
      });
      expect(schedule).toBeDefined();

      const bureauAStartedFire = await waitForReal(() => bureauACall !== undefined);
      expect(bureauAStartedFire).toBe(true);
      const recoveredSessionId = bureauACall!.conversationId;
      expect(recoveredSessionId.startsWith(`sched-${schedule!.id}-`)).toBe(true);

      await bureauA.dispose();

      let resolveRecoveredGenerate: ((response: GenerateResponse) => void) | undefined;
      const recoveredGenerate = new Promise<GenerateResponse>((resolve) => {
        resolveRecoveredGenerate = resolve;
      });
      let bureauBCall: RecordedCall | undefined;
      const bureauB = await createBureau<AgentDefinitions>({
        agents: {
          default: createAgent({
            generate: async (context: GenerateContext) => {
              const messages = context.conversation.getMessages();
              bureauBCall = {
                conversationId: context.conversation.current.id,
                messageCount: messages.length,
                roles: messages.map((message) => message.role),
                userPrompts: messages
                  .filter(
                    (message) => message.role === 'user' && typeof message.content === 'string',
                  )
                  .map((message) => message.content as string),
                systemPrompts: messages
                  .filter(
                    (message) => message.role === 'system' && typeof message.content === 'string',
                  )
                  .map((message) => message.content as string),
              };
              return recoveredGenerate;
            },
            toolbox: createEmptyToolbox(),
            instructions: 'You are a recoverable scheduled agent.',
            stopWhen: stopWhen.noToolCalls(),
          }),
        },
        storage: database.open(),
        durable: true,
      });

      try {
        await bureauB.schedules.cancel(schedule!.id);

        const bureauBRecoveredFire = await waitForReal(() => bureauBCall !== undefined);
        expect(bureauBRecoveredFire).toBe(true);
        expect(bureauBCall!.conversationId).toBe(recoveredSessionId);
        expect(bureauBCall!.userPrompts).toContain('recover this scheduled fire');

        resolveRecoveredGenerate!({
          content: 'recovered scheduled fire completed',
          toolCalls: [],
        });

        const persisted = await waitForReal(async () => {
          const session = await bureauB.contexts.get(recoveredSessionId);
          if (!session) return false;
          return getMessages(session.conversationHistory).some(
            (message) =>
              typeof message.content === 'string' &&
              message.content.includes('recovered scheduled fire completed'),
          );
        });
        expect(persisted).toBe(true);

        const session = await bureauB.contexts.get(recoveredSessionId);
        expect(session).not.toBeNull();
        const messages = getMessages(session!.conversationHistory);
        expect(messages.some((message) => message.content === 'recover this scheduled fire')).toBe(
          true,
        );
        expect(session!.metadata['lastRunStatus']).not.toBe('running');
      } finally {
        await bureauB.dispose();
      }
    } finally {
      await database.dispose();
    }
  });
});
