/**
 * COR-3683 — a start on a chat whose last run has ended and is not yet saved. The run's workflow
 * has settled, and the chat still lacks the follow-ups the run took and its replies, so a start
 * waits for them (or takes them from the run's transcript) before it is compared with what the
 * chat holds: a message the run already took is never run twice, and a new one runs after the ended
 * run's rows. Each test holds a write or a read at a barrier; none waits for a time to pass.
 */
import { EventType } from '@ag-ui/core';
import type { GenerateContext } from '@lostgradient/operative';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { quietFor, waitUntil } from '@lostgradient/testing/wait-until';
import { describe, expect, it } from 'bun:test';

import { approvalToolbox, CHARGE } from '../test/ended-run-host.ts';
import { type HeldWrite, logsRunEnded, savesSessionAs } from '../test/session-input-fixtures.ts';
import {
  type Harness,
  type HarnessOptions,
  openHarness,
  runAgentInput,
  startRequest,
} from './ag-ui-fixtures.test-support.ts';
import { FrameReader, readAgUiStream, typesOf } from './ag-ui-stream.test-support.ts';
import { startIdleTurn } from './ag-ui-thread-admission.ts';

const THREAD = 'thread-1';
const OWNER = 'anonymous:local';
const OPENING = { id: 'user-1', role: 'user' as const, content: 'hello' };
const FOLLOW_UP = { id: 'follow-up-1', role: 'user' as const, content: 'One more thing' };
const NEW_MESSAGE = { id: 'user-2', role: 'user' as const, content: 'Something else' };
const ENDED_RUN = ['hello', 'First.', 'One more thing', 'Answer.'];

const say = (content: string) => ({
  kind: 'respond' as const,
  response: { content, toolCalls: [] },
});
const BLOCK = { kind: 'block' as const, barrier: 'hold' };

const chargeOnce = { kind: 'respond' as const, response: CHARGE };

const heldSaves: HeldWrite[] = [];

async function withHarness<T>(
  options: Partial<HarnessOptions>,
  body: (harness: Harness) => Promise<T>,
): Promise<T> {
  const harness = await openHarness({
    script: [BLOCK, say('First.'), say('Answer.'), say('Second run.'), say('Third run.')],
    storage: 'sqlite',
    seamStorage: true,
    ...options,
  });
  try {
    return await body(harness);
  } finally {
    // Closing the Bureau waits for a save that a failed test left held.
    for (const save of heldSaves.splice(0)) save.release();
    await harness.dispose();
  }
}

/** A second host on the harness's storage, which holds none of its runs. */
async function withPeer<T>(harness: Harness, body: (peer: Harness) => Promise<T>): Promise<T> {
  const peer = await harness.peer([say('Second run.'), say('Third run.')]);
  try {
    return await body(peer);
  } finally {
    await peer.dispose();
  }
}

/** Starts the run that answers the opening message, and has it accept the follow-up. */
async function startRun({ handler, bureau, generate }: Harness) {
  const stream = new FrameReader(
    await handler(startRequest(runAgentInput({ threadId: THREAD, messages: [OPENING] }))),
  );
  await stream.until(EventType.STEP_STARTED);
  await generate.reached('hold');
  const admitted = await bureau.contexts.input(THREAD, {
    id: FOLLOW_UP.id,
    principal: OWNER,
    deliveryMode: 'steer',
    payload: FOLLOW_UP.content,
  });
  expect(admitted.outcome).toBe('admitted');
  return stream;
}

/** Runs the opening message and the follow-up to the end, with the save of the run's end held. */
async function endWithSaveHeld(harness: Harness, status = 'completed') {
  const save = harness.seam!.holdWrite(savesSessionAs(status));
  heldSaves.push(save);
  const stream = await startRun(harness);
  harness.generate.release('hold');
  await save.reached;
  await stream.cancel();
  return save;
}

/** Runs the opening message to an approval, with the save of the run's end held. */
async function askWithSaveHeld(harness: Harness) {
  const save = harness.seam!.holdWrite(savesSessionAs('completed'));
  heldSaves.push(save);
  const stream = await harness.handler(startRequest(runAgentInput({ threadId: THREAD })));
  await save.reached;
  await stream.body?.cancel();
  return save;
}

/** What the page sends: the messages it holds, the last of which it wants answered. */
const start = async (
  { handler }: Pick<Harness, 'handler'>,
  runId: string,
  message: typeof OPENING | undefined,
) =>
  readAgUiStream(
    await handler(
      startRequest(
        runAgentInput({
          threadId: THREAD,
          runId,
          messages: [OPENING, ...(message === undefined ? [] : [message])],
        }),
      ),
    ),
  );

/** Whether `started` has not answered in a window in which an admitted start would have. */
async function staysPending(started: Promise<unknown>): Promise<boolean> {
  let settled = false;
  const settle = () => {
    settled = true;
  };
  void started.then(settle, settle);
  await quietFor(150);
  return !settled;
}

const sessionOf = async ({ bureau }: Pick<Harness, 'bureau'>) =>
  (await bureau.contexts.get(THREAD))!;

async function lastRunOf(harness: Pick<Harness, 'bureau'>): Promise<string> {
  const { metadata } = await sessionOf(harness);
  return metadata['lastRunId'] as string;
}

async function rowsOf(harness: Pick<Harness, 'bureau'>) {
  const { conversationHistory } = await sessionOf(harness);
  const { ids, messages } = conversationHistory;
  return ids.map((id) => messages[id]!.content);
}

/** What the model was asked: the conversation up to the message it answers, without its reply. */
function requestOf(context: GenerateContext) {
  const messages = context.conversation.getMessages();
  const asked = messages.findLastIndex((message) => message.role === 'user');
  return messages.slice(0, asked + 1).map((message) => message.content);
}

const refusal = (frames: Awaited<ReturnType<typeof start>>) =>
  frames.map(({ event }) => (event.type === EventType.RUN_ERROR ? event.code : event.type));

const transcriptOf = (runId: string) => `durable-run:${runId}:transcript`;

describe('a start while the ended run is being saved', () => {
  it('waits for the save, then refuses a follow-up the run already took', async () => {
    await withHarness({}, async (harness) => {
      const save = await endWithSaveHeld(harness);
      const calls = harness.generate.calls.length;

      const repeated = start(harness, 'client-run-2', FOLLOW_UP);
      expect(await staysPending(repeated)).toBe(true);
      save.release();

      expect(refusal(await repeated)).toEqual(['INVALID_INPUT']);
      expect(harness.generate.calls.length).toBe(calls);
      expect(await rowsOf(harness)).toEqual(ENDED_RUN);
    });
  });

  it('waits for the save, then attaches a repeat under the same runId to the run', async () => {
    await withHarness({}, async (harness) => {
      const save = await endWithSaveHeld(harness);
      const calls = harness.generate.calls.length;

      const repeated = start(harness, 'client-run-1', FOLLOW_UP);
      expect(await staysPending(repeated)).toBe(true);
      save.release();

      const types = typesOf(await repeated);
      expect(types.at(0)).toBe(EventType.RUN_STARTED);
      expect(types.at(-1)).toBe(EventType.RUN_FINISHED);
      expect(harness.generate.calls.length).toBe(calls);
      expect(await rowsOf(harness)).toEqual(ENDED_RUN);
    });
  });

  it('refuses the opening message under another runId, and attaches it under its own', async () => {
    await withHarness({}, async (harness) => {
      const save = await endWithSaveHeld(harness);
      const calls = harness.generate.calls.length;

      const other = start(harness, 'client-run-2', undefined);
      expect(await staysPending(other)).toBe(true);
      save.release();
      expect(refusal(await other)).toEqual(['INVALID_INPUT']);
      expect(typesOf(await start(harness, 'client-run-1', undefined)).at(-1)).toBe(
        EventType.RUN_FINISHED,
      );
      expect(harness.generate.calls.length).toBe(calls);
      expect(await rowsOf(harness)).toEqual(ENDED_RUN);
    });
  });

  it('runs a new message once, after the ended run’s rows, with them in its request', async () => {
    await withHarness({}, async (harness) => {
      const save = await endWithSaveHeld(harness);
      const calls = harness.generate.calls.length;

      const started = start(harness, 'client-run-2', NEW_MESSAGE);
      expect(await staysPending(started)).toBe(true);
      save.release();

      expect(typesOf(await started).at(-1)).toBe(EventType.RUN_FINISHED);
      expect(harness.generate.calls.length).toBe(calls + 1);
      expect(requestOf(harness.generate.calls.at(-1)!.context)).toEqual([
        ...ENDED_RUN,
        'Something else',
      ]);
      await harness.bureau.internals.whenTaskRecorded(await lastRunOf(harness));
      expect(await rowsOf(harness)).toEqual([...ENDED_RUN, 'Something else', 'Second run.']);
    });
  });

  it('has startIdleTurn wait, and answer after the ended run’s rows', async () => {
    await withHarness({}, async (harness) => {
      const save = await endWithSaveHeld(harness);

      const started = startIdleTurn(harness.bureau, {
        threadId: THREAD,
        input: 'Something else',
        principal: OWNER,
        startedBy: undefined,
      });
      expect(await staysPending(started)).toBe(true);
      save.release();

      const { id } = await started;
      await harness.bureau.internals.whenTaskRecorded(id);
      expect(requestOf(harness.generate.calls.at(-1)!.context)).toEqual([
        ...ENDED_RUN,
        'Something else',
      ]);
      expect(await rowsOf(harness)).toEqual([...ENDED_RUN, 'Something else', 'Second run.']);
    });
  });

  it('answers a second start as busy while the first one waits', async () => {
    await withHarness({}, async (harness) => {
      const save = await endWithSaveHeld(harness);
      const calls = harness.generate.calls.length;

      const first = start(harness, 'client-run-2', NEW_MESSAGE);
      expect(await staysPending(first)).toBe(true);
      expect(refusal(await start(harness, 'client-run-3', NEW_MESSAGE))).toEqual(['THREAD_BUSY']);
      save.release();

      expect(typesOf(await first).at(-1)).toBe(EventType.RUN_FINISHED);
      expect(harness.generate.calls.length).toBe(calls + 1);
    });
  });

  it('answers as busy when the run ends between the read of the chat and the start', async () => {
    await withHarness({}, async (harness) => {
      const running = await startRun(harness);
      // The start has read the chat of a run that is still going, and goes no further yet.
      const read = harness.seam!.holdRead((key) => key.startsWith('context-tombstone:v1:'));
      const repeated = start(harness, 'client-run-2', FOLLOW_UP);
      await read.reached;
      harness.generate.release('hold');
      await running.rest();
      const calls = harness.generate.calls.length;
      read.release();

      expect(refusal(await repeated)).toEqual(['THREAD_BUSY']);
      expect(harness.generate.calls.length).toBe(calls);
      expect(await rowsOf(harness)).toEqual(ENDED_RUN);
    });
  });
});

describe('a start where there is no save to wait for', () => {
  it('takes the rows from the transcript after a save that failed every time', async () => {
    const reported: string[] = [];
    const onDiagnostic: HarnessOptions['onDiagnostic'] = ({ scope }) => void reported.push(scope);
    await withHarness({ onDiagnostic }, async (harness) => {
      const failing = harness.seam!.failWrites(
        savesSessionAs('completed'),
        new Error('The disk is full.'),
      );
      const stream = await startRun(harness);
      harness.generate.release('hold');
      await waitUntil(() => failing.attempts() === 3, { message: 'the save is given up on' });
      await stream.cancel();
      await harness.bureau.internals.whenTaskRecorded(await lastRunOf(harness));
      failing.stop();
      expect(reported).toEqual(['session-persistence']);
      expect(await rowsOf(harness)).toEqual(['hello']);
      const calls = harness.generate.calls.length;

      expect(refusal(await start(harness, 'client-run-2', FOLLOW_UP))).toEqual(['INVALID_INPUT']);
      expect(harness.generate.calls.length).toBe(calls);
      expect(await rowsOf(harness)).toEqual(ENDED_RUN);

      const started = await start(harness, 'client-run-3', NEW_MESSAGE);
      expect(typesOf(started).at(-1)).toBe(EventType.RUN_FINISHED);
      expect(requestOf(harness.generate.calls.at(-1)!.context)).toEqual([
        ...ENDED_RUN,
        'Something else',
      ]);
    });
  });

  it('takes the rows from the transcript on a second host, and stores each once', async () => {
    // One checkpoint is the least that retention keeps; the transcript is not among those pruned.
    await withHarness({ retention: { checkpoints: { keepLast: 1 } } }, async (harness) => {
      const save = await endWithSaveHeld(harness);
      const runId = await lastRunOf(harness);
      await waitUntil(
        async () => {
          const records = await harness.bureau.internals.auditTrail!.query({ runId });
          return records.some(
            ({ type, detail }) =>
              type === 'run.cleanup-settled' &&
              JSON.stringify(detail) === '{"acknowledgement":{"status":"completed"}}',
          );
        },
        { message: 'the checkpoints are pruned' },
      );
      await withPeer(harness, async (peer) => {
        expect(refusal(await start(peer, 'client-run-2', FOLLOW_UP))).toEqual(['INVALID_INPUT']);
        expect(peer.generate.calls.length).toBe(0);
        expect(await rowsOf(peer)).toEqual(ENDED_RUN);

        save.release();
        await harness.bureau.internals.whenTaskRecorded(runId);
        expect(await rowsOf(peer)).toEqual(ENDED_RUN);
        expect(await sessionOf(peer)).toMatchObject({ metadata: { lastRunStatus: 'completed' } });
      });
    });
  });

  it('attaches a repeat under the same runId on a second host', async () => {
    await withHarness({}, async (harness) => {
      const save = await endWithSaveHeld(harness);
      await withPeer(harness, async (peer) => {
        const repeated = start(peer, 'client-run-1', FOLLOW_UP);
        // The rows come from the transcript: the first host's save is still held.
        const rowsSaved = waitUntil(async () => {
          const rows = await rowsOf(peer);
          return rows.length === ENDED_RUN.length;
        });
        expect(await Promise.race([rowsSaved.then(() => 'rows'), repeated])).toBe('rows');
        save.release();

        const types = typesOf(await repeated);
        expect(types.at(0)).toBe(EventType.RUN_STARTED);
        expect(types.at(-1)).toBe(EventType.RUN_FINISHED);
        expect(peer.generate.calls.length).toBe(0);
        expect(await rowsOf(peer)).toEqual(ENDED_RUN);
      });
    });
  });

  it('keeps a second host’s new run last when the first host’s save lands after it', async () => {
    await withHarness({}, async (harness) => {
      const save = await endWithSaveHeld(harness);
      const ended = await lastRunOf(harness);
      await withPeer(harness, async (peer) => {
        expect(typesOf(await start(peer, 'client-run-2', NEW_MESSAGE)).at(-1)).toBe(
          EventType.RUN_FINISHED,
        );
        const second = await lastRunOf(peer);
        await peer.bureau.internals.whenTaskRecorded(second);
        expect(requestOf(peer.generate.calls.at(-1)!.context)).toEqual([
          ...ENDED_RUN,
          'Something else',
        ]);

        save.release();
        await harness.bureau.internals.whenTaskRecorded(ended);
        expect(await rowsOf(peer)).toEqual([...ENDED_RUN, 'Something else', 'Second run.']);
        expect(await lastRunOf(peer)).toBe(second);
      });
    });
  });

  it('knows the follow-up of a run that failed after taking it', async () => {
    const script = [BLOCK, say('First.'), { kind: 'fail' as const, error: new Error('No model.') }];
    await withHarness({ script }, async (harness) => {
      await endWithSaveHeld(harness, 'error');
      await withPeer(harness, async (peer) => {
        expect(refusal(await start(peer, 'client-run-2', FOLLOW_UP))).toEqual(['INVALID_INPUT']);
        expect(peer.generate.calls.length).toBe(0);
        expect(await rowsOf(peer)).toEqual(['hello', 'First.', 'One more thing']);
      });
    });
  });

  it('answers as busy while the transcript cannot be read', async () => {
    await withHarness({}, async (harness) => {
      await endWithSaveHeld(harness);
      const runId = await lastRunOf(harness);
      await withPeer(harness, async (peer) => {
        const failing = peer.seam!.failReads(
          (key) => key === transcriptOf(runId),
          new Error('The store is away.'),
        );
        expect(refusal(await start(peer, 'client-run-2', NEW_MESSAGE))).toEqual(['THREAD_BUSY']);
        const refused = await rejectionOf(
          startIdleTurn(peer.bureau, {
            threadId: THREAD,
            input: 'Something else',
            principal: OWNER,
            startedBy: undefined,
          }),
        );
        expect(refused).toMatchObject({ code: 'CONFLICT' });
        expect(peer.generate.calls.length).toBe(0);
        failing.stop();

        expect(typesOf(await start(peer, 'client-run-2', NEW_MESSAGE)).at(-1)).toBe(
          EventType.RUN_FINISHED,
        );
      });
    });
  });

  it('admits a new message when the transcript is gone', async () => {
    await withHarness({}, async (harness) => {
      await endWithSaveHeld(harness);
      await harness.seam!.storage.delete(transcriptOf(await lastRunOf(harness)));
      await withPeer(harness, async (peer) => {
        expect(typesOf(await start(peer, 'client-run-2', NEW_MESSAGE)).at(-1)).toBe(
          EventType.RUN_FINISHED,
        );
        expect(requestOf(peer.generate.calls.at(-1)!.context)).toEqual(['hello', 'Something else']);
      });
    });
  });

  it.each<[string, (stored: string) => string]>([
    ['is not JSON', (stored) => stored.slice(0, -1)],
    ['is no conversation', () => '{"ids":["user-1"]}'],
    ['is a number', () => '7'],
    ['lacks a part', (stored) => stored.replace('"currentPath"', '"path"')],
  ])('takes a transcript that %s for one that is gone', async (_, damage) => {
    await withHarness({}, async (harness) => {
      await endWithSaveHeld(harness);
      const { storage } = harness.seam!;
      const key = transcriptOf(await lastRunOf(harness));
      const damaged = damage(new TextDecoder().decode((await storage.get(key))!));
      await storage.put(key, new TextEncoder().encode(damaged));
      await withPeer(harness, async (peer) => {
        const { id } = await startIdleTurn(peer.bureau, {
          threadId: THREAD,
          input: 'Something else',
          principal: OWNER,
          startedBy: undefined,
        });
        await peer.bureau.internals.whenTaskRecorded(id);
        expect(await rowsOf(peer)).toEqual(['hello', 'Something else', 'Second run.']);
      });
    });
  });

  it('keeps the approval of a run whose own save lands before the rows do', async () => {
    const script = [chargeOnce];
    await withHarness({ script, toolbox: approvalToolbox() }, async (harness) => {
      // The second host is up before the run: one that boots after it saves the run's end itself.
      await withPeer(harness, async (peer) => {
        const save = await askWithSaveHeld(harness);
        const runId = await lastRunOf(harness);
        // The second host has read the chat of a run that is not saved yet.
        const read = peer.seam!.holdRead((key) => key === transcriptOf(runId));
        const started = start(peer, 'client-run-2', NEW_MESSAGE);
        await read.reached;
        save.release();
        await harness.bureau.internals.whenTaskRecorded(runId);
        const { metadata } = await sessionOf(harness);
        expect(Object.keys(metadata['pendingApprovalOverrides'] as object)).toHaveLength(1);
        read.release();

        expect(refusal(await started)).toEqual(['THREAD_BUSY']);
        expect(peer.generate.calls.length).toBe(0);
        expect(await sessionOf(peer)).toMatchObject({ metadata });
      });
    });
  });

  it('keeps the approval a host that boots after the run saves with its rows', async () => {
    const script = [chargeOnce];
    await withHarness({ script, toolbox: approvalToolbox() }, async (harness) => {
      const save = await askWithSaveHeld(harness);
      const runId = await lastRunOf(harness);
      await withPeer(harness, async (peer) => {
        const booted = await sessionOf(peer);
        expect(booted.metadata['lastRunStatus']).toBe('completed');
        expect(Object.keys(booted.metadata['pendingApprovalOverrides'] as object)).toHaveLength(1);
        const reads = peer.seam!.countReads((key) => key === transcriptOf(runId));

        // The rows and the approval are in the chat, so the start has nothing to read them from.
        expect(refusal(await start(peer, 'client-run-2', NEW_MESSAGE))).toEqual(['THREAD_BUSY']);
        expect(reads()).toBe(0);
        expect(peer.generate.calls.length).toBe(0);

        save.release();
        await harness.bureau.internals.whenTaskRecorded(runId);
        const saved = await sessionOf(peer);
        expect(saved.conversationHistory.ids).toEqual(booted.conversationHistory.ids);
        expect(saved.metadata['pendingApprovalOverrides']).toEqual(
          booted.metadata['pendingApprovalOverrides'],
        );
      });
    });
  });
});

describe('a start after a run that ended without taking its follow-up', () => {
  // The follow-up is still open in the chat's mailbox, which gives it to the next run, until the
  // ended run's input is settled. A start that went ahead at the save would hold it twice.
  it('waits until the follow-up is settled, and answers it once when it is sent again', async () => {
    const script = [
      BLOCK,
      { kind: 'fail' as const, error: new Error('No model.') },
      say('Second run.'),
    ];
    await withHarness({ script }, async (harness) => {
      const failing = harness.seam!.failWrites(logsRunEnded, new Error('The log is away.'));
      const save = await endWithSaveHeld(harness, 'error');
      const calls = harness.generate.calls.length;
      const started = start(harness, 'client-run-2', FOLLOW_UP);
      expect(await staysPending(started)).toBe(true);
      save.release();
      await waitUntil(() => failing.attempts() > 1, { message: 'the settlement tries again' });
      const waited = await staysPending(started);
      failing.stop();

      expect(typesOf(await started).at(-1)).toBe(EventType.RUN_FINISHED);
      await harness.bureau.internals.whenTaskRecorded(await lastRunOf(harness));
      expect(harness.generate.calls.length).toBe(calls + 1);
      expect(requestOf(harness.generate.calls.at(-1)!.context)).toEqual([
        'hello',
        'One more thing',
      ]);
      expect(await rowsOf(harness)).toEqual(['hello', 'One more thing', 'Second run.']);
      expect(waited).toBe(true);
    });
  });
});
