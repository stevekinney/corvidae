/**
 * COR-3702 — a Retry (`contexts.resumeTurn`) against a message sent through the AG-UI mount, in both
 * orders, and over a turn whose run recalled memories. The two decide under one lease on the thread,
 * so one of them starts a run and the other is refused.
 */
import { EventType } from '@ag-ui/core';
import {
  createGovernedMemory,
  createMemoryAuthority,
  createMemoryGovernanceLedger,
  createMemoryGovernancePolicy,
  createMemoryVectorStore,
} from '@lostgradient/memory';
import {
  createInMemoryMemoryRecordStorage,
  createMockEmbedder,
  createTestEmbedders,
} from '@lostgradient/memory/testing';
import { MemoryStorage } from '@lostgradient/storage';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { describe, expect, it, spyOn } from 'bun:test';

import { SessionResumeRefusedError } from '../session-resume.ts';
import {
  type Harness,
  openHarness,
  runAgentInput,
  startRequest,
} from './ag-ui-fixtures.test-support.ts';
import { AG_UI_LEASE_KEY_PREFIX } from './ag-ui-lease.ts';
import { FrameReader, readAgUiStream } from './ag-ui-stream.test-support.ts';
import { AFTER_RUN_FORWARDED_PROP } from './ag-ui-vocabulary.ts';

const THREAD = 'thread-1';
const OWNER = 'anonymous:local';

const say = (content: string) => ({
  kind: 'respond' as const,
  response: { content, toolCalls: [] },
});
const fails = { kind: 'fail' as const, error: new Error('the model failed') };

async function withHarness<T>(
  options: Parameters<typeof openHarness>[0],
  body: (harness: Harness) => Promise<T>,
): Promise<T> {
  const harness = await openHarness(options);
  try {
    return await body(harness);
  } finally {
    await harness.dispose();
  }
}

const send = (harness: Harness, id: string) =>
  harness.handler(
    startRequest(
      runAgentInput({ runId: `run-${id}`, messages: [{ id, role: 'user', content: id }] }),
    ),
  );

const threadOf = async (harness: Harness) => (await harness.bureau.contexts.get(THREAD))!;

/** Sends a message whose run fails, and answers that run once the thread records its end. */
async function failedRun(harness: Harness): Promise<string> {
  await readAgUiStream(await send(harness, 'hello'));
  return endOf(harness, 'error');
}

/** The run the thread records as its last, once it records that run ended with `status`. */
async function endOf(harness: Harness, status: 'error' | 'completed'): Promise<string> {
  await waitUntil(async () => {
    const { metadata } = await threadOf(harness);
    return metadata['lastRunStatus'] === status;
  });
  const { metadata } = await threadOf(harness);
  const runId = metadata['lastRunId'];
  if (typeof runId !== 'string') throw new Error('The thread names no last run.');
  return runId;
}

const retry = (harness: Harness, runId: string) =>
  harness.bureau.contexts.resumeTurn(THREAD, {
    owner: OWNER,
    commandId: `retry:${runId}`,
    runId,
  });

/** What the person said, as the thread holds it. */
const said = async (harness: Harness) => {
  const { conversationHistory: history } = await threadOf(harness);
  return history.ids.flatMap((id) => {
    const row = history.messages[id]!;
    return row.role === 'user' && !row.hidden ? [row.content] : [];
  });
};

describe('a retry and a message sent at once', () => {
  it('is refused when the message has the thread first, and the message starts the one run', async () => {
    await withHarness({ script: [fails, say('To the message.')] }, async (harness) => {
      const failed = await failedRun(harness);
      const reached = Promise.withResolvers<void>();
      const held = Promise.withResolvers<void>();
      const startTask = harness.bureau.tasks.start.bind(harness.bureau.tasks);
      spyOn(harness.bureau.tasks, 'start').mockImplementationOnce(
        async (...parameters: Parameters<typeof startTask>) => {
          reached.resolve();
          await held.promise;
          return startTask(...parameters);
        },
      );
      // The mount has found the thread idle and not yet started its run.
      const sending = send(harness, 'more');
      await reached.promise;
      const kv = harness.bureau.internals.kv!;
      const get = kv.get.bind(kv);
      const foundHeld = Promise.withResolvers<void>();
      const reads = spyOn(kv, 'get').mockImplementation(async (key: string) => {
        const value = await get(key);
        if (key.startsWith(`${AG_UI_LEASE_KEY_PREFIX}:thread:`)) foundHeld.resolve();
        return value;
      });
      const retrying = retry(harness, failed).catch((error: unknown) => error);
      await foundHeld.promise;
      reads.mockRestore();

      held.resolve();
      await readAgUiStream(await sending);
      const refused = await retrying;

      expect(refused).toBeInstanceOf(SessionResumeRefusedError);
      expect((refused as SessionResumeRefusedError).reason).toBe('not-latest-turn');
      expect(harness.generate.callCount).toBe(2);
      expect(await said(harness)).toEqual(['hello', 'more']);
    });
  });

  it('starts the one run when it has the thread first, and the message is told the thread is busy', async () => {
    await withHarness(
      { script: [fails, { kind: 'block', barrier: 'retried' }, say('To the retry.')] },
      async (harness) => {
        const failed = await failedRun(harness);
        const registry = harness.bureau.internals.taskRegistry;
        const admit = registry.recordAdmission.bind(registry);
        const reached = Promise.withResolvers<void>();
        const held = Promise.withResolvers<void>();
        Object.defineProperty(registry, 'recordAdmission', {
          configurable: true,
          value: async (...parameters: Parameters<typeof admit>) => {
            reached.resolve();
            await held.promise;
            return admit(...parameters);
          },
        });

        const retrying = retry(harness, failed);
        await reached.promise;
        const whileStarting = await readAgUiStream(await send(harness, 'more'));
        held.resolve();
        const { runId } = await retrying;
        const whileRunning = new FrameReader(await send(harness, 'more'));
        const first = await whileRunning.next();
        harness.generate.release('retried');
        await whileRunning.rest();
        const answered = await endOf(harness, 'completed');

        for (const event of [whileStarting[0]!.event, first!.event]) {
          expect(event).toMatchObject({ type: EventType.RUN_ERROR, code: 'THREAD_BUSY' });
        }
        expect(answered).toBe(runId);
        expect(harness.generate.callCount).toBe(2);
        expect(await said(harness)).toEqual(['hello']);
      },
    );
  });
});

describe('a retry the moment the stream says the run failed', () => {
  it('waits for the end to be saved, and is answered', async () => {
    await withHarness({ script: [fails, say('Answered.')] }, async (harness) => {
      await readAgUiStream(await send(harness, 'hello'));
      // The list the page reads says the run failed before anything about its end is stored.
      const { tasks } = await harness.bureau.internals.taskRegistry.enumerate({
        contextId: THREAD,
        limit: 1,
        offset: 0,
      });
      expect(tasks[0]?.status).toBe('failed');

      const { runId } = await retry(harness, tasks[0]!.id);

      expect(await endOf(harness, 'completed')).toBe(runId);
      expect(harness.generate.callCount).toBe(2);
      expect(await said(harness)).toEqual(['hello']);
    });
  });
});

describe('a message sent again after the run that failed on it', () => {
  /** What the page sends when Retry sends the message again: the message, and the run that failed. */
  const sendAgain = (harness: Harness, id: string, afterRunId: unknown) =>
    harness.handler(
      startRequest(
        runAgentInput({
          runId: `run-${id}`,
          messages: [{ id, role: 'user', content: id }],
          forwardedProps: { [AFTER_RUN_FORWARDED_PROP]: afterRunId },
        }),
      ),
    );
  const ADVANCED = { type: EventType.RUN_ERROR, code: 'THREAD_ADVANCED' };

  it.each(['this Bureau', 'another Bureau on the store'])(
    'is refused once a second page has had it answered through %s, and nothing is stored',
    async (which) => {
      await withHarness(
        { script: [fails, say('Answered.')], storage: 'sqlite' },
        async (harness) => {
          const failed = await failedRun(harness);
          await readAgUiStream(await sendAgain(harness, 'again', failed));
          await endOf(harness, 'completed');
          const other = which === 'this Bureau' ? harness : await harness.peer([]);

          const [first, ...rest] = await readAgUiStream(
            await sendAgain(other, 'once more', failed),
          );

          expect(first!.event).toMatchObject(ADVANCED);
          expect(rest).toEqual([]);
          expect(await said(harness)).toEqual(['hello', 'again']);
          expect(harness.generate.callCount).toBe(2);
          if (other !== harness) await other.dispose();
        },
      );
    },
  );

  it('is refused while the answer is still being written, and by a Retry that went on', async () => {
    await withHarness(
      { script: [fails, { kind: 'block', barrier: 'writing' }, say('Answered.')] },
      async (harness) => {
        const failed = await failedRun(harness);
        await retry(harness, failed);
        await harness.generate.reached('writing');

        const refused = await readAgUiStream(await sendAgain(harness, 'again', failed));
        harness.generate.release('writing');
        await endOf(harness, 'completed');
        const later = await readAgUiStream(await sendAgain(harness, 'again', failed));

        expect(refused[0]!.event).toMatchObject(ADVANCED);
        expect(later[0]!.event).toMatchObject(ADVANCED);
        expect(await said(harness)).toEqual(['hello']);
        expect(harness.generate.callCount).toBe(2);
      },
    );
  });

  it('starts one run when two pages send it at once', async () => {
    await withHarness({ script: [fails, say('Answered.')] }, async (harness) => {
      const failed = await failedRun(harness);

      const answers = await Promise.all(
        ['again', 'once more'].map(async (id) =>
          readAgUiStream(await sendAgain(harness, id, failed)),
        ),
      );
      await endOf(harness, 'completed');

      const refused = answers.filter((frames) => frames[0]!.event.type === EventType.RUN_ERROR);
      expect(refused).toHaveLength(1);
      expect(await said(harness)).toHaveLength(2);
      expect(harness.generate.callCount).toBe(2);
    });
  });

  it('joins the run it started when its answer was lost, though that run is a later one', async () => {
    await withHarness({ script: [fails, say('Answered.')] }, async (harness) => {
      const failed = await failedRun(harness);
      await readAgUiStream(await sendAgain(harness, 'again', failed));
      await endOf(harness, 'completed');

      const repeated = await readAgUiStream(await sendAgain(harness, 'again', failed));

      expect(repeated[0]!.event.type).toBe(EventType.RUN_STARTED);
      expect(harness.generate.callCount).toBe(2);
    });
  });

  it('is refused when it names no run, and is not checked when it says nothing', async () => {
    await withHarness({ script: [fails, say('Answered.')] }, async (harness) => {
      await failedRun(harness);

      for (const afterRunId of ['', 7, null]) {
        const frames = await readAgUiStream(await sendAgain(harness, 'again', afterRunId));
        expect(frames[0]!.event).toMatchObject({
          type: EventType.RUN_ERROR,
          code: 'INVALID_INPUT',
        });
      }
      const older = await readAgUiStream(await sendAgain(harness, 'again', undefined));

      expect(older[0]!.event.type).toBe(EventType.RUN_STARTED);
    });
  });
});

describe('a retry of a run that recalled memories', () => {
  it('answers the message the recall was for, which stays in the thread once', async () => {
    const memory = createGovernedMemory({
      storage: createInMemoryMemoryRecordStorage(),
      ledger: createMemoryGovernanceLedger(new MemoryStorage()),
      ...createTestEmbedders(createMockEmbedder(64), 64),
      vectors: createMemoryVectorStore(new MemoryStorage()),
      policy: createMemoryGovernancePolicy({ revision: 'governance:retry' }),
    });
    await memory.init();
    const authority = createMemoryAuthority({
      principal: { kind: 'user', id: OWNER },
      tenantId: 'ag-ui-fixture',
      ownerId: OWNER,
      purpose: 'test',
      capabilities: ['memory:write'],
      policyRevision: 'test:1',
      projection: 'bureau',
    });
    await memory.write(authority, 'The user prefers aisle seats.', {
      collection: 'assistant',
      source: 'conversation',
    });
    await withHarness({ script: [fails, say('Answered.')], memory }, async (harness) => {
      const failed = await failedRun(harness);
      const { conversationHistory: before } = await threadOf(harness);
      // The recall follows the message, so the message is not the thread's last row.
      expect(before.messages[before.ids.at(-1)!]?.metadata?.['memoryEvidence']).toBeDefined();

      await retry(harness, failed);
      await endOf(harness, 'completed');

      expect(await said(harness)).toEqual(['hello']);
      const { conversationHistory: after } = await threadOf(harness);
      expect(after.messages[after.ids.at(-1)!]?.content).toBe('Answered.');
      expect(harness.generate.callCount).toBe(2);
    });
  });
});
