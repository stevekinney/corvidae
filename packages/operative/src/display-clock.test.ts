/**
 * COR-3319 — a clock for the times a person reads, apart from the one that decides anything. With
 * none given, each stamp reads the runtime's clock as it always did; with one that stands still, a
 * session's times and a tool call's are its reading, sessions keep the order they changed in, and
 * the outbox's claims still run out in the runtime's time.
 */
import { createManualRuntimeServices, type RuntimeClock } from '@lostgradient/lifecycle';
import { MemoryStorage, textValueStore } from '@lostgradient/storage';
import { createTool, createToolbox } from 'armorer';
import { describe, expect, it } from 'bun:test';
import { createConversationHistory } from 'conversationalist';
import { z } from 'zod';

import { createAgentSession } from './agent-session';
import { noToolCalls } from './conditions';
import { createActiveRun } from './create-run';
import { nextDisplayStamp, runConversationEnvironment } from './display-clock';
import { createSessionStore } from './session/create-session-store';
import { createStore } from './store/store';
import { TOOL_TIMING_METADATA_KEY } from './tool-timing';

const HELD = '2026-11-02T16:46:00.000Z';
const MINUTE = 60_000;

/** A display clock that reads one instant until `at` moves it. */
function heldClock(instant = Date.parse(HELD)) {
  let reading = instant;
  const clock: RuntimeClock = {
    now: () => reading,
    nowISO: () => new Date(reading).toISOString(),
  };
  return { clock, at: (next: number) => void (reading = next) };
}

/** Real time far behind the display clock, and far ahead of it. */
const RUNTIMES = [
  { name: 'years behind', origin: '2020-01-01T00:00:00.000Z' },
  { name: 'years ahead', origin: '2030-01-01T00:00:00.000Z' },
] as const;

const newSession = (id: string) =>
  createAgentSession({
    agentName: 'assistant',
    conversationHistory: createConversationHistory(),
    id,
  });

function openSessions(options: { displayClock?: RuntimeClock; origin?: string } = {}) {
  const runtime = createManualRuntimeServices({ origin: options.origin ?? RUNTIMES[0].origin });
  const kv = textValueStore(new MemoryStorage());
  const store = createSessionStore(kv, { runtime, displayClock: options.displayClock });
  return { runtime, kv, store };
}

describe('nextDisplayStamp', () => {
  it('is the reading, or one millisecond past the newest stamp issued at that reading', () => {
    const { clock } = heldClock();
    const at = (milliseconds: number) => new Date(Date.parse(HELD) + milliseconds).toISOString();
    expect(nextDisplayStamp(clock, [])).toBe(HELD);
    expect(nextDisplayStamp(clock, [at(0)])).toBe(at(1));
    expect(nextDisplayStamp(clock, [at(2), at(0), at(1)])).toBe(at(3));
    // An older stamp, and one a minute or more ahead, were not issued at this reading.
    expect(nextDisplayStamp(clock, [at(-5), at(MINUTE), 'not a date'])).toBe(HELD);
  });
});

describe('a run on a display clock', () => {
  it('stamps its messages on it, and on what the runtime decides without one', () => {
    const runtime = createManualRuntimeServices();
    expect(runConversationEnvironment({ runtime })).toEqual({ runtime });
    const environment = runConversationEnvironment({ runtime, displayClock: heldClock().clock });
    expect(environment.runtime).toBe(runtime);
    expect(environment.now?.()).toBe(HELD);
  });

  async function toolRun(displayClock?: RuntimeClock) {
    const runtime = createManualRuntimeServices({ origin: RUNTIMES[0].origin });
    const lookUp = createTool({
      name: 'look-up',
      description: 'Takes three seconds.',
      input: z.object({}),
      execute: async () => {
        await runtime.advance(3_000);
        return 'found';
      },
    });
    const { result } = createActiveRun({
      runtime,
      ...(displayClock === undefined ? {} : { displayClock }),
      conversation: createConversationHistory(),
      toolbox: createToolbox([lookUp]),
      stopWhen: noToolCalls(),
      generate: async ({ step }) =>
        step === 0
          ? { content: '', toolCalls: [{ id: 'call-1', name: 'look-up', arguments: {} }] }
          : { content: 'done', toolCalls: [] },
    });
    const { conversation } = await result;
    const messages = conversation.getMessages();
    const timing = messages.find((message) => message.toolResult !== undefined)?.metadata[
      TOOL_TIMING_METADATA_KEY
    ];
    return { timing, writtenAt: new Set(messages.map((message) => message.createdAt)) };
  }

  it('records a call’s start and end on the runtime’s clock when it has no other', async () => {
    const { timing, writtenAt } = await toolRun();
    expect(timing).toEqual({
      startedAt: '2020-01-01T00:00:00.000Z',
      endedAt: '2020-01-01T00:00:03.000Z',
    });
    expect([...writtenAt].every((at) => at.startsWith('2020-01-01T00:00:0'))).toBe(true);
  });

  it('records both on the display clock, however long the call took', async () => {
    const { timing, writtenAt } = await toolRun(heldClock().clock);
    expect(timing).toEqual({ startedAt: HELD, endedAt: HELD });
    expect([...writtenAt]).toEqual([HELD]);
  });
});

describe('the run store', () => {
  it('says when an action is shown to have happened only when it has a display clock', async () => {
    const actionsOf = async (displayClock?: RuntimeClock) => {
      const runtime = createManualRuntimeServices({ origin: RUNTIMES[0].origin });
      const store = createStore({ runtime, displayClock });
      const run = createActiveRun({
        runtime,
        conversation: createConversationHistory(),
        toolbox: createToolbox([]),
        stopWhen: noToolCalls(),
        generate: async () => ({ content: 'done', toolCalls: [] }),
      });
      store.register(run, 'run-1');
      await run.result;
      const { actions } = store.getState();
      expect(actions.length).toBeGreaterThan(0);
      return actions;
    };
    for (const action of await actionsOf()) expect('displayedAt' in action).toBe(false);
    for (const action of await actionsOf(heldClock().clock)) {
      expect(action.displayedAt).toBe(Date.parse(HELD));
      expect(action.timestamp).toBe(Date.parse(RUNTIMES[0].origin));
    }
  });
});

describe('the session store', () => {
  it('without a display clock keeps the caller’s createdAt and stamps updatedAt on the runtime’s', async () => {
    const { runtime, store } = openSessions();
    const session = newSession('chat');
    session.createdAt = '2019-06-01T00:00:00.000Z';
    await store.save(session);
    await runtime.advance(5_000);
    const loaded = await store.load('chat');
    await store.save(loaded!);
    const saved = await store.load('chat');
    expect(saved?.createdAt).toBe('2019-06-01T00:00:00.000Z');
    expect(saved?.updatedAt).toBe('2020-01-01T00:00:05.000Z');
  });

  for (const { name, origin } of RUNTIMES) {
    it(`on a held clock with real time ${name} lists sessions in the order they changed`, async () => {
      const { clock } = heldClock();
      const { runtime, store } = openSessions({ displayClock: clock, origin });
      // Ids that sort against the order the sessions are made in, so an id tie-break would show.
      for (const id of ['zeta', 'mike', 'alpha']) {
        await store.save(newSession(id));
        await runtime.advance(1_000);
      }
      const newestFirst = async () => {
        const listed = await store.list();
        return listed.map((session) => session.id);
      };
      expect(await newestFirst()).toEqual(['alpha', 'mike', 'zeta']);
      const zeta = await store.load('zeta');
      await store.save(zeta!);
      expect(await newestFirst()).toEqual(['zeta', 'alpha', 'mike']);
      const summaries = await store.list();
      for (const { createdAt, updatedAt } of summaries) {
        expect(createdAt.startsWith('2026-11-02T16:46:00.')).toBe(true);
        expect(updatedAt.startsWith('2026-11-02T16:46:00.')).toBe(true);
      }
      expect(summaries.find(({ id }) => id === 'zeta')?.createdAt).toBe(HELD);
    });

    it(`judges a session’s age on that clock alone with real time ${name}`, async () => {
      const display = heldClock();
      const { runtime, store } = openSessions({ displayClock: display.clock, origin });
      await store.save(newSession('chat'));
      await runtime.advance(10 * MINUTE);
      expect(await store.cleanup({ olderThan: MINUTE })).toBe(0);
      display.at(Date.parse(HELD) + 2 * MINUTE);
      expect(await store.cleanup({ olderThan: MINUTE })).toBe(1);
    });
  }

  it('gives two boots the same times, whatever the real time of each', async () => {
    const boot = async (origin: string) => {
      const { runtime, store } = openSessions({ displayClock: heldClock().clock, origin });
      for (const id of ['first', 'second']) {
        await store.save(newSession(id));
        await runtime.advance(origin === RUNTIMES[0].origin ? 10 : 7_000);
      }
      const listed = await store.list();
      return listed.map(({ id, createdAt, updatedAt }) => [id, createdAt, updatedAt]);
    };
    expect(await boot(RUNTIMES[1].origin)).toEqual(await boot(RUNTIMES[0].origin));
  });

  it('keeps an outbox claim, and its running out, on the runtime’s clock', async () => {
    const { runtime, store } = openSessions({ displayClock: heldClock().clock });
    await store.save(newSession('chat'));
    const [entry] = await store.outbox.pending();
    const claim = (owner: string) =>
      store.outbox.claim(entry!.ordinal, { owner, until: runtime.clock.now() + 1_000 });
    expect(await claim('first')).toMatchObject({ claimed: true });
    expect(await claim('second')).toMatchObject({ claimed: false });
    await runtime.advance(1_001);
    expect(await claim('second')).toMatchObject({ claimed: true });
  });

  it('stores the same fields with a display clock as without one', async () => {
    const stored = async (displayClock?: RuntimeClock) => {
      const { kv, store } = openSessions(displayClock === undefined ? {} : { displayClock });
      await store.save(newSession('chat'));
      const fields: string[] = [];
      const walk = (value: unknown, path: string): void => {
        fields.push(`${path}:${Array.isArray(value) ? 'array' : typeof value}`);
        if (typeof value !== 'object' || value === null) return;
        for (const [key, entry] of Object.entries(value)) walk(entry, `${path}.${key}`);
      };
      for (const key of await kv.list('')) walk(JSON.parse((await kv.get(key))!), key);
      return fields.toSorted();
    };
    const plain = await stored();
    expect(plain.some((field) => field.includes('updatedAt'))).toBe(true);
    expect(await stored(heldClock().clock)).toEqual(plain);
  });
});
