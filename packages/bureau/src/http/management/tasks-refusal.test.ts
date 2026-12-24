/**
 * Why a host refused a run (COR-3502): every way to read a run, over a real Bureau and its handler.
 * Only `bureau.tasks.get` and `bureau.tasks.explain` answer the stored code, to a caller the host
 * lets be told at the time of the read. To everyone else a refused run reads exactly as a run that
 * failed with no reason stored.
 */
import { createAgent } from '@lostgradient/operative';
import { MemoryStorage, textValueStore } from '@lostgradient/storage';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, it } from 'bun:test';

import { runRefusalOf } from '../../run-refusal.ts';
import { TASK_RECORD_KEY_PREFIX } from '../../task-registry.ts';
import {
  openBureau,
  type OpenedBureau,
  OWNER,
  readFrames,
  rpc,
  subscribeRequest,
} from './management-fixtures.test-support.ts';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

const CODE = 'plan-not-for-this-run';
const SENTENCE = 'refused the plan';

/** Every way to read one run over the handler. */
const SURFACES = {
  'bureau.tasks.get': (runId: string) => ({ taskId: runId }),
  'bureau.tasks.explain': (runId: string) => ({ runId }),
  'bureau.tasks.list': () => ({}),
  'bureau.tasks.inspect': (runId: string) => ({ taskId: runId }),
  'bureau.runs.timeline': (runId: string) => ({ runId }),
  'bureau.tasks.explanation.get': (runId: string) => ({ runId }),
  'bureau.audit.query': (runId: string) => ({ runId }),
  'bureau.notifications.list': () => ({}),
} as const;

/** The two that may say why. */
const TELLING = new Set(['bureau.tasks.get', 'bureau.tasks.explain']);

async function open() {
  /** Whose reads the host lets be told, decided at each read. */
  const told = { subjects: new Set<string>(), broken: false };
  /** What the next run does before it ends. */
  const next = { refuse: true, fail: true };
  const storage = new MemoryStorage();
  const held: { opened?: OpenedBureau } = {};
  const opened = await openBureau({
    storage,
    durableHistory: false,
    agents: {
      refused: createAgent({
        name: 'refused',
        generate: async (context) => {
          if (next.refuse) held.opened!.bureau.recordRunRefusal(context.runId!, CODE);
          if (next.fail) throw new Error('the model was not to be had');
          return { content: 'served', toolCalls: [] };
        },
      }),
    },
    handlerOptions: {
      readsRunRefusals: async (principal) => {
        if (told.broken) throw new Error('the directory is down');
        return principal.method !== 'unauthenticated' && told.subjects.has(principal.subject!);
      },
    },
  });
  held.opened = opened;
  cleanups.push(() => opened.dispose());
  const run = async (options: { refuse?: boolean; fail?: boolean } = {}) => {
    Object.assign(next, { refuse: true, fail: true, ...options });
    const handle = await opened.bureau.tasks.start('refused', 'go', { principal: OWNER.alice });
    await waitUntil(async () => {
      const task = await opened.bureau.tasks.get(handle.id);
      return task?.status === 'failed' || task?.status === 'completed';
    });
    await opened.bureau.internals.taskRegistry.flush();
    return handle.id;
  };
  const records = textValueStore(storage);
  const recordOf = async (runId: string) => {
    const keys = await records.list('');
    const key = keys.find(
      (candidate) => candidate.includes(TASK_RECORD_KEY_PREFIX) && candidate.endsWith(runId),
    )!;
    const stored = await records.get(key);
    return { key, value: JSON.parse(stored!) as Record<string, unknown> };
  };
  return { opened, told, run, records, recordOf };
}

async function answer(
  opened: OpenedBureau,
  method: keyof typeof SURFACES,
  runId: string,
  key: string,
) {
  return rpc(opened.handler, method, SURFACES[method](runId), key);
}

/** The status and the frames of the run's event stream. */
async function stream(opened: OpenedBureau, runId: string, key: string): Promise<string> {
  const response = await opened.handler(
    subscribeRequest('bureau.tasks.events', { taskId: runId }, key),
  );
  if (response.status !== 200) return `${response.status} ${await response.text()}`;
  const frames = await readFrames(response, {
    stop: (seen) => seen.some((frame) => JSON.stringify(frame.data).includes('"failed"')),
  });
  return `200 ${JSON.stringify(frames)}`;
}

/** What is particular to one run, and so no sign of whether a reason is stored. */
function withoutParticulars(text: string, runId: string): string {
  return text
    .replaceAll(runId, 'RUN')
    .replaceAll(/session-\d+-[\da-f-]{36}/gu, 'SESSION')
    .replaceAll(/"(observedAt|lastActivityAt|lastHeartbeatAt)":[\d.]+/gu, '"$1":0')
    .replaceAll(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/gu, 'TIME')
    .replaceAll(/"(timestamp|duration|cursor|sequence|emittedAtMs|at)":\s*"?-?[\d.]+"?/gu, '"$1":0')
    .replaceAll(/"id":"[\w.:-]*"/gu, '"id":"ID"');
}

/** Every way `key` can read run `runId`, with the run's own particulars taken out. */
async function everything(opened: OpenedBureau, runId: string, key: string) {
  const answers: Record<string, string> = {};
  for (const method of Object.keys(SURFACES) as (keyof typeof SURFACES)[]) {
    // A list names every run, so it is read for what it says of this one.
    const body = await answer(opened, method, runId, key);
    const result = body.result as { tasks?: { id: string }[]; notifications?: unknown[] };
    const own =
      method === 'bureau.tasks.list' && result?.tasks !== undefined
        ? result.tasks.filter((task) => task.id === runId)
        : method === 'bureau.notifications.list' && result?.notifications !== undefined
          ? result.notifications.filter((entry) => JSON.stringify(entry).includes(runId))
          : body;
    answers[method] = withoutParticulars(JSON.stringify(own), runId);
  }
  answers['bureau.tasks.events'] = withoutParticulars(await stream(opened, runId, key), runId);
  return answers;
}

describe('why a host refused a run', () => {
  it('is answered by tasks.get and tasks.explain to a caller who may be told, and by nothing else', async () => {
    const { opened, told, run } = await open();
    const runId = await run();
    told.subjects = new Set(['alice', 'tasks-reader']);

    for (const key of ['alice-key', 'tasks-reader-key']) {
      const got = await answer(opened, 'bureau.tasks.get', runId, key);
      expect(got.result).toMatchObject({ status: 'failed', refusal: CODE });
      const explained = await answer(opened, 'bureau.tasks.explain', runId, key);
      expect(explained.result).toMatchObject({
        refusal: CODE,
        summary: expect.stringContaining(SENTENCE),
      });
      for (const [method, text] of Object.entries(await everything(opened, runId, key))) {
        if (TELLING.has(method)) continue;
        expect(text, `${key} ${method}`).not.toContain(CODE);
        expect(text, `${key} ${method}`).not.toContain(SENTENCE);
      }
    }
  });

  it('reads to everyone else as a run with no reason stored', async () => {
    const { opened, told, run } = await open();
    const refused = await run();
    const plain = await run({ refuse: false });
    // Nobody may be told: the owner who lost access, a reader of every owner's runs, a stranger.
    for (const key of ['alice-key', 'tasks-reader-key', 'bob-key', 'nobody']) {
      const answers = await everything(opened, refused, key);
      expect(answers, key).toEqual(await everything(opened, plain, key));
      expect(JSON.stringify(answers), key).not.toContain(CODE);
      expect(JSON.stringify(answers), key).not.toContain(SENTENCE);
    }
    // Nor when the host cannot say who may be told.
    told.subjects = new Set(['alice']);
    told.broken = true;
    expect(await everything(opened, refused, 'alice-key')).toEqual(
      await everything(opened, plain, 'alice-key'),
    );
  });

  it('is decided when it is read, so someone who loses access stops seeing it', async () => {
    const { opened, told, run } = await open();
    const runId = await run();
    const read = async () => {
      const body = await answer(opened, 'bureau.tasks.get', runId, 'alice-key');
      return body.result as object;
    };

    expect(await read()).not.toHaveProperty('refusal');
    told.subjects = new Set(['alice']);
    expect(await read()).toHaveProperty('refusal', CODE);
    told.subjects = new Set();
    expect(await read()).not.toHaveProperty('refusal');
  });

  it('is in no view the Bureau hands to events, hooks, plugins or agents', async () => {
    const { opened, run } = await open();
    const runId = await run();

    expect(await opened.bureau.tasks.get(runId)).not.toHaveProperty('refusal');
    const listed = await opened.bureau.tasks.list({ principal: OWNER.alice, limit: 10 });
    expect(JSON.stringify(listed)).not.toContain(CODE);
    expect(JSON.stringify(await opened.bureau.internals.taskRegistry.get(runId))).not.toContain(
      CODE,
    );
  });

  it('is kept only by a run that failed', async () => {
    const { run, recordOf } = await open();
    const failed = await run();
    const served = await run({ fail: false });

    const kept = await recordOf(failed);
    const dropped = await recordOf(served);
    expect(kept.value).toHaveProperty('refusal', CODE);
    expect(dropped.value).not.toHaveProperty('refusal');
  });

  it('reads a record from before the reason as before, and a damaged one as no reason', async () => {
    const { opened, told, run, records, recordOf } = await open();
    told.subjects = new Set(['alice']);
    const runId = await run();
    const { key, value } = await recordOf(runId);
    const { refusal: _stored, ...older } = value;

    for (const stored of [
      older,
      ...[42, '', 'a-later-code', ['plan'], null].map((refusal) => ({
        ...older,
        refusal,
      })),
    ]) {
      await records.set(key, JSON.stringify(stored));
      const got = await answer(opened, 'bureau.tasks.get', runId, 'alice-key');
      expect(got.result, JSON.stringify(stored)).toMatchObject({ status: 'failed' });
      expect(got.result).not.toHaveProperty('refusal');
      const explained = await answer(opened, 'bureau.tasks.explain', runId, 'alice-key');
      expect(explained.error).toBeUndefined();
      expect(explained.result).not.toHaveProperty('refusal');
    }
    expect(runRefusalOf(CODE)).toBe(CODE);
  });
});
