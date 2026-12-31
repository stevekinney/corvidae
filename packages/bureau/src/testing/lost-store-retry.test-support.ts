/** The cases of a Retry on a failed turn whose store cannot be reached while its run starts. */
import { createAgent, stopWhen } from '@lostgradient/operative';
import type { BatchOperation, Storage } from '@lostgradient/storage';
import { quietFor, waitUntil } from '@lostgradient/testing/wait-until';
import { describe, expect, it } from 'bun:test';

import { createMemoryAssetStorage } from '../assets/storage';
import { BureauError } from '../bureau-errors.ts';
import { createBureau } from '../create-bureau.ts';
import { runAgentInput, startRequest } from '../http/ag-ui-fixtures.test-support.ts';
import { readAgUiStream } from '../http/ag-ui-stream.test-support.ts';
import { AFTER_RUN_FORWARDED_PROP } from '../http/ag-ui-vocabulary.ts';
import { createBureauHandler } from '../http/create-bureau-handler.ts';
import { SessionResumeRefusedError } from '../session-resume.ts';
import { cleanups } from './expired-reviews.test-support.ts';
import { LOSSES, type LosingStore, startWrite } from './lost-store.test-support.ts';

const THREAD = 'thread';
const OWNER = 'anonymous:local';
const AGENT = 'greeter';
/** A Retry has no claim of its own: its row in the chat is its receipt. */
const WRITES = ['session', 'steering', 'admission', 'workflow'] as const;

const namesTheRun = (written: string): boolean => written.includes(':continuation');

/**
 * `storage`, slow to save the end of a Retry's run whose start failed: a store over a network can
 * have that save land after whatever the start's caller wrote meanwhile.
 */
function slowToSaveTheEnd(storage: Storage): Storage {
  const decoder = new TextDecoder();
  let slowed = false;
  const isTheEnd = (operations: readonly BatchOperation[]): boolean =>
    operations.some((operation) => {
      if (operation.type !== 'put' || !operation.key.startsWith('agent-session-v2:body:')) {
        return false;
      }
      const written = decoder.decode(operation.value);
      return namesTheRun(written) && written.includes('"lastRunStatus":"error"');
    });
  return new Proxy(storage, {
    get(base, property) {
      if (property === 'conditionalBatch') {
        return async (...values: Parameters<NonNullable<Storage['conditionalBatch']>>) => {
          if (!slowed && isTheEnd(values[1])) {
            slowed = true;
            await quietFor(50);
          }
          return base.conditionalBatch!(...values);
        };
      }
      const member = Reflect.get(base, property) as unknown;
      return typeof member === 'function' ? (member.bind(base) as unknown) : member;
    },
  });
}

/** The next press of Retry gets the message answered, whatever the press before it lost. */
export function describeLostStoreAtRetry(
  name: string,
  open: () => LosingStore | Promise<LosingStore>,
): void {
  async function failedTurn(slowly: (storage: Storage) => Storage = (storage) => storage) {
    const store = await open();
    let calls = 0;
    const start = async () => {
      const opened = await createBureau({
        id: 'lost-store-retry',
        agents: {
          [AGENT]: createAgent({
            generate: async () => {
              calls += 1;
              if (calls === 1) throw new Error('the model failed');
              return { content: 'Hi.', toolCalls: [] };
            },
            stopWhen: stopWhen.noToolCalls(),
          }),
        },
        storage: slowly(store.storage),
        durable: true,
        maintenance: 'manual',
        assets: { storage: createMemoryAssetStorage() },
        onDiagnostic: () => undefined,
      });
      cleanups.push(() => opened.dispose());
      return opened;
    };
    let bureau = await start();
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
    const ended = (status: string) =>
      waitUntil(
        async () => {
          const [task, session] = await Promise.all([newest(), chat()]);
          return task.status === status && session.metadata['lastRunStatus'] !== 'running';
        },
        { message: `the chat's newest run to be ${status}` },
      );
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
      newest,
      ended,
      async restart() {
        await bureau.dispose();
        bureau = await start();
      },
      press: (runId: string) =>
        bureau.contexts.resumeTurn(THREAD, { owner: OWNER, commandId: `retry:${runId}`, runId }),
      /** What the page does after a refusal that says the turn cannot go on. */
      sendAgain: async (afterRunId: string) => {
        const handler = createBureauHandler(bureau, {
          unauthenticatedAccess: 'allow',
          a2aAgents: [AGENT],
          agUi: {},
        });
        const input = runAgentInput({
          threadId: THREAD,
          messages: [{ id: 'again', role: 'user', content: 'Hello' }],
          forwardedProps: { [AFTER_RUN_FORWARDED_PROP]: afterRunId },
        });
        return readAgUiStream(await handler(startRequest(input, {}, AGENT)));
      },
      async rows() {
        const { conversationHistory: history } = await chat();
        return history.ids.map((id) => history.messages[id]!);
      },
    };
  }

  type Turn = Awaited<ReturnType<typeof failedTurn>>;

  /** The chat holds `words` and the model was asked for one answer, after a restart too. */
  async function expectOneAnswer(turn: Turn, words: readonly string[], hidden: number) {
    await turn.ended('completed');
    await turn.restart();
    await turn.ended('completed');
    const rows = await turn.rows();
    expect(rows.filter((row) => !row.hidden).map((row) => row.content)).toEqual([...words]);
    expect(rows.filter((row) => row.hidden)).toHaveLength(hidden);
    expect(turn.calls()).toBe(2);
  }

  async function lostPress(
    write: (typeof WRITES)[number],
    how: (typeof LOSSES)[number],
    slowly?: (storage: Storage) => Storage,
  ) {
    const turn = await failedTurn(slowly);
    turn.store.lose(how, startWrite(write, namesTheRun));
    const told = await turn.press(turn.first).catch((error: unknown) => error);
    expect(told).toBeInstanceOf(BureauError);
    expect(told).toMatchObject({ code: 'STORAGE_UNAVAILABLE' });
    expect(turn.store.lost).toEqual([how]);
    // The chat holds the failed turn as it was, and nothing of the start that failed.
    expect(await turn.rows()).toHaveLength(1);
    return turn;
  }

  it.each([...LOSSES])(
    `a Retry on ${name} leaves no row of a start whose workflow write was %s, however late its end is saved`,
    async (how) => {
      const turn = await lostPress('workflow', how, slowToSaveTheEnd);
      // Nothing puts the row back after the caller was told.
      await quietFor(100);
      expect(await turn.rows()).toHaveLength(1);
    },
  );

  describe.each([
    ['', false],
    [' and the Bureau restarts', true],
  ] as const)(`a Retry whose run loses its store, on ${name}%s`, (_label, restarts) => {
    const cases = LOSSES.flatMap((how) => WRITES.map((write) => [write, how] as const));

    it.each(cases.filter(([write]) => write !== 'workflow'))(
      'is started by the next press, over the message the chat has, when the %s write is %s',
      async (write, how) => {
        const turn = await lostPress(write, how);
        if (restarts) await turn.restart();
        const newest = await turn.newest();
        expect(newest.id).toBe(turn.first);

        await turn.press(newest.id);

        await expectOneAnswer(turn, ['Hello', 'Hi.'], 1);
      },
    );

    it.each([...LOSSES])(
      'has the message sent again by the next press when the workflow write is %s',
      async (how) => {
        const turn = await lostPress('workflow', how);
        if (restarts) await turn.restart();
        // The run was admitted before its workflow, so it stays on record as one that failed.
        const newest = await turn.newest();
        expect(newest.id).not.toBe(turn.first);

        const refused = await turn.press(newest.id).catch((error: unknown) => error);
        expect(refused).toBeInstanceOf(SessionResumeRefusedError);
        expect((refused as SessionResumeRefusedError).reason).toBe('nothing-to-resume');
        const frames = await turn.sendAgain(newest.id);

        expect(frames.map((frame) => frame.event)).not.toContainEqual(
          expect.objectContaining({ type: 'RUN_ERROR' }),
        );
        await expectOneAnswer(turn, ['Hello', 'Hello', 'Hi.'], 0);
      },
    );
  });
}
