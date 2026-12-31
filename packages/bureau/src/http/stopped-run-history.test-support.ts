/**
 * COR-3705 — which rows a stored thread keeps when a person stops a run, or when the run's
 * checkpoint cannot be read, over a real Bureau and its AG-UI mount. The store is the caller's, so
 * {@link describeStoppedRunHistory} holds the same cases for SQLite and for PostgreSQL. A storage
 * seam holds or fails the run's own writes and reads, so when a stop lands is decided by a write
 * and never by a timer.
 */
import type { Message as AgUiMessage } from '@ag-ui/core';
import { EventType } from '@ag-ui/core';
import { HookRegistry } from '@lostgradient/lifecycle';
import {
  createAgent,
  createExternalAgent,
  type GenerateContext,
  type GenerateResponse,
  type OperativeHookMap,
} from '@lostgradient/operative';
import type { BatchOperation, Storage } from '@lostgradient/storage';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { createTool } from 'armorer';
import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { z } from 'zod';

import type { AgentDefinitions } from '../agent-catalog';
import { createMemoryAssetStorage } from '../assets/storage';
import { createBureau } from '../create-bureau.ts';
import { createControlledRunner } from '../external-runner.test-support.ts';
import { seamStorage } from '../test/session-input-fixtures.ts';
import {
  AGENT,
  cancelRequest,
  runAgentInput,
  startRequest,
} from './ag-ui-fixtures.test-support.ts';
import { bureauMetadata, FrameReader } from './ag-ui-stream.test-support.ts';
import { createBureauHandler } from './create-bureau-handler.ts';

/** The owner of record of the one caller, who presents no credential. */
const OWNER = 'anonymous:local';
const THREAD = 'thread';

/** A store one test opens, and closes when it is done. */
interface HistoryStore {
  readonly storage: Storage;
  close(): Promise<void>;
}

/** What the model does in one call: an answer, or an answer it takes its time over. */
type Turn = GenerateResponse | ((context: GenerateContext) => Promise<GenerateResponse>);
type Match = (operations: readonly BatchOperation[]) => boolean;

const answers = (content: string): GenerateResponse => ({ content, toolCalls: [] });

/** A step that calls the tool, so the run goes on to a second step. */
const callsTheTool: GenerateResponse = {
  content: 'Working on it.',
  toolCalls: [{ id: 'call-1', name: 'noop', arguments: {} }],
};
const TOOL_STEP = ['assistant: Working on it.', 'tool-call: ', 'tool-result: '];

/** A turn the model never finishes: `reached` resolves once it is asked, and a stop ends it. */
function neverAnswers() {
  const reached = Promise.withResolvers<void>();
  const turn = (context: GenerateContext) =>
    new Promise<GenerateResponse>((_resolve, reject) => {
      const { signal } = context;
      if (signal === undefined) throw new Error('A step of a run is given its signal.');
      signal.addEventListener('abort', () => reject(signal.reason as Error), { once: true });
      reached.resolve();
    });
  return { reached: reached.promise, turn };
}

/** The write that moves the run's workflow from pending to running. */
const launchesTheRun: Match = (operations) =>
  operations.some(({ key, type }) => type === 'put' && key.startsWith('wf-idx-status:running:'));

/** The first engine checkpoint after the launch: it schedules the run's first `saveConversation`. */
const schedulesTheFirstSave: Match = (operations) =>
  operations.some(({ key }) => key.startsWith('wf:') && key.endsWith(':ckpt')) &&
  !operations.some(({ key }) => key.startsWith('wf-idx-status:'));

const isTranscript = (key: string): boolean =>
  key.includes('durable-run:') && key.endsWith(':transcript');
const isStepRecord = (key: string): boolean =>
  key.includes('durable-run:') && key.includes(':step:');

/** `saveConversation`'s own write. */
const savesTheTranscript: Match = (operations) => operations.some(({ key }) => isTranscript(key));

/** The write that commits a cancel. */
const commitsTheCancel: Match = (operations) =>
  operations.some(({ key, type }) => type === 'put' && key.startsWith('wf-idx-status:cancelled:'));

/** What the engine warns with when it refuses a checkpoint whose claim is gone. */
const CHECKPOINT_REFUSED = 'WeftWorkflowClaimLostWarning';
/** What the engine warns with when it does not begin a run whose claim is gone. */
const FIRST_TURN_REFUSED = 'WeftWorkflowWakeDiscardedWarning';

/** A user row as the page sends it. */
const userRow = (id: string, content: string): AgUiMessage => ({ id, role: 'user', content });

const FIRST_TURN = ['user: First question.', 'assistant: First answer.'];
const SECOND_QUESTION = 'user: Second question.';

/** `rows` hold one summary, in place of the rows it was made from, and otherwise exactly `kept`. */
function expectCompacted(rows: readonly string[], kept: readonly string[]): void {
  expect(rows.filter((row) => row.startsWith('system: A summary.'))).toHaveLength(1);
  expect(rows.filter((row) => !row.startsWith('system: '))).toEqual([...kept]);
}

/** Opens a Bureau with one durable agent that answers with `turns`, one for each model call. */
async function openChat(store: HistoryStore, turns: Turn[]) {
  const seam = seamStorage(store.storage);
  /** The texts each model call was given, in order. */
  const asked: string[][] = [];
  /** Compacts the conversation of the next step, once, down to a summary and its last row. */
  const compaction = { due: false };
  /**
   * How many warnings a stop gives, and which. A cancel that commits after the launch releases the
   * run's claim, and what the run does next is refused with one warning and writes nothing: its first
   * turn, or the checkpoint of a turn it has begun. Either may be first where the test holds neither,
   * and a run that ends ahead of both gives none, as does one whose cancel commits before its launch.
   */
  const refused: { least: number; most: number; names: string[] } = {
    least: 0,
    most: 0,
    names: [CHECKPOINT_REFUSED],
  };
  /** Holds the start hook of the next run, which runs after its record is written and before its launch. */
  let startHook: { readonly reached: () => void; readonly open: Promise<void> } | undefined;
  const hooks = new HookRegistry<OperativeHookMap>({ source: 'stopped-run-history' });
  hooks.on(
    'onRunStart',
    async () => {
      const holding = startHook;
      startHook = undefined;
      holding?.reached();
      await holding?.open;
    },
    { id: 'hold-the-start', replay: 'safe' },
  );
  const controlled = createControlledRunner('codex');
  const bureau = await createBureau<AgentDefinitions>({
    id: 'stopped-run-history',
    agents: {
      codex: createExternalAgent({ name: 'codex', runner: controlled.runner }),
      [AGENT]: createAgent({
        name: AGENT,
        hooks,
        tools: {
          noop: createTool({
            name: 'noop',
            description: 'Does nothing.',
            input: z.object({}),
            execute: async () => ({ ok: true }),
          }),
        },
        generate: async (context) => {
          asked.push(
            context.conversation
              .getMessages()
              .flatMap(({ content }) => (typeof content === 'string' ? [content] : [])),
          );
          const turn = turns.shift();
          if (turn === undefined) throw new Error('The model was asked once too often.');
          return typeof turn === 'function' ? turn(context) : turn;
        },
        contextManagement: {
          maxTokens: 100_000,
          compactionThreshold: 10,
          tokenEstimator: () => 50,
          onCompact: async (conversation) => {
            if (!compaction.due) return;
            compaction.due = false;
            await conversation.compact(async () => 'A summary.', { preserveRecentCount: 1 });
          },
        },
      }),
    },
    storage: seam.storage,
    durable: true,
    maintenance: 'manual',
    assets: { storage: createMemoryAssetStorage() },
    onDiagnostic: () => undefined,
  });
  const handler = createBureauHandler(bureau, { unauthenticatedAccess: 'allow', agUi: {} });

  /** Sends the rows a page holds, as a new turn; resolves once the run has said it started. */
  async function send(messages: AgUiMessage[], threadId = THREAD, agent = AGENT) {
    const input = runAgentInput({ threadId, runId: `client-${messages.at(-1)!.id}`, messages });
    const reader = new FrameReader(await handler(startRequest(input, {}, agent)));
    const started = await reader.until(EventType.RUN_STARTED);
    const runId = String(bureauMetadata(started.at(-1)!.event)['runId']);
    /**
     * Reads the stream to its end, and waits until the thread and the run's own record both say that
     * the run has ended. Each has a write of its own, and a discard reads the run's record.
     */
    async function ended() {
      const frames = await reader.rest();
      await bureau.internals.whenTaskRecorded(runId);
      await waitUntil(
        async () => {
          const record = await bureau.internals.taskRegistry.record(runId);
          return record?.settled !== undefined;
        },
        { message: 'the end of the run to be on its record' },
      );
      return frames.map(({ event }) => event.type);
    }
    /** What the page's Stop does once the run has an identifier. */
    async function stop() {
      const response = await handler(cancelRequest(runId));
      expect(response.status).toBe(200);
      await response.text();
    }
    return { runId, ended, stop };
  }

  const historyOf = async (threadId: string) =>
    (await bureau.contexts.get(threadId))!.conversationHistory;

  /** The stored rows, as `role: text`, in order. */
  async function rows(threadId = THREAD): Promise<string[]> {
    const { ids, messages } = await historyOf(threadId);
    return ids.map((id) => {
      const { role, content } = messages[id]!;
      return `${role}: ${typeof content === 'string' ? content : ''}`;
    });
  }

  /** The identifier of the thread's last row. */
  async function lastRowId(): Promise<string> {
    const { ids } = await historyOf(THREAD);
    return ids.at(-1)!;
  }

  /** The rows a page that loads the thread is given. */
  async function load(threadId = THREAD): Promise<AgUiMessage[]> {
    const response = await handler(
      new Request(`http://localhost/ag-ui/threads/${encodeURIComponent(threadId)}/messages`),
    );
    return ((await response.json()) as { messages: AgUiMessage[] }).messages;
  }

  /** Sends one question from a page that has just loaded the thread. */
  const ask = async (id: string, content: string, threadId = THREAD) =>
    send(
      [...(threadId === THREAD ? await loadIfAny() : await load(threadId)), userRow(id, content)],
      threadId,
    );
  const loadIfAny = async () => ((await bureau.contexts.get(THREAD)) === undefined ? [] : load());

  /** Asks a question and waits for its run to end. */
  async function askAndFinish(id: string, content: string) {
    const run = await ask(id, content);
    await run.ended();
  }

  /**
   * Asks a question and stops its run while `match`'s write is held. The write goes on once the
   * cancel has committed, or, for the launch, once the engine has begun the cancel: it commits a
   * cancel only after the launch it waits for.
   */
  async function askAndStopDuring(match: Match, threadId = THREAD) {
    const held = seam.holdWrite(match);
    const run = await ask('user-2', 'Second question.', threadId);
    await held.reached;
    let canceled: Promise<unknown>;
    if (match === launchesTheRun) {
      const begun = seam.holdRead((key) => key === `wf-finalizer-state:${run.runId}`);
      begun.release();
      canceled = begun.reached;
    } else {
      canceled = seam.awaitWriteCommitted(commitsTheCancel);
    }
    if (match === schedulesTheFirstSave) refused.least += 1;
    if (match !== savesTheTranscript) refused.most += 1;
    if (match === launchesTheRun) refused.names.push(FIRST_TURN_REFUSED);
    const stopping = run.stop();
    await canceled;
    held.release();
    await stopping;
    await run.ended();
    return run;
  }

  return {
    bureau,
    seam,
    asked,
    compaction,
    refused,
    controlled,
    send,
    ask,
    askAndFinish,
    askAndStopDuring,
    lastRowId,
    rows,
    load,
    /** The engine's checkpoint of a run, as the store holds it. */
    checkpointOf: (runId: string) => store.storage.get(`wf:${runId}:ckpt`),
    statusOf: async (threadId = THREAD) =>
      (await bureau.contexts.get(threadId))!.metadata['lastRunStatus'],
    /** Holds the next run between its first event and its launch. */
    holdStart() {
      const reached = Promise.withResolvers<void>();
      const open = Promise.withResolvers<void>();
      startHook = { reached: reached.resolve, open: open.promise };
      return { reached: reached.promise, release: open.resolve };
    },
  };
}

/** Registers every case under `label`, each over a store of its own from `openStore`. */
export function describeStoppedRunHistory(label: string, openStore: () => HistoryStore): void {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    const failures: unknown[] = [];
    for (const cleanup of cleanups.splice(0).toReversed()) {
      try {
        await cleanup();
      } catch (error) {
        failures.push(error);
      }
    }
    // Every cleanup runs, so one failure can't leave a store open or a spy installed.
    if (failures.length > 0) throw failures[0];
  });

  /** A chat whose first question is answered. `turns` are the model's calls after that. */
  async function openAnsweredChat(...turns: Turn[]) {
    const store = openStore();
    cleanups.push(() => store.close());
    const chat = await openChat(store, [answers('First answer.'), ...turns]);
    const engineWarnings: unknown[] = [];
    const watched = spyOn(process, 'emitWarning').mockImplementation((warning) => {
      engineWarnings.push(warning);
    });
    // Cleanups run last to first, so this reads the warnings once the Bureau is disposed.
    cleanups.push(async () => {
      watched.mockRestore();
      const names = engineWarnings.map((warning) =>
        warning instanceof Error ? warning.name : warning,
      );
      const { least, most, names: allowed } = chat.refused;
      expect(names.filter((name) => !allowed.includes(String(name)))).toEqual([]);
      expect(names.length).toBeGreaterThanOrEqual(least);
      expect(names.length).toBeLessThanOrEqual(most);
    });
    cleanups.push(() => chat.bureau.dispose());
    await chat.askAndFinish('user-1', 'First question.');
    expect(await chat.rows()).toEqual(FIRST_TURN);
    return chat;
  }

  /** The warnings Operative logs until the test ends. */
  function watchWarnings(): string[] {
    const warnings: string[] = [];
    const watched = spyOn(console, 'warn').mockImplementation((message: unknown) => {
      warnings.push(String(message));
    });
    cleanups.push(async () => watched.mockRestore());
    return warnings;
  }

  /** The two moments of a stop that leave the run with no checkpoint. */
  const WITHOUT_CHECKPOINT = [
    ['the launch is written', launchesTheRun],
    ['the first save is scheduled', schedulesTheFirstSave],
  ] as const;

  describe(`the rows a thread keeps, on ${label}`, () => {
    for (const [moment, match] of [
      ...WITHOUT_CHECKPOINT,
      ['the first save is written', savesTheTranscript] as const,
    ]) {
      it(`are all of them when the run is stopped while ${moment}`, async () => {
        const chat = await openAnsweredChat();
        await chat.askAndStopDuring(match);
        expect(await chat.rows()).toEqual([...FIRST_TURN, SECOND_QUESTION]);
        expect(await chat.statusOf()).toBe('aborted');
      });
    }

    // A stop is answered before the engine has committed the cancel, so a run that is stopped before
    // its launch meets the cancel on either side of that launch.
    it('are all of them when the run is stopped before its launch', async () => {
      const chat = await openAnsweredChat();
      const start = chat.holdStart();
      const run = await chat.ask('user-2', 'Second question.');
      await start.reached;
      const canceled = chat.seam.awaitWriteCommitted(commitsTheCancel);
      await run.stop();
      await canceled;
      start.release();
      await run.ended();
      expect(await chat.rows()).toEqual([...FIRST_TURN, SECOND_QUESTION]);
      expect(await chat.statusOf()).toBe('aborted');
    });

    for (const [next, refusal] of [
      ['its first turn', FIRST_TURN_REFUSED],
      ['its first checkpoint', CHECKPOINT_REFUSED],
    ] as const) {
      it(`are all of them when the run launches ahead of a stop made before its launch, and the stop ahead of ${next}`, async () => {
        const chat = await openAnsweredChat();
        const start = chat.holdStart();
        const run = await chat.ask('user-2', 'Second question.');
        await start.reached;
        // The cancel reads this before it commits, so the launch goes first.
        const canceling = chat.seam.holdRead((key) => key === `wf-finalizer-state:${run.runId}`);
        const canceled = chat.seam.awaitWriteCommitted(commitsTheCancel);
        // Once launched, the engine reads who holds the run before it begins the first turn.
        const held =
          refusal === FIRST_TURN_REFUSED
            ? chat.seam.holdRead(
                (key) => key === `wf-owner-holder:${run.runId}`,
                chat.seam.awaitWriteCommitted(launchesTheRun),
              )
            : chat.seam.holdWrite(schedulesTheFirstSave);
        await run.stop();
        await canceling.reached;
        start.release();
        await held.reached;
        canceling.release();
        await canceled;
        const kept = await chat.checkpointOf(run.runId);
        expect(kept).not.toBeNull();
        held.release();
        await run.ended();
        expect(await chat.checkpointOf(run.runId)).toEqual(kept);
        // The cancel has released the run's claim, so the engine refuses what comes next.
        Object.assign(chat.refused, { least: 1, most: 1, names: [refusal] });
        expect(await chat.rows()).toEqual([...FIRST_TURN, SECOND_QUESTION]);
        expect(await chat.statusOf()).toBe('aborted');
      });
    }

    for (const [moment, before, written] of [
      ['while the model answers', [], []],
      ['after one step', [callsTheTool], TOOL_STEP],
    ] as const) {
      it(`are all of them, with what the run wrote, when it is stopped ${moment}`, async () => {
        const held = neverAnswers();
        const chat = await openAnsweredChat(...before, held.turn);
        const run = await chat.ask('user-2', 'Second question.');
        await held.reached;
        await run.stop();
        await run.ended();
        expect(await chat.rows()).toEqual([...FIRST_TURN, SECOND_QUESTION, ...written]);
      });
    }

    it('are all of them on a branch, whose parent is unchanged', async () => {
      const chat = await openAnsweredChat(answers('Another answer.'));
      const throughMessageId = await chat.lastRowId();
      await chat.askAndFinish('user-later', 'Another question.');
      const parent = await chat.rows();
      const { contextId } = await chat.bureau.contexts.fork(THREAD, {
        owner: OWNER,
        commandId: 'branch',
        throughMessageId,
      });
      await chat.askAndStopDuring(schedulesTheFirstSave, contextId);
      expect(await chat.rows(contextId)).toEqual([...FIRST_TURN, SECOND_QUESTION]);
      expect(await chat.rows()).toEqual(parent);
    });

    it('are all of them when a Codex turn is stopped', async () => {
      const chat = await openAnsweredChat();
      const first = await chat.send([userRow('user-1', 'First question.')], 'codex', 'codex');
      const turn = await chat.controlled.turn(0);
      turn.emit({ type: 'message', text: 'First answer.' });
      turn.finish();
      await first.ended();
      const page = await chat.load('codex');
      const second = await chat.send(
        [...page, userRow('user-2', 'Second question.')],
        'codex',
        'codex',
      );
      await chat.controlled.turn(1);
      await second.stop();
      await second.ended();
      expect(await chat.rows('codex')).toEqual([...FIRST_TURN, SECOND_QUESTION]);
    });
  });

  describe(`the message after an early stop, on ${label}`, () => {
    for (const [moment, match] of WITHOUT_CHECKPOINT) {
      for (const reloads of [true, false]) {
        it(`follows the earlier turns ${reloads ? 'after' : 'without'} a reload, stopped while ${moment}`, async () => {
          const chat = await openAnsweredChat(answers('Third answer.'));
          const page = await chat.load();
          await chat.askAndStopDuring(match);
          const held = reloads
            ? await chat.load()
            : [...page, userRow('user-2', 'Second question.')];
          const next = await chat.send([...held, userRow('user-3', 'Third question.')]);
          await next.ended();
          expect(chat.asked.at(-1)).toEqual([
            'First question.',
            'First answer.',
            'Second question.',
            'Third question.',
          ]);
          expect(await chat.rows()).toEqual([
            ...FIRST_TURN,
            SECOND_QUESTION,
            'user: Third question.',
            'assistant: Third answer.',
          ]);
        });
      }
    }
  });

  describe(`a checkpoint that cannot be read when the run finishes, on ${label}`, () => {
    it('keeps the earlier rows, says so, and takes the next message', async () => {
      const chat = await openAnsweredChat(answers('Lost answer.'), answers('Third answer.'));
      const warnings = watchWarnings();
      const failing = chat.seam.failReads(isTranscript, new Error('the row is damaged'));
      const run = await chat.ask('user-2', 'Second question.');
      const events = await run.ended();
      expect(events.at(-1)).toBe(EventType.RUN_FINISHED);
      failing.stop();
      expect(await chat.rows()).toEqual([...FIRST_TURN, SECOND_QUESTION]);
      expect(await chat.statusOf()).toBe('completed');
      expect(warnings).toEqual([
        expect.stringContaining(
          `"${run.runId}" to settle it; settling from the conversation it was launched with`,
        ),
      ]);
      expect(warnings[0]).toContain('the row is damaged');

      await chat.askAndFinish('user-3', 'Third question.');
      expect(await chat.rows()).toEqual([
        ...FIRST_TURN,
        SECOND_QUESTION,
        'user: Third question.',
        'assistant: Third answer.',
      ]);
    });

    it('keeps the reply and a compaction when only a step cannot be read', async () => {
      const chat = await openAnsweredChat(answers('Second answer.'));
      const warnings = watchWarnings();
      chat.compaction.due = true;
      const failing = chat.seam.failReads(isStepRecord, new Error('the step is damaged'));
      await chat.askAndFinish('user-2', 'Second question.');
      failing.stop();
      expectCompacted(await chat.rows(), [SECOND_QUESTION, 'assistant: Second answer.']);
      expect(warnings).toEqual([expect.stringContaining('settling from its transcript alone')]);
    });
  });

  describe(`a row removed on purpose, on ${label}`, () => {
    it('stays removed when the run that compacted it is stopped', async () => {
      const held = neverAnswers();
      const chat = await openAnsweredChat(callsTheTool, held.turn);
      chat.compaction.due = true;
      const run = await chat.ask('user-2', 'Second question.');
      await held.reached;
      await run.stop();
      await run.ended();
      expectCompacted(await chat.rows(), [SECOND_QUESTION, ...TOOL_STEP]);
    });

    it('stays removed by an earlier compaction when a later run is stopped early', async () => {
      const chat = await openAnsweredChat(answers('Compacted answer.'));
      chat.compaction.due = true;
      await chat.askAndFinish('user-later', 'Another question.');
      const compacted = await chat.rows();
      expect(compacted).not.toContain(FIRST_TURN[1]!);
      await chat.askAndStopDuring(schedulesTheFirstSave);
      expect(await chat.rows()).toEqual([...compacted, SECOND_QUESTION]);
    });

    it('stays removed by a discard when a later run is stopped early', async () => {
      const held = neverAnswers();
      const chat = await openAnsweredChat(callsTheTool, held.turn);
      const discarded = await chat.ask('user-later', 'Another question.');
      await held.reached;
      await discarded.stop();
      await discarded.ended();
      await chat.bureau.contexts.discardTurn(THREAD, {
        owner: OWNER,
        commandId: 'discard',
        runId: discarded.runId,
      });
      const kept = [...FIRST_TURN, 'user: Another question.'];
      expect(await chat.rows()).toEqual(kept);
      await chat.askAndStopDuring(schedulesTheFirstSave);
      expect(await chat.rows()).toEqual([...kept, SECOND_QUESTION]);
    });

    it('stays replaced by a regenerate when a later run is stopped early', async () => {
      const chat = await openAnsweredChat(answers('A better answer.'));
      await chat.bureau.contexts.regenerate(THREAD, {
        owner: OWNER,
        commandId: 'again',
        messageId: await chat.lastRowId(),
      });
      const regenerated = [FIRST_TURN[0]!, 'assistant: A better answer.'];
      expect(await chat.rows()).toEqual(regenerated);
      await chat.askAndStopDuring(schedulesTheFirstSave);
      expect(await chat.rows()).toEqual([...regenerated, SECOND_QUESTION]);
    });
  });
}
