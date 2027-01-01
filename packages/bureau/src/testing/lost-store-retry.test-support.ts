/** The cases of a Retry on a failed turn whose store cannot be reached while its run starts. */
import { EventType } from '@ag-ui/core';
import { createDefaultRuntimeServices } from '@lostgradient/lifecycle';
import { createAgent, stopWhen } from '@lostgradient/operative';
import { type BatchOperation, type Storage, textValueStore } from '@lostgradient/storage';
import { quietFor, waitUntil } from '@lostgradient/testing/wait-until';
import { describe, expect, it } from 'bun:test';

import { createMemoryAssetStorage } from '../assets/storage';
import { BureauError } from '../bureau-errors.ts';
import { contextTombstoneKey } from '../context-tombstone.ts';
import { createBureau } from '../create-bureau.ts';
import { runAgentInput, startRequest } from '../http/ag-ui-fixtures.test-support.ts';
import { readAgUiStream } from '../http/ag-ui-stream.test-support.ts';
import { AFTER_RUN_FORWARDED_PROP } from '../http/ag-ui-vocabulary.ts';
import { createBureauHandler } from '../http/create-bureau-handler.ts';
import { continuationAdmissionFenceKey, SessionResumeRefusedError } from '../session-resume.ts';
import { TASK_RECORD_KEY_PREFIX } from '../task-registry.ts';
import { cleanups } from './expired-reviews.test-support.ts';
import { LOSSES, type LosingStore, startWrite } from './lost-store.test-support.ts';

const THREAD = 'thread';
const OWNER = 'anonymous:local';
const AGENT = 'greeter';
/** Past every claim and lease a host that stopped can have left. */
const MUCH_LATER = 60 * 60 * 1000;

const namesTheRun = (written: string): boolean => written.includes(':continuation');

type Picks = (written: string) => boolean;

/** The first write `picks` names after the chat's save of the hidden row. */
function afterTheRow(picks: Picks): () => Picks {
  return () => {
    let named = false;
    return (written) => {
      const later = named;
      named ||= written.startsWith('agent-session-v2:body:') && namesTheRun(written);
      return later && picks(written);
    };
  };
}

/**
 * The writes of a Retry's start, in their order. It has no claim of its own: its row in the chat is
 * its receipt. The run may launch once `receipt` has landed, and `launch` says that it did.
 */
const WRITES = {
  session: () => startWrite('session', namesTheRun),
  steering: () => startWrite('steering', namesTheRun),
  admission: () => startWrite('admission', namesTheRun),
  events: afterTheRow((written) => written.startsWith('outbox-dedupe:')),
  workflow: () => startWrite('workflow', namesTheRun),
  receipt: afterTheRow((written) => written.startsWith(continuationAdmissionFenceKey(''))),
  launch: afterTheRow(
    (written) => written.startsWith('wf:') && written.includes('\nwf-idx-status:running:'),
  ),
} satisfies Record<string, () => Picks>;
type Write = keyof typeof WRITES;
const EACH_WRITE = Object.keys(WRITES) as Write[];

const decoder = new TextDecoder();

/** `storage`, with `before` awaited ahead of each conditional write. */
function pausing(storage: Storage, before: (written: string) => Promise<void>): Storage {
  const text = (operations: readonly BatchOperation[]): string =>
    operations
      .map((operation) =>
        operation.type === 'put'
          ? `${operation.key} ${decoder.decode(operation.value)}`
          : `-${operation.key}`,
      )
      .join('\n');
  return new Proxy(storage, {
    get(base, property) {
      // A scoped view would write past this one.
      if (property === 'scoped') return undefined;
      if (property === 'conditionalBatch') {
        return async (...values: Parameters<NonNullable<Storage['conditionalBatch']>>) => {
          await before(text(values[1]));
          return base.conditionalBatch!(...values);
        };
      }
      if (property === 'batch') {
        return async (operations: BatchOperation[]) => {
          await before(text(operations));
          return base.batch(operations);
        };
      }
      const member = Reflect.get(base, property) as unknown;
      return typeof member === 'function' ? (member.bind(base) as unknown) : member;
    },
  });
}

/**
 * `storage`, slow to save the end of a Retry's run whose start failed: a store over a network can
 * have that save land after whatever the start's caller wrote meanwhile.
 */
function slowToSaveTheEnd(storage: Storage): Storage {
  let slowed = false;
  return pausing(storage, async (written) => {
    if (slowed || !written.startsWith('agent-session-v2:body:')) return;
    if (!namesTheRun(written) || !written.includes('"lastRunStatus":"error"')) return;
    slowed = true;
    await quietFor(50);
  });
}

/** `storage`, slow to cancel a run: over a network, a boot can go on before that has landed. */
function slowToCancel(storage: Storage): Storage {
  return pausing(storage, async (written) => {
    if (written.includes('wf-idx-status:cancelled:')) await quietFor(50);
  });
}

/** This machine's services, with a clock `offset` milliseconds away from its own. */
function clockAt(offset: number) {
  const runtime = createDefaultRuntimeServices();
  return {
    ...runtime,
    clock: {
      now: () => runtime.clock.now() + offset,
      nowISO: () => new Date(runtime.clock.now() + offset).toISOString(),
    },
  };
}

/** The next press of Retry gets the message answered, whatever the press before it lost. */
export function describeLostStoreAtRetry(
  name: string,
  open: () => LosingStore | Promise<LosingStore>,
): void {
  async function failedTurn(slowly: (storage: Storage) => Storage = (storage) => storage) {
    const store = await open();
    let calls = 0;
    let modelHeld: PromiseWithResolvers<void> | undefined;
    cleanups.push(() => modelHeld?.resolve());
    const host = async (storage: Storage, offset = 0) => {
      const opened = await createBureau({
        id: 'lost-store-retry',
        agents: {
          [AGENT]: createAgent({
            generate: async () => {
              calls += 1;
              if (calls === 1) throw new Error('the model failed');
              await modelHeld?.promise;
              return { content: 'Hi.', toolCalls: [] };
            },
            stopWhen: stopWhen.noToolCalls(),
          }),
        },
        storage,
        runtime: clockAt(offset),
        durable: true,
        maintenance: 'manual',
        assets: { storage: createMemoryAssetStorage() },
        onDiagnostic: () => undefined,
      });
      // A host whose store is gone cannot leave in order.
      cleanups.push(() =>
        opened.dispose().catch((error: unknown) => {
          if (!store.away()) throw error;
        }),
      );
      return opened;
    };
    const first = await host(slowly(store.storage));
    let bureau = first;
    let again = (over: typeof slowly = (storage) => storage) => host(over(store.storage));
    const chat = async () => (await bureau.contexts.get(THREAD))!;
    /** The run the page offers Retry beside: the chat's newest. */
    const newest = async () => {
      const page = await bureau.internals.taskRegistry.enumerate({
        contextId: THREAD,
        limit: 1,
        offset: 0,
      });
      return page.tasks[0]!;
    };
    const ended = (...statuses: readonly string[]) =>
      waitUntil(
        async () => {
          const [task, session] = await Promise.all([newest(), chat()]);
          return statuses.includes(task.status) && session.metadata['lastRunStatus'] !== 'running';
        },
        { message: `the chat's newest run to be ${statuses.join(' or ')}` },
      );
    const press = (runId: string, on = bureau) =>
      on.contexts.resumeTurn(THREAD, { owner: OWNER, commandId: `retry:${runId}`, runId });
    let sent = 0;
    /** What the page does after a refusal that says the turn cannot go on. */
    const sendAgain = async (afterRunId: string, on = bureau) => {
      sent += 1;
      const handler = createBureauHandler(on, {
        unauthenticatedAccess: 'allow',
        a2aAgents: [AGENT],
        agUi: {},
      });
      const input = runAgentInput({
        threadId: THREAD,
        runId: `sent-again-${sent}`,
        messages: [{ id: `again-${sent}`, role: 'user', content: 'Hello' }],
        forwardedProps: { [AFTER_RUN_FORWARDED_PROP]: afterRunId },
      });
      const frames = await readAgUiStream(await handler(startRequest(input, {}, AGENT)));
      const refusal = frames.find(({ event }) => event.type === EventType.RUN_ERROR)?.event;
      return refusal === undefined ? 'started' : (refusal as { code?: string }).code;
    };
    const run = await bureau.tasks.start(AGENT, 'Hello', {
      contextId: THREAD,
      principal: OWNER,
      origin: { kind: 'chat' },
    });
    await run.result().catch(() => undefined);
    await ended('failed');
    return {
      store,
      first: run.id,
      calls: () => calls,
      chat,
      newest,
      ended,
      press,
      /** Has the model take its time from its next call on, until the returned function is called. */
      holdModel() {
        modelHeld = Promise.withResolvers<void>();
        return modelHeld.resolve;
      },
      /** What the page's Stop is answered for the run `runId`, by the mount it asks. */
      async stop(runId: string) {
        const handler = createBureauHandler(bureau, {
          unauthenticatedAccess: 'allow',
          agUi: {},
        });
        const answer = await handler(
          new Request(`http://localhost/ag-ui/runs/${encodeURIComponent(runId)}/cancel`, {
            method: 'POST',
          }),
        );
        return answer.status;
      },
      sendAgain,
      /** The records as they lie in the store, for this test's own hand. */
      kv: textValueStore(store.elsewhere()),
      async restart(over?: typeof slowly) {
        await bureau.dispose();
        bureau = await again(over);
      },
      /** Another host on the store, whose clock is `offset` away, which everything after asks. */
      async another(offset = 0) {
        again = () => host(store.elsewhere(), offset);
        bureau = await again();
        return bureau;
      },
      firstHost: first,
      remove: () => bureau.contexts.delete(THREAD),
      /** Presses Retry as the page does, on the run it shows as failed. */
      async pressAsThePage() {
        const { id } = await newest();
        const refused = await press(id).then(
          () => undefined,
          (error: unknown) => error,
        );
        if (refused === undefined) return 'started';
        expect(refused).toBeInstanceOf(SessionResumeRefusedError);
        const { reason } = refused as SessionResumeRefusedError;
        return reason === 'nothing-to-resume' ? sendAgain(id) : reason;
      },
      async activity() {
        const found = await bureau.internals.taskRegistry.activityOf([THREAD]);
        return found.get(THREAD) ?? 'idle';
      },
      async rows() {
        const { conversationHistory: history } = await chat();
        return history.ids.map((id) => history.messages[id]!);
      },
    };
  }

  type Turn = Awaited<ReturnType<typeof failedTurn>>;

  /** The model answered once, below the message, which is there `times`, after a restart too. */
  async function expectOneAnswer(turn: Turn, times: readonly number[] = [1, 2]) {
    const check = async () => {
      await turn.ended('completed');
      const rows = await turn.rows();
      const said = rows.filter((row) => !row.hidden).map((row) => row.content);
      expect(said.at(-1)).toBe('Hi.');
      expect(times).toContain(said.length - 1);
      expect(new Set(said.slice(0, -1))).toEqual(new Set(['Hello']));
      expect(turn.calls()).toBe(2);
    };
    await check();
    expect(await turn.activity()).toBe('idle');
    await turn.restart();
    await check();
  }

  /** Loses `count` writes, from `write` on: the next ones, or the next that `then` names. */
  async function lostPress(
    write: Write,
    how: (typeof LOSSES)[number],
    count = 1,
    slowly?: (storage: Storage) => Storage,
    then: Picks = () => true,
  ) {
    const turn = await failedTurn(slowly);
    turn.store.lose(how, WRITES[write]());
    for (let index = 1; index < count; index += 1) turn.store.lose(how, then);
    const told = await turn.press(turn.first).catch((error: unknown) => error);
    await waitUntil(() => turn.store.lost.length === count, { message: 'every loss to be met' });
    return { ...turn, told };
  }

  function expectUnreachable(told: unknown): void {
    expect(told).toBeInstanceOf(BureauError);
    expect(told).toMatchObject({ code: 'STORAGE_UNAVAILABLE' });
  }

  it.each([...LOSSES])(
    `a Retry on ${name} leaves no row of a start whose workflow write was %s, however late its end is saved`,
    async (how) => {
      const turn = await lostPress('workflow', how, 1, slowToSaveTheEnd);
      expectUnreachable(turn.told);
      expect(await turn.rows()).toHaveLength(1);
      // Nothing puts the row back after the caller was told.
      await quietFor(100);
      expect(await turn.rows()).toHaveLength(1);
    },
  );

  describe.each([
    ['', false],
    [' and the Bureau restarts', true],
  ] as const)(`a Retry whose run loses its store, on ${name}%s`, (_label, restarts) => {
    const withoutARun = LOSSES.flatMap((how) =>
      (['session', 'steering', 'admission'] as const).map((write) => [write, how] as const),
    );
    it.each(withoutARun)(
      'is started by the next press, over the message the chat has, when the %s write is %s',
      async (write, how) => {
        const turn = await lostPress(write, how);
        expectUnreachable(turn.told);
        // The chat holds the failed turn as it was, and nothing of the start that failed.
        expect(await turn.rows()).toHaveLength(1);
        if (restarts) await turn.restart();
        expect(await turn.newest()).toMatchObject({ id: turn.first });

        expect(await turn.pressAsThePage()).toBe('started');

        await expectOneAnswer(turn, [1]);
      },
    );

    it.each([...LOSSES])(
      'has the message sent again by the next press when the workflow write is %s',
      async (how) => {
        const turn = await lostPress('workflow', how);
        expectUnreachable(turn.told);
        expect(await turn.rows()).toHaveLength(1);
        if (restarts) await turn.restart();
        // The run was admitted before its workflow, so it stays on record as one that failed.
        expect(await turn.newest()).not.toMatchObject({ id: turn.first });

        expect(await turn.pressAsThePage()).toBe('started');

        await expectOneAnswer(turn, [2]);
      },
    );

    const inARow = [
      ...(['events', 'receipt', 'launch'] as const).flatMap((write) =>
        LOSSES.map((how) => [write, how, 1] as const),
      ),
      ...EACH_WRITE.flatMap((write) => [2, 3].map((count) => [write, 'refused', count] as const)),
    ].filter(([write, , count]) =>
      restarts
        ? // A run that one lost event did not stop is gone on with by the boot, and is not a start
          // to press again for.
          write !== 'events' || count > 1
        : // Only a restart frees it: below.
          write !== 'launch' || count < 3,
    );
    it.each(inARow)(
      'is answered by the next press when, from the %s write on, a write is %s %i times in a row',
      async (write, how, count) => {
        const turn = await lostPress(write, how, count);
        // A start is told before its launch, which fails after it.
        if (write === 'launch' && !restarts) await turn.ended('failed');
        if (restarts) await turn.restart();
        // The boot ends a run that never launched, as canceled or as failed, and does not wait for it.
        if (write === 'launch' && count === 3) await turn.ended('canceled', 'failed');

        // One lost event does not stop a start, so there the first press was enough.
        if (write !== 'events' || count > 1) {
          expect(await turn.pressAsThePage()).toBe('started');
        }

        await expectOneAnswer(turn);
      },
    );
  });

  it(`a Retry on ${name} that may have launched is answered after a restart, and pays once`, async () => {
    // Its launch and the record of its end are lost, whatever else is written meanwhile.
    const turn = await lostPress('launch', 'refused', 2, undefined, (written) =>
      written.startsWith(TASK_RECORD_KEY_PREFIX),
    );

    expect(await turn.pressAsThePage()).toBe('turn-running');
    expect(turn.calls()).toBe(1);
    await turn.restart(slowToCancel);
    // The boot ends the run that never launched, as canceled or as failed, and does not wait for it.
    await turn.ended('canceled', 'failed');

    expect(await turn.pressAsThePage()).toBe('started');
    await expectOneAnswer(turn);
  });

  it.each([
    ['another chat', { contextId: 'another-thread' }],
    ['an earlier chat under the same ID', { incarnation: 'an-earlier-incarnation' }],
  ])(`a Retry on ${name} leaves alone a start that was prepared in %s`, async (_label, owner) => {
    const turn = await lostPress('workflow', 'refused');
    const { id } = await turn.newest();
    const key = `${TASK_RECORD_KEY_PREFIX}${id}`;
    const record = JSON.parse((await turn.kv.get(key))!) as Record<string, unknown>;
    expect(record).toMatchObject({ contextId: THREAD, continuesRunId: turn.first });
    await turn.kv.set(key, JSON.stringify({ ...record, ...owner }));

    const told = await turn.press(id).catch((error: unknown) => error);

    expect(told).toMatchObject({ reason: 'run-not-found' });
    // Its receipt is still empty, so that start may launch.
    expect(await turn.kv.get(continuationAdmissionFenceKey(id))).toBeNull();
    expect(turn.calls()).toBe(1);
  });

  describe(`a Retry on ${name} whose host dies while its run starts`, () => {
    it.each([...EACH_WRITE])(
      'is answered by the first press on the next host, when it dies at the %s write',
      async (write) => {
        const turn = await failedTurn();
        turn.store.leave(WRITES[write]());
        // A host that is gone answers nobody.
        void turn.press(turn.first).catch(() => undefined);
        await waitUntil(turn.store.away, { message: 'the host to go' });
        await turn.another(MUCH_LATER);

        expect(await turn.pressAsThePage()).toBe('started');

        await expectOneAnswer(turn);
      },
    );

    it('is answered when a press took it back and died before the chat said so', async () => {
      const turn = await failedTurn();
      turn.store.leave(WRITES.workflow());
      void turn.press(turn.first).catch(() => undefined);
      await waitUntil(turn.store.away, { message: 'the host to go' });
      await turn.another(MUCH_LATER);
      const { id } = await turn.newest();
      await turn.kv.set(
        continuationAdmissionFenceKey(id),
        JSON.stringify({ state: 'retired', runId: id }),
      );
      expect(await turn.chat()).toMatchObject({ metadata: { lastRunId: id } });

      expect(await turn.pressAsThePage()).toBe('started');

      await expectOneAnswer(turn, [2]);
    });
  });

  describe.each([
    ['the same host', false],
    ['another host', true],
  ] as const)(`a Retry on ${name} that is only slow, pressed again on %s`, (_label, elsewhere) => {
    /** A start held at `write`, whose hold on the thread has lapsed, and the run it is starting. */
    async function slowStart(write: Write) {
      const reached = Promise.withResolvers<void>();
      const released = Promise.withResolvers<void>();
      const picks = WRITES[write]();
      let held = false;
      const turn = await failedTurn((storage) =>
        pausing(storage, async (written) => {
          if (held || !picks(written)) return;
          held = true;
          reached.resolve();
          await released.promise;
        }),
      );
      const slow = turn.press(turn.first).catch((error: unknown) => error);
      await reached.promise;
      for (const key of await turn.kv.list('ag-ui-lease:')) await turn.kv.delete(key);
      if (elsewhere) await turn.another();
      return { ...turn, slow, release: released.resolve };
    }

    /** The chat is deleted while the Retry is held at `write`, which goes on once that is recorded. */
    async function deletedDuring(write: Write) {
      const turn = await slowStart(write);
      const deletion = turn.remove();
      if (elsewhere) await deletion;
      const recorded = async () => (await turn.kv.get(contextTombstoneKey(THREAD))) !== null;
      await waitUntil(recorded, { message: 'the deletion to be recorded' });
      turn.release();
      const told = await turn.slow;
      await deletion;
      return { ...turn, told };
    }

    /** The chat is gone, and a press in it is told so and starts nothing. `calls` were paid. */
    async function expectDeleted(turn: Awaited<ReturnType<typeof deletedDuring>>, calls: number) {
      await quietFor(100);
      expect(turn.calls()).toBe(calls);
      expect(await turn.chat()).toBeUndefined();
      const again = await turn.press(turn.first).catch((error: unknown) => error);
      expect(again).toMatchObject({ code: 'NOT_FOUND' });
      expect(turn.calls()).toBe(calls);
    }

    // COR-3729 — a start decides and saves under the chat's lease, as a deletion does, so only one
    // whose lease lapsed can meet it. The receipt and the deletion's record exclude each other. A
    // start does not wait for its event.
    it.each(['session', 'steering', 'admission', 'workflow', 'receipt'] as const)(
      'starts nothing in a chat that is deleted while it is held at the %s write',
      async (write) => {
        const turn = await deletedDuring(write);

        expect(turn.told).toBeInstanceOf(BureauError);
        expect(turn.told).toMatchObject({ code: 'NOT_FOUND' });
        expect(await turn.kv.list(continuationAdmissionFenceKey(''))).toEqual([]);
        // The deletion keeps the record of the run that failed, without its words.
        expect(await turn.kv.list(TASK_RECORD_KEY_PREFIX)).toEqual([
          `${TASK_RECORD_KEY_PREFIX}${turn.first}`,
        ]);
        await expectDeleted(turn, 1);
      },
    );

    // Its receipt has landed, so it counts as a run that is going. A deletion stops such a run on
    // its own host and not on another, whoever started it.
    it(`${elsewhere ? 'pays once' : 'pays nothing'} in a chat that is deleted once it may launch, and writes nothing there`, async () => {
      await expectDeleted(await deletedDuring('launch'), elsewhere ? 2 : 1);
    });

    it('loses its launch to the press, tells its caller so, and pays once', async () => {
      const turn = await slowStart('receipt');
      const { id } = await turn.newest();
      expect(id).not.toBe(turn.first);

      expect(await turn.pressAsThePage()).toBe('started');
      turn.release();

      const told = await turn.slow;
      expect(told).toBeInstanceOf(Error);
      expect((told as Error).message).toContain('was retired');
      await expectOneAnswer(turn, [2]);
      const rows = await turn.rows();
      expect(rows.filter((row) => row.hidden)).toEqual([]);
    });

    it('is left alone once it may launch, and pays once', async () => {
      const turn = await slowStart('launch');

      expect(await turn.pressAsThePage()).toBe('turn-running');
      turn.release();

      expect(await turn.slow).toMatchObject({ resumedRunId: turn.first });
      await expectOneAnswer(turn, [1]);
    });
  });

  // The page has the run's ID from the answer to Retry, before it has read anything of the run.
  it.each([
    ['once', 1],
    ['twice at once', 2],
  ])(
    `a Retry on ${name} that is stopped as soon as it is answered, %s, ends and says nothing`,
    async (_label, presses) => {
      const turn = await failedTurn();
      const release = turn.holdModel();
      const { runId } = await turn.press(turn.first);

      const answers = await Promise.all(Array.from({ length: presses }, () => turn.stop(runId)));

      expect(answers).toEqual(Array.from({ length: presses }, () => 200));
      await turn.ended('canceled');
      const stopped = await turn.newest();
      expect(stopped.id).toBe(runId);
      // A model that was asked already answers nobody, and the same Retry starts no other run.
      release();
      await quietFor(50);
      const again = await turn.press(turn.first);
      expect(again.runId).toBe(runId);
      const rows = await turn.rows();
      const said = rows.filter((row) => !row.hidden).map((row) => row.content);
      expect(said).not.toContain('Hi.');
      expect(turn.calls()).toBeLessThanOrEqual(2);
      expect(await turn.activity()).toBe('idle');

      // The chat goes on: a message typed next is answered.
      expect(await turn.sendAgain(runId)).toBe('started');
      await turn.ended('completed');
      const answered = await turn.rows();
      expect(answered.at(-1)?.content).toBe('Hi.');
    },
  );

  describe(`a message sent again on ${name} after a Retry whose start was taken back`, () => {
    it('is refused to a second tab, though the host of the first has a clock 2 s behind', async () => {
      const turn = await lostPress('workflow', 'refused');
      const { id } = await turn.newest();
      const behind = await turn.another(-2_000);

      expect(await turn.sendAgain(id, behind)).toBe('started');
      expect(await turn.sendAgain(id, turn.firstHost)).toBe('THREAD_ADVANCED');

      // Asked of the chat: by the two clocks, the run that answers is not its newest.
      const answered = async () => {
        const { metadata } = await turn.chat();
        return metadata['lastRunStatus'] === 'completed';
      };
      await waitUntil(answered, { message: 'the message to be answered' });
      expect(turn.calls()).toBe(2);
      const rows = await turn.rows();
      expect(rows.map((row) => row.content)).toEqual(['Hello', 'Hello', 'Hi.']);
    });

    /** The run of the lost start, as a release before the field wrote its record. */
    async function forgetWhatItContinues(turn: Turn): Promise<void> {
      const { id } = await turn.newest();
      const key = `${TASK_RECORD_KEY_PREFIX}${id}`;
      const { continuesRunId, ...record } = JSON.parse((await turn.kv.get(key))!) as Record<
        string,
        unknown
      >;
      expect(continuesRunId).toBe(turn.first);
      await turn.kv.set(key, JSON.stringify(record));
    }

    it('goes out for a run whose record names no run before it, once that run failed', async () => {
      const turn = await lostPress('workflow', 'refused');
      await forgetWhatItContinues(turn);

      expect(await turn.pressAsThePage()).toBe('started');

      await expectOneAnswer(turn, [2]);
    });
  });
}
