/**
 * COR-3671 — what a caller is told of the paired Worker a run uses. The host's `describeRunWorker`
 * names it to Alice alone. Every answer that serves the task, and each stream of its failure, asks
 * for the caller it answers, on the Bureau that holds the run and on a peer.
 */
import { EventType } from '@ag-ui/core';
import { afterEach, describe, expect, it, spyOn } from 'bun:test';

import type { RunWorker } from '../run-worker.ts';
import { describedFailure, runWorkerOf } from '../run-worker.ts';
import {
  AGENT,
  as,
  attachRunRequest,
  authentication,
  type Harness,
  openHarness,
  runAgentInput,
  startRequest,
} from './ag-ui-fixtures.test-support.ts';
import { bureauMetadata, FrameReader } from './ag-ui-stream.test-support.ts';
import { ownerOfPrincipal } from './owner-predicate.ts';

const ALICE = 'alice-key';
/** `operator-key` may read any task. */
const OTHER = 'operator-key';
const STORED = 'The Worker refused this.';
const SHOWN = 'Studio desktop refused this.';
const WAITING = { reason: 'worker-offline', message: 'Waiting.' } as const;
const WORKER: RunWorker = {
  installationId: 'the-installation',
  connection: 'openai',
  billing: 'api-key',
  reason: 'worker-refused',
};
const NAMED = {
  installationId: 'the-installation',
  connection: 'openai',
  billing: 'api-key',
  label: 'Studio desktop',
} as const;

const closing: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0).toReversed()) await close();
});

/** Two processes over one store, whose every run is on {@link WORKER} and fails once let go. */
async function open(reading: { fails: boolean } = { fails: false }) {
  const warning = spyOn(process, 'emitWarning').mockImplementation(() => undefined);
  closing.push(() => warning.mockRestore());
  const holder = await openHarness({
    script: [
      { kind: 'block', barrier: 'generating' },
      { kind: 'fail', error: new Error(STORED) },
    ],
    storage: 'sqlite',
    authentication,
    durableOwnership: {
      ownership: 'workflow-lease',
      workflowClaimTtlMs: 30_000,
      workflowClaimRenewIntervalMs: 25,
    },
    describeRunWorker: async (principal, _runId, worker) => {
      if (reading.fails) throw new Error('The pairings could not be read.');
      if (worker === undefined || ownerOfPrincipal(principal) !== 'api-key:alice')
        return { waiting: WAITING };
      return {
        worker: NAMED,
        waiting: WAITING,
        failure: { stored: STORED, shown: SHOWN },
      };
    },
  });
  closing.push(() => holder.dispose());
  const peer = await holder.peer([]);
  closing.push(() => peer.dispose());
  const reader = new FrameReader(
    await holder.handler(startRequest(runAgentInput(), as(ALICE), AGENT)),
  );
  const first = await reader.next();
  const runId = String(bureauMetadata(first!.event)['runId']);
  await holder.generate.reached('generating');
  await holder.bureau.recordRunWorker(runId, WORKER);
  return { holder, peer, reader, runId };
}

async function answer(harness: Harness, key: string, method: string, params: object) {
  const response = await harness.handler(
    new Request('http://localhost/jsonrpc', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...as(key) },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    }),
  );
  const body = (await response.json()) as { result?: Record<string, any>; error?: unknown };
  expect(body.error).toBeUndefined();
  return body.result!;
}

/** Every answer that serves the task, as the holder of `key` reads it. */
async function served(harness: Harness, key: string, taskId: string) {
  const list = await answer(harness, key, 'bureau.tasks.list', {});
  const inspect = await answer(harness, key, 'bureau.tasks.inspect', { taskId });
  return {
    get: await answer(harness, key, 'bureau.tasks.get', { taskId }),
    list: list['tasks'][0],
    inspect: inspect['task'],
  };
}

describe('the paired Worker of a run', () => {
  it('is named to whom the host names it, and the run waits only while it works', async () => {
    const { holder, reader, runId } = await open();
    for (const [name, view] of Object.entries(await served(holder, ALICE, runId)))
      expect([name, view.worker, view.waiting]).toEqual([name, NAMED, WAITING]);
    for (const [name, view] of Object.entries(await served(holder, OTHER, runId)))
      expect([name, view.worker, view.waiting]).toEqual([name, undefined, WAITING]);

    holder.generate.release('generating');
    await reader.rest();
    const settled = await holder.bureau.tasks.wait(runId);
    expect(settled?.status).toBeDefined();
    for (const [key, text, worker] of [
      [ALICE, SHOWN, NAMED],
      [OTHER, STORED, undefined],
    ] as const)
      for (const [name, view] of Object.entries(await served(holder, key, runId))) {
        expect([name, view.status, view.worker]).toEqual([name, 'failed', worker]);
        expect(view.statusMessage, name).toContain(text);
        expect(view, name).not.toHaveProperty('waiting');
      }
  });

  it.each(['the holder of the run', 'a peer'] as const)(
    'is in the failure on the stream of %s only for whom the host names it to',
    async (which) => {
      const { holder, peer, reader, runId } = await open();
      const at = which === 'a peer' ? peer : holder;
      const attached = await Promise.all(
        [ALICE, OTHER].map(
          async (key) => new FrameReader(await at.handler(attachRunRequest(runId, as(key)))),
        ),
      );
      for (const each of attached) await each.next();
      holder.generate.release('generating');
      const ends = await Promise.all(attached.map((each) => each.rest()));
      await reader.rest();
      expect(ends.map((frames) => frames.at(-1)!.event)).toMatchObject([
        { type: EventType.RUN_ERROR, message: SHOWN },
        { type: EventType.RUN_ERROR, message: STORED },
      ]);
    },
  );

  it('is told to nobody when the host can’t say, and the run still ends on the stream', async () => {
    const reading = { fails: false };
    const { holder, reader, runId } = await open(reading);
    reading.fails = true;
    holder.generate.release('generating');
    const frames = await reader.rest();
    expect(frames.at(-1)!.event).toMatchObject({ type: EventType.RUN_ERROR, message: STORED });
    const task = await answer(holder, ALICE, 'bureau.tasks.get', { taskId: runId });
    expect(task['statusMessage']).toContain(STORED);
    expect(task).not.toHaveProperty('worker');
    expect(task).not.toHaveProperty('waiting');
  });
});

it('a stored Worker is read only when every part of it is what it should be', () => {
  expect(runWorkerOf(WORKER)).toEqual(WORKER);
  // A later host may have added something, which is not this build's to pass on.
  expect(runWorkerOf({ ...WORKER, name: 'Studio desktop' })).toEqual(WORKER);
  for (const damaged of [
    undefined,
    null,
    'a Worker',
    { ...WORKER, installationId: 1 },
    { ...WORKER, billing: 'free' },
    { ...WORKER, reason: {} },
  ])
    expect(runWorkerOf(damaged)).toBeUndefined();
});

describe('the text of a failure', () => {
  const failure = { stored: STORED, shown: SHOWN };
  it('is replaced where it is the message, or a cause’s, and nowhere else', () => {
    expect(describedFailure(STORED, { failure })).toBe(SHOWN);
    // `runs/:run` shows the message of the innermost cause.
    const error = (message: string) => ({
      name: 'AgentRunError',
      message,
      code: 'UNKNOWN',
      cause: { name: 'Error', message, cause: { message: 'Something else.' } },
    });
    expect(JSON.parse(describedFailure(JSON.stringify(error(STORED)), { failure }))).toEqual(
      error(SHOWN),
    );
    for (const other of [
      'Something else.',
      JSON.stringify({ message: `It said: ${STORED}` }),
      JSON.stringify([STORED]),
      `{"message":"${STORED}`,
    ])
      expect(describedFailure(other, { failure })).toBe(other);
    expect(describedFailure(null, { failure })).toBeNull();
    expect(describedFailure(STORED, {})).toBe(STORED);
  });

  it('still fits in a task’s message when the other one is longer', () => {
    const stored = JSON.stringify({ message: STORED, cause: 'x'.repeat(900) });
    const shown = describedFailure(stored, { failure: { stored: STORED, shown: 'y'.repeat(200) } });
    expect(shown).toBe('y'.repeat(200));
  });
});
