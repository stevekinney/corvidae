/**
 * COR-3319 — `BureauOptions.displayClock`: the clock of the times a person reads in a chat, apart
 * from the one that decides anything. A design-review capture holds it still so two boots show the
 * same times. These tests hold it far from the runtime's clock in both directions, so a time read on
 * the wrong one, or a stamp of one compared with a reading of the other, is years out.
 */
import {
  createOperationHandler,
  createOperationHandlerAuthenticator,
  principalFromApiKey,
} from '@lostgradient/backchannel';
import { createManualRuntimeServices, type RuntimeClock } from '@lostgradient/lifecycle';
import { createAgent, stopWhen, type Toolbox } from '@lostgradient/operative';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { WEFT_SCOPE_VOCABULARY } from '@lostgradient/weft';
import { createTool, createToolbox } from 'armorer';
import { describe, expect, it } from 'bun:test';
import { z } from 'zod';

import { EXPIRY_SWEEP_INTERVAL_MILLISECONDS } from './bureau-construction-support';
import { ContextBusyError } from './bureau-errors';
import type { PendingReview, PendingToolApprovalReview } from './bureau-types/reviews';
import { bureauReviewsOperations } from './http/bureau-reviews-operations.ts';
import { BUREAU_SCOPES } from './http/bureau-scopes.ts';
import { buildBureauHandlerHost } from './http/create-bureau-handler.ts';
import {
  attachThreadRequest,
  type Harness,
  openHarness,
  runAgentInput,
  startRequest,
} from './http/ag-ui-fixtures.test-support.ts';
import { readAgUiStream } from './http/ag-ui-stream.test-support.ts';
import { listHeldTasks, runTask } from './test';
import { startFileBureau } from './testing/agent-file-bureau.test-support';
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
const ask = (id: string) => ({
  kind: 'respond' as const,
  response: {
    content: '',
    toolCalls: [
      {
        id,
        name: 'requestHumanInput',
        arguments: { signalName: `signal-${id}`, prompt: 'Which one?' },
      },
    ],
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
      beforeExecute: ({ toolName }) =>
        toolName === 'charge-card'
          ? {
              allow: false,
              status: 'needs_approval',
              reason: 'Operator approval required',
              action: { message: 'Approve charge' },
            }
          : { allow: true },
    },
  }) as unknown as Toolbox;
  const harness = await openHarness({
    script: options.script ?? [charge('call-1'), say('Charged.')],
    toolbox,
    storage: 'sqlite',
    bureauRuntime: runtime,
    maintenance: options.maintenance ?? 'manual',
    // The stream's own services, which stamp its events when there is no display clock.
    agUi: { runtime },
    durableOwnership: { ownership: 'none' },
    ...(display === undefined ? {} : { displayClock: display }),
    stopWhen: stopWhen.some(
      stopWhen.pendingApproval(),
      stopWhen.toolCalled('requestHumanInput'),
      stopWhen.noToolCalls(),
    ),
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

/** A chat's first turn, whatever its script does: the stream, and the review it waits on. */
async function startChat({ harness }: World, threadId: string) {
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
  if (review === undefined) throw new Error('no review');
  return { frames, review };
}

/** A chat that asks to charge a card: its stream, and the approval it waits on. */
async function askToCharge(world: World, threadId = 'thread-1') {
  const { frames, review } = await startChat(world, threadId);
  if (review.kind !== 'tool-approval') throw new Error('no approval');
  return { frames, review };
}

/** One operation, as a page calls it, over the Bureau's own handler or over `host`. */
async function call<Result>(
  { harness }: World,
  method: string,
  params: unknown,
  handler: (request: Request) => Promise<Response> = harness.handler,
): Promise<Result> {
  const response = await handler(
    new Request('http://localhost/jsonrpc', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(handler === harness.handler ? {} : { 'X-API-Key': 'tester' }),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    }),
  );
  const { result, error } = (await response.json()) as { result: Result; error?: unknown };
  if (error !== undefined) throw new Error(JSON.stringify(error));
  return result;
}

type ListedReviews = {
  readonly reviews: readonly { readonly id: string; readonly requestedAt: number }[];
};
type ListedTasks = {
  readonly tasks: readonly {
    readonly status: string;
    readonly createdAt: string;
    readonly updatedAt: string;
  }[];
};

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

  it('are the display clock’s in a chat the Bureau starts itself', async () => {
    await withWorld(
      { origin: FUTURE, display: heldClock().clock, script: [say('Hello.')] },
      async ({ harness: { bureau } }) => {
        await runTask(bureau, 'assistant', 'hello', { contextId: 'thread-1' });
        const chat = await bureau.contexts.get('thread-1');
        const question = Object.values(chat!.conversationHistory.messages).find(
          ({ role }) => role === 'user',
        );
        expect(Date.parse(question!.createdAt)).toBe(HELD);
      },
    );
  });

  it('are the display clock’s in an approval of an agent whose overrides rebuilt its toolbox', async () => {
    const runtime = createManualRuntimeServices({ origin: FUTURE });
    const lookup = createTool({
      name: 'lookup',
      version: '1.0.0',
      description: 'Look up a card',
      input: z.object({}),
      execute: async () => 'found',
    });
    const file = await startFileBureau({
      agents: {
        clerk: createAgent({
          name: 'clerk',
          generate: async () => ({
            content: '',
            toolCalls: [{ id: 'call-1', name: 'lookup', arguments: {} }],
          }),
          // The host left out `approvalNow`, which signs on the process's own clock.
          toolbox: createToolbox([lookup]) as unknown as Toolbox,
          stopWhen: stopWhen.pendingApproval(),
        }),
      },
      overrides: {
        runtime,
        displayClock: heldClock().clock,
        agentApprovalSecret: 'display-clock-secret',
      },
    });
    try {
      const { overrides } = file.bureau.agents;
      const before = await overrides.get('clerk');
      await overrides.save(
        'clerk',
        { approvals: { lookup: 'always' } },
        { expectedHash: before!.hash },
      );
      await runTask(file.bureau, 'clerk', 'look it up', { contextId: 'thread-1' });
      const [review] = file.bureau.reviews.list();
      if (review?.kind !== 'tool-approval') throw new Error('no approval');
      expect(instantsOf(review.approval, 'approval')['approval.approvalBinding.issuedAt']).toEqual([
        HELD,
      ]);
    } finally {
      await file.dispose();
    }
  });

  it('are the runtime’s when the Bureau has no display clock', async () => {
    const found = await withWorld({ origin: PAST }, (world) => chatTimes(world));
    const origin = Date.parse(PAST);
    // The stream's events before the decision, and after the approved tool ran.
    expect(new Set(found['stream[].timestamp'])).toEqual(new Set([origin]));
    expect(new Set(found['resumed[].timestamp'])).toEqual(new Set([origin + 93_000]));
    const decided = Object.entries(found).filter(([path]) => path.endsWith('.decidedAt'));
    // Approved at ninety seconds, and written with the answer once the tool's three had passed.
    expect(decided.flatMap(([, instants]) => instants)).toEqual([origin + 93_000]);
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

    /**
     * A chat whose approval only its stored session tells a second Bureau of, opened before the
     * approval was asked: `body` sees it while it waits, and again once it expired on the display
     * clock, with nothing swept. Real time is years to one side, so one of the two reads wrong on it.
     */
    async function onPeer(body: (peer: Harness, state: 'waiting' | 'expired') => Promise<void>) {
      const display = heldClock();
      await withWorld({ origin, display: display.clock }, async (world) => {
        const peer = await world.harness.peer([say('Answered by the peer.')]);
        try {
          await askToCharge(world);
          expect(peer.bureau.reviews.list()).toEqual([]);
          await body(peer, 'waiting');
          display.at(HELD + TIME_TO_LIVE);
          await body(peer, 'expired');
        } finally {
          await peer.dispose();
        }
      });
    }

    it(`archives a chat once its approval expired by the display clock with real time ${name}`, async () => {
      await onPeer(async (peer, state) => {
        const archived = peer.bureau.contexts.archive('thread-1');
        if (state === 'waiting') {
          expect(await rejectionOf(archived)).toBeInstanceOf(ContextBusyError);
        } else {
          expect(await archived).toMatchObject({ changed: true });
        }
      });
    });

    it(`attaches to a chat until its approval expires by the display clock with real time ${name}`, async () => {
      await onPeer(async (peer, state) => {
        const [first] = await readAgUiStream(await peer.handler(attachThreadRequest('thread-1')));
        expect(first?.event).toMatchObject(
          state === 'waiting' ? { type: 'RUN_STARTED' } : { code: 'RUN_NOT_FOUND' },
        );
      });
    });

    it(`starts a chat's next turn once its approval expired by the display clock with real time ${name}`, async () => {
      await onPeer(async (peer, state) => {
        const [first] = await readAgUiStream(
          await peer.handler(
            startRequest(
              runAgentInput({
                runId: `client-${state}`,
                messages: [{ id: `user-${state}`, role: 'user', content: 'and now?' }],
              }),
            ),
          ),
        );
        expect(first?.event).toMatchObject(
          state === 'waiting' ? { code: 'THREAD_BUSY' } : { type: 'RUN_STARTED' },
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

/** The reviews operations over the Bureau, with a policy only a review's signed evidence passes. */
function reviewedHandler({ harness }: World) {
  const host = {
    ...buildBureauHandlerHost(harness.bureau, []),
    ownership: { runOwner: async () => undefined, mayAccess: () => true },
    reviewedProvenance: async (review: PendingToolApprovalReview) =>
      review.approval.approvalToken === undefined ? ('unresolved' as const) : ('verified' as const),
    reviewPolicy: {
      matches: (review: PendingReview) =>
        review.kind === 'tool-approval' && review.approval.approvalToken !== undefined,
      mayRead: () => true,
      mayDecide: () => true,
      effect: async () => undefined,
    },
  };
  return createOperationHandler({
    operations: bureauReviewsOperations,
    host,
    authenticate: createOperationHandlerAuthenticator(
      {
        resolveApiKeyPrincipal: async () => principalFromApiKey({ subject: 'tester', scopes: [] }),
        auditSink: () => undefined,
      },
      { scopeVocabulary: WEFT_SCOPE_VOCABULARY, additionalScopes: BUREAU_SCOPES },
    ),
  });
}

describe('a review on a display clock', () => {
  /** The `requestedAt` its audit entry holds, and the one its resolved record does. */
  async function keptTimes({ harness }: World, id: string, runId: string) {
    const entries = await harness.bureau.internals.auditTrail!.query({ runId });
    const audited = entries.flatMap(({ type, detail }) => {
      const { review } = (detail ?? {}) as { review?: { id: string; requestedAt: number } };
      return type.startsWith('review.') && review?.id === id ? [review.requestedAt] : [];
    });
    const resolved = await harness.bureau.reviews.listResolved();
    return { audited, recorded: resolved.find(({ review }) => review.id === id) };
  }

  for (const [name, origin] of [
    ['behind', PAST],
    ['ahead', FUTURE],
  ] as const) {
    it(`is audited and recorded at one real time with real time ${name}, so a decided one stays listed`, async () => {
      await withWorld(
        { origin, display: heldClock().clock, script: [charge('call-1'), ask('call-2')] },
        async (world) => {
          const { harness, runtime } = world;
          const { review } = await askToCharge(world);
          const child = harness.bureau.childApprovals.requestDecision!({
            parentRunId: review.runId,
            childRunId: 'codex-1',
            requestId: '1',
            protocol: 'codex',
            action: 'command',
            command: 'bun test',
            prompt: 'Codex asks to run bun test',
            signal: new AbortController().signal,
          });
          await waitUntil(() => harness.bureau.reviews.list().length === 2, {
            message: 'the child approval to be asked',
          });
          const askedBy = runtime.clock.now();
          runtime.setTime(askedBy + 90_000);
          const pending = harness.bureau.reviews.list();
          expect(pending.map(({ ageMilliseconds }) => ageMilliseconds)).toEqual([0, 0]);
          for (const { id } of pending) {
            await harness.bureau.reviews.resolve({
              id,
              decision: 'deny',
              principal: 'api-key:me',
              decisionSurface: 'reviews',
            });
          }
          // What the chat says of the decision is on the display clock.
          expect(await child).toEqual({
            outcome: 'deny',
            decisionSurface: 'reviews',
            decidedAt: HELD,
          });
          // The approval's record holds no signed evidence, so the list compares it with the audited one.
          const listed = await call<ListedReviews>(
            world,
            'bureau.reviews.list',
            { status: 'resolved' },
            reviewedHandler(world),
          );
          expect(listed.reviews.map(({ id }) => id)).toContain(review.id);
          for (const { id, runId } of pending) {
            const { audited, recorded } = await keptTimes(world, id, runId);
            // Asked in real time, and decided ninety seconds of it later.
            expect([id, audited]).toEqual([id, [askedBy]]);
            expect(recorded?.review.requestedAt).toBe(askedBy);
            expect(recorded?.decidedAt).toBe(askedBy + 90_000);
          }
        },
      );
    });

    it(`shows its chat's saved time once restored, and is recorded in real time with real time ${name}`, async () => {
      const display = heldClock();
      await withWorld({ origin, display: display.clock }, async (world) => {
        const { review } = await askToCharge(world);
        // Each save is stamped a millisecond after the one before while the clock is held.
        const chat = await world.harness.bureau.contexts.get('thread-1');
        const savedAt = Date.parse(chat!.updatedAt);
        expect(Math.floor(savedAt / MINUTE)).toBe(HELD / MINUTE);
        const sinceSaved = HELD + MINUTE - savedAt;
        display.at(HELD + MINUTE);
        const restored = await world.harness.restart([]);
        try {
          const bootedAt = world.runtime.clock.now();
          await waitUntil(() => restored.bureau.reviews.list().length === 1, {
            message: 'the approval to be restored',
          });
          // However long the host runs on, the chat reads the time it was saved with.
          world.runtime.setTime(bootedAt + 30_000);
          const [shown] = restored.bureau.reviews.list();
          expect([shown?.id, shown?.requestedAt]).toEqual([review.id, savedAt]);
          expect(shown?.ageMilliseconds).toBe(sinceSaved);
          await restored.bureau.reviews.resolve({
            id: review.id,
            decision: 'deny',
            principal: 'api-key:me',
            decisionSurface: 'reviews',
          });
          const { audited, recorded } = await keptTimes(
            { ...world, harness: restored },
            review.id,
            review.runId,
          );
          // It was asked as long before the boot, on the runtime's clock.
          expect(audited.at(-1)).toBe(bootedAt - sinceSaved);
          expect(recorded?.review.requestedAt).toBe(bootedAt - sinceSaved);
          expect(recorded?.decidedAt).toBe(bootedAt + 30_000);
        } finally {
          await restored.dispose();
        }
      });
    });

    it(`is listed with every other kind in the order they were asked with real time ${name}`, async () => {
      await withWorld(
        {
          origin,
          display: heldClock().clock,
          script: [charge('call-1'), ask('call-2'), charge('call-3')],
        },
        async (world) => {
          const asked: string[] = [];
          for (const threadId of ['zeta', 'mike', 'alpha']) {
            const { review } = await startChat(world, threadId);
            asked.push(review.id);
            world.runtime.setTime(world.runtime.clock.now() + 5_000);
          }
          const { reviews } = await call<ListedReviews>(world, 'bureau.reviews.list', {});
          expect(reviews.map(({ id }) => id)).toEqual(asked);
          expect(reviews.map(({ requestedAt }) => requestedAt)).toEqual([HELD, HELD + 1, HELD + 2]);
        },
      );
    });
  }

  it('is recorded as asked when this Bureau first read it from its chat, not when it was decided', async () => {
    await withWorld({ origin: FUTURE, display: heldClock().clock }, async (world) => {
      const peer = await world.harness.peer([]);
      try {
        const { review } = await askToCharge(world);
        const readAt = world.runtime.clock.now();
        const read = await peer.bureau.reviews.get(review.id);
        expect(read?.status).toBe('pending');
        world.runtime.setTime(readAt + 30_000);
        await peer.bureau.reviews.resolve({
          id: review.id,
          decision: 'deny',
          principal: 'api-key:me',
          decisionSurface: 'reviews',
        });
        const { recorded } = await keptTimes({ ...world, harness: peer }, review.id, review.runId);
        expect(recorded?.review.requestedAt).toBe(readAt);
        expect(recorded?.decidedAt).toBe(readAt + 30_000);
      } finally {
        await peer.dispose();
      }
    });
  });

  it('keeps the time it was asked at once the display clock moves on', async () => {
    const display = heldClock();
    await withWorld({ origin: FUTURE, display: display.clock }, async (world) => {
      const { review } = await askToCharge(world);
      display.at(HELD + MINUTE);
      const [later] = world.harness.bureau.reviews.list();
      expect(later?.requestedAt).toBe(review.requestedAt);
      expect(later?.ageMilliseconds).toBe(MINUTE);
    });
  });
});

describe('a run a chat was left with', () => {
  it('ends, as its chat reads it, on the clock its calls started on', async () => {
    const display = heldClock().clock;
    await withWorld({ origin: FUTURE, display, script: [ask('call-1')] }, async (world) => {
      const { review } = await startChat(world, 'thread-1');
      const real = world.runtime.clock.now();
      await call(world, 'bureau.tasks.cancel', { taskId: review.runId });
      const runs = async (parameters: Record<string, unknown>) => {
        const { tasks } = await call<ListedTasks>(world, 'bureau.tasks.list', parameters);
        return tasks;
      };
      await waitUntil(
        async () => {
          const [run] = await runs({});
          return run?.status === 'canceled';
        },
        { message: 'the run to be recorded canceled' },
      );
      const [ofChat] = await runs({ contextId: 'thread-1' });
      const messages = await messagesOf(world.harness, 'thread-1');
      const started = Object.values(instantsOf(messages, 'messages')).flat();
      expect(started.length).toBeGreaterThan(0);
      // The page counts an interrupted call from its row to here: no time, not the years between.
      expect(Date.parse(ofChat!.updatedAt)).toBe(HELD);
      for (const at of started)
        expect(Math.abs(Date.parse(ofChat!.updatedAt) - at)).toBeLessThan(MINUTE);
      // Every other listing, and the record, has the runtime's.
      const [everywhere] = await runs({});
      expect(Date.parse(everywhere!.updatedAt)).toBeGreaterThanOrEqual(real);
      // A chat tells a run from the one after it by when each began, which a held clock would hide.
      expect(ofChat!.createdAt).toBe(everywhere!.createdAt);
    });
  });
});

describe('a Bureau with no display clock', () => {
  it('expires an approval by the runtime’s clock', async () => {
    await withWorld({ origin: PAST }, async (world) => {
      const { harness, runtime } = world;
      const { review } = await askToCharge(world);
      const asked = runtime.clock.now();
      runtime.setTime(asked + TIME_TO_LIVE - 1);
      await harness.bureau.maintain();
      expect(harness.bureau.reviews.list().map(({ id }) => id)).toEqual([review.id]);
      runtime.setTime(asked + TIME_TO_LIVE);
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

  it('deletes a chat past its window by the runtime’s clock', async () => {
    const runtime = createManualRuntimeServices({ origin: PAST });
    await withLiveSettingsBureau(
      async ({ change, bureau, settledTask }) => {
        await settledTask();
        await change({ 'retention.chats': { olderThan: DAY_MS } });
        const written = runtime.clock.now();
        runtime.setTime(written + DAY_MS - 1);
        await bureau.maintain();
        expect(await bureau.contexts.list()).toHaveLength(1);
        runtime.setTime(written + 2 * DAY_MS);
        await bureau.maintain();
        expect(await bureau.contexts.list()).toHaveLength(0);
      },
      { runtime },
    );
  });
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
