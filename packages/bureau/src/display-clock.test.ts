/**
 * COR-3319 — `BureauOptions.displayClock`: the clock of the times a person reads in a chat, apart
 * from the one that decides anything. A design-review capture holds it still so two boots show the
 * same times. These tests hold it far from the runtime's clock in both directions, so a time read on
 * the wrong one, or a stamp of one compared with a reading of the other, is years out.
 */
import { createManualRuntimeServices, type RuntimeClock } from '@lostgradient/lifecycle';
import { stopWhen, type Toolbox } from '@lostgradient/operative';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { createTool, createToolbox } from 'armorer';
import { describe, expect, it } from 'bun:test';
import { z } from 'zod';

import { EXPIRY_SWEEP_INTERVAL_MILLISECONDS } from './bureau-construction-support';
import {
  type Harness,
  openHarness,
  runAgentInput,
  startRequest,
} from './http/ag-ui-fixtures.test-support.ts';
import { readAgUiStream } from './http/ag-ui-stream.test-support.ts';
import { listHeldTasks } from './test';
import { DAY_MS, withLiveSettingsBureau } from './testing/live-settings-bureau.test-support.ts';

const HELD = Date.parse('2026-11-02T16:46:00.000Z');
const MINUTE = 60_000;
const TIME_TO_LIVE = 5 * MINUTE;

/** A display clock that reads one instant until `at` moves it. */
function heldClock() {
  let reading = HELD;
  const clock: RuntimeClock = {
    now: () => reading,
    nowISO: () => new Date(reading).toISOString(),
  };
  return { clock, at: (next: number) => void (reading = next) };
}

/** Real time far behind the display clock, and far ahead of it. */
const PAST = '2020-01-01T00:00:00.000Z';
const FUTURE = '2030-01-01T00:00:00.000Z';

const charge = (id: string) => ({
  kind: 'respond' as const,
  response: {
    content: 'Charging.',
    toolCalls: [{ id, name: 'charge-card', arguments: { cents: 500 } }],
  },
});
const say = (content: string) => ({
  kind: 'respond' as const,
  response: { content, toolCalls: [] },
});

interface World {
  readonly harness: Harness;
  readonly runtime: ReturnType<typeof createManualRuntimeServices>;
}

/** A Bureau whose one tool asks before it charges, with `display` as its display clock. */
async function withWorld<T>(
  options: {
    readonly origin: string;
    readonly display?: RuntimeClock;
    readonly script?: Parameters<typeof openHarness>[0]['script'];
    readonly maintenance?: 'automatic' | 'manual';
  },
  body: (world: World) => Promise<T>,
): Promise<T> {
  const { origin, display } = options;
  const runtime = createManualRuntimeServices({ origin, identifierSeed: 'display-clock' });
  const chargeCard = createTool({
    name: 'charge-card',
    version: '1.0.0',
    description: 'Charge a payment card',
    input: z.object({ cents: z.number() }),
    // Real time passes while the tool works, which a held clock must not show.
    execute: async ({ cents }) => {
      runtime.setTime(runtime.clock.now() + 3_000);
      return { charged: cents };
    },
  });
  const toolbox = createToolbox([chargeCard], {
    approvalSecret: 'display-clock-secret',
    approvalBindingTtlMs: TIME_TO_LIVE,
    approvalNow: (display ?? runtime.clock).now,
    policy: {
      beforeExecute: () => ({
        allow: false,
        status: 'needs_approval',
        reason: 'Operator approval required',
        action: { message: 'Approve charge' },
      }),
    },
  }) as unknown as Toolbox;
  const harness = await openHarness({
    script: options.script ?? [charge('call-1'), say('Charged.')],
    toolbox,
    storage: 'sqlite',
    bureauRuntime: runtime,
    maintenance: options.maintenance ?? 'manual',
    durableOwnership: { ownership: 'none' },
    ...(display === undefined ? {} : { displayClock: display }),
    stopWhen: stopWhen.some(stopWhen.pendingApproval(), stopWhen.noToolCalls()),
  });
  try {
    return await body({ harness, runtime });
  } finally {
    await harness.dispose();
  }
}

/** Every instant in `value`, by the path it is at, with ids left out of the path. */
function instantsOf(value: unknown, path: string, found: Record<string, number[]> = {}) {
  const at =
    typeof value === 'number' && value > Date.parse('2015-01-01')
      ? value
      : typeof value === 'string' && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(value)
        ? Date.parse(value)
        : undefined;
  if (at !== undefined) (found[path] ??= []).push(at);
  if (Array.isArray(value)) for (const entry of value) instantsOf(entry, `${path}[]`, found);
  else if (typeof value === 'object' && value !== null)
    for (const [key, entry] of Object.entries(value)) instantsOf(entry, `${path}.${key}`, found);
  return found;
}

const messagesOf = async (harness: Harness, threadId: string): Promise<unknown[]> => {
  const response = await harness.handler(
    new Request(`http://localhost/ag-ui/threads/${threadId}/messages`),
  );
  return ((await response.json()) as { messages: unknown[] }).messages;
};

/** A chat that asks to charge a card: its stream, and the review it waits on. */
async function askToCharge({ harness }: World, threadId = 'thread-1') {
  const frames = await readAgUiStream(
    await harness.handler(
      startRequest(
        runAgentInput({
          threadId,
          runId: `client-${threadId}`,
          messages: [{ id: `user-${threadId}`, role: 'user', content: 'charge it' }],
        }),
      ),
    ),
  );
  const review = harness.bureau.reviews.list().find(({ sessionId }) => sessionId === threadId);
  if (review === undefined || review.kind !== 'tool-approval') throw new Error('no approval');
  return { frames, review };
}

/** One chat from its question to its archive, and every time the pages read of it. */
async function chatTimes(world: World): Promise<Record<string, number[]>> {
  const { harness, runtime } = world;
  const { bureau } = harness;
  const { frames, review } = await askToCharge(world);
  const found = instantsOf(
    frames.map(({ event }) => ({ timestamp: event.timestamp })),
    'stream',
  );
  const binding = (review.approval as { readonly approvalBinding?: { readonly expiresAt: number } })
    .approvalBinding;
  instantsOf({ requestedAt: review.requestedAt, expiresAt: binding?.expiresAt }, 'asked', found);
  runtime.setTime(runtime.clock.now() + 90_000);
  // As the Chat approves it: a run that resumes the interrupt, which runs the call and replies.
  const resumed = await readAgUiStream(
    await harness.handler(
      startRequest(
        runAgentInput({
          runId: 'client-resume',
          messages: [],
          resume: [
            { interruptId: review.id, status: 'resolved', payload: { decision: 'approve' } },
          ],
        }),
      ),
    ),
  );
  instantsOf(
    resumed.map(({ event }) => ({ timestamp: event.timestamp })),
    'resumed',
    found,
  );
  const messages = await messagesOf(harness, 'thread-1');
  expect(JSON.stringify(messages)).toContain('Charged.');
  instantsOf(messages, 'messages', found);
  const listed = await bureau.contexts.list();
  instantsOf(
    listed.map(({ createdAt, updatedAt }) => ({ createdAt, updatedAt })),
    'chats',
    found,
  );
  instantsOf(await bureau.contexts.archive('thread-1'), 'archive', found);
  return found;
}

describe('the times a chat shows', () => {
  it('are the display clock’s on every boot, whatever the real time of each', async () => {
    const boot = (origin: string) =>
      withWorld({ origin, display: heldClock().clock }, (world) => chatTimes(world));
    const past = await boot(PAST);
    expect(Object.keys(past).toSorted()).toEqual(
      expect.arrayContaining([
        'archive.archivedAt',
        'asked.expiresAt',
        'asked.requestedAt',
        'chats[].createdAt',
        'chats[].updatedAt',
        'resumed[].timestamp',
        'stream[].timestamp',
      ]),
    );
    expect(Object.keys(past).some((path) => path.endsWith('toolTiming.startedAt'))).toBe(true);
    for (const [path, instants] of Object.entries(past)) {
      const from = path === 'asked.expiresAt' ? HELD + TIME_TO_LIVE : HELD;
      for (const instant of instants) {
        // Within the minute a page shows: chats that changed at one reading are a millisecond apart.
        expect([path, instant >= from && instant < from + 1_000]).toEqual([path, true]);
      }
    }
    expect(await boot(FUTURE)).toEqual(past);
  });

  it('are the runtime’s when the Bureau has no display clock', async () => {
    const found = await withWorld({ origin: PAST }, (world) => chatTimes(world));
    const origin = Date.parse(PAST);
    expect(found['asked.requestedAt']).toEqual([origin]);
    expect(found['asked.expiresAt']).toEqual([origin + TIME_TO_LIVE]);
    // The chat was asked, decided 90 s later, and its tool took 3 s.
    expect(found['chats[].createdAt']).toEqual([origin]);
    expect(found['chats[].updatedAt']).toEqual([origin + 93_000]);
    expect(found['archive.archivedAt']).toEqual([origin + 93_000]);
  });
});

describe('what compares a time a chat shows', () => {
  for (const [name, origin] of [
    ['behind', PAST],
    ['ahead', FUTURE],
  ] as const) {
    it(`expires an approval by the display clock with real time ${name}`, async () => {
      const display = heldClock();
      await withWorld({ origin, display: display.clock }, async (world) => {
        const { harness, runtime } = world;
        const { review } = await askToCharge(world);
        // Its lifetime passes in real time only, and a pass sweeps: it is still waiting.
        runtime.setTime(runtime.clock.now() + 2 * TIME_TO_LIVE);
        await harness.bureau.maintain();
        const [waiting] = harness.bureau.reviews.list();
        expect(waiting?.id).toBe(review.id);
        expect(waiting?.ageMilliseconds).toBe(0);
        // It passes on the display clock: the list drops it, and the pass records it expired.
        display.at(HELD + TIME_TO_LIVE);
        expect(harness.bureau.reviews.list()).toEqual([]);
        await harness.bureau.maintain();
        await waitUntil(
          async () => {
            const recorded = await harness.bureau.reviews.get(review.id);
            return recorded?.status === 'expired';
          },
          { message: 'the approval to be recorded expired' },
        );
      });
    });

    it(`deletes a chat past its window by the display clock with real time ${name}`, async () => {
      const display = heldClock();
      const runtime = createManualRuntimeServices({ origin });
      await withLiveSettingsBureau(
        async ({ change, bureau, settledTask }) => {
          await settledTask();
          await change({ 'retention.chats': { olderThan: DAY_MS } });
          runtime.setTime(runtime.clock.now() + 2 * DAY_MS);
          await bureau.maintain();
          expect(await bureau.contexts.list()).toHaveLength(1);
          display.at(HELD + 2 * DAY_MS);
          await bureau.maintain();
          expect(await bureau.contexts.list()).toHaveLength(0);
        },
        { runtime, displayClock: display.clock },
      );
    });
  }
});

describe('what a held display clock leaves on the runtime’s', () => {
  it('fires the Bureau’s own timers as real time passes', async () => {
    const display = heldClock();
    await withWorld(
      { origin: PAST, display: display.clock, maintenance: 'automatic' },
      async (world) => {
        const { review } = await askToCharge(world);
        display.at(HELD + TIME_TO_LIVE);
        // No host call sweeps it: only the maintenance timer, which counts the runtime's time.
        await world.runtime.advance(EXPIRY_SWEEP_INTERVAL_MILLISECONDS);
        await waitUntil(
          async () => {
            const recorded = await world.harness.bureau.reviews.get(review.id);
            return recorded?.status === 'expired';
          },
          { message: 'the timer to sweep the approval' },
        );
      },
    );
  });

  it('records when each task started in real time', async () => {
    await withWorld({ origin: PAST, display: heldClock().clock }, async (world) => {
      await askToCharge(world);
      const tasks = listHeldTasks(world.harness.bureau).map(({ startedAt }) => ({ startedAt }));
      expect(tasks.length).toBeGreaterThan(0);
      const instants = Object.values(instantsOf(tasks, 'tasks')).flat();
      expect(instants.length).toBeGreaterThan(0);
      for (const instant of instants) expect(instant).toBeLessThan(Date.parse('2021-01-01'));
    });
  });
});

describe('records with equal times', () => {
  it('lists chats in the order they were last written on a clock that stands still', async () => {
    await withWorld(
      {
        origin: PAST,
        display: heldClock().clock,
        script: [charge('call-1'), charge('call-2'), charge('call-3')],
      },
      async (world) => {
        // Ids that sort against the order they are made in, so an id tie-break would show.
        for (const threadId of ['zeta', 'mike', 'alpha']) await askToCharge(world, threadId);
        const listed = await world.harness.bureau.contexts.list();
        expect(listed.map(({ id }) => id)).toEqual(['alpha', 'mike', 'zeta']);
      },
    );
  });
});

describe('what is stored', () => {
  /** The path and type of every field of every stored record, with ids and times named alike. */
  async function storedShapes(display?: RuntimeClock): Promise<string[]> {
    return withWorld({ origin: PAST, ...(display && { display }) }, async (world) => {
      await chatTimes(world);
      const { kv } = world.harness.bureau.internals;
      const shapes = new Set<string>();
      const nameless = (text: string): string =>
        text
          .replaceAll(/[0-9a-f]{8}-[0-9a-f-]{27,}/g, '<id>')
          .replaceAll(/[0-9a-f]{16,}/g, '<digest>')
          .replaceAll(/\d+/g, '<n>');
      const walk = (value: unknown, path: string): void => {
        shapes.add(`${path}: ${Array.isArray(value) ? 'array' : typeof value}`);
        if (typeof value !== 'object' || value === null) return;
        for (const [key, entry] of Object.entries(value)) walk(entry, `${path}.${nameless(key)}`);
      };
      for (const key of await kv!.list('')) {
        let value: unknown;
        try {
          value = JSON.parse((await kv!.get(key)) ?? 'null');
        } catch {
          // The engine's own records are not text. It takes no display clock, so its keys suffice.
          shapes.add(`${nameless(key)}: not JSON`);
          continue;
        }
        walk(value, nameless(key));
      }
      return [...shapes].toSorted();
    });
  }

  it('has the same records and fields with a display clock as without one', async () => {
    const plain = await storedShapes();
    expect(plain.length).toBeGreaterThan(20);
    expect(await storedShapes(heldClock().clock)).toEqual(plain);
  });
});
