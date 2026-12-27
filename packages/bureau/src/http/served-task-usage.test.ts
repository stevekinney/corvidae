/**
 * COR-3643 — who is told that a run billed a plan. One run bills a plan and an API key; the holder
 * reads both, and a caller the handler withholds any model from reads `unknown` for the plan, at every
 * answer that serves a task and on `RUN_FINISHED` from the stream of the Bureau that holds the run and
 * from a peer's.
 */
import { EventType } from '@ag-ui/core';
import { MCP_LEGACY_PROTOCOL_VERSION } from '@lostgradient/weft';
import { afterEach, describe, expect, it, spyOn } from 'bun:test';

import { TASK_RECORD_KEY_PREFIX } from '../task-registry.ts';
import { savesSessionAs, textOf } from '../test/session-input-fixtures.ts';
import { call, message, sendForTask, withA2A } from './a2a-mount.test-support.ts';
import {
  AGENT,
  as,
  attachRunRequest,
  authentication,
  type Harness,
  type HarnessOptions,
  openHarness,
  runAgentInput,
  startRequest,
} from './ag-ui-fixtures.test-support.ts';
import { bureauMetadata, FrameReader, type ReceivedFrame } from './ag-ui-stream.test-support.ts';
import { ownerOfPrincipal } from './owner-predicate.ts';
import { mayReadPlanBilling, servedTaskUsage } from './served-task-usage.ts';

/** Alice holds the plan. `operator-key` may read and cancel any task, and holds no plan. */
const HOLDER = 'alice-key';
const OTHER = 'operator-key';
const OTHER_OWNER = 'api-key:operator';

const step = (billing: 'plan' | 'api-key', content: string) => ({
  kind: 'respond' as const,
  response: {
    content,
    toolCalls: [],
    usage: { prompt: 5, completion: 7, total: 12, reportedCost: 0.25, billing },
  },
});

const closing: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0).toReversed()) await close();
});

/** Two processes over one store. `refused` holds the subjects a model is withheld from. */
async function open(script: HarnessOptions['script'], refused = new Set([OTHER_OWNER])) {
  // A peer that closes over a run it does not hold can lose a claim, which Weft warns of.
  const warning = spyOn(process, 'emitWarning').mockImplementation(() => undefined);
  closing.push(() => warning.mockRestore());
  const holder = await openHarness({
    script,
    storage: 'sqlite',
    seamStorage: true,
    authentication,
    durableOwnership: {
      ownership: 'workflow-lease',
      workflowClaimTtlMs: 30_000,
      workflowClaimRenewIntervalMs: 25,
    },
    hiddenModels: async (principal) =>
      refused.has(ownerOfPrincipal(principal) ?? '') ? () => true : undefined,
  });
  closing.push(() => holder.dispose());
  // A peer ends its stream on the saved session, and says nothing of a settlement not yet written,
  // so the save waits for the settlement here.
  const save = holder.seam!.holdWrite(savesSessionAs('completed'));
  void holder
    .seam!.awaitWriteCommitted((written) =>
      written.some(
        (operation) =>
          operation.key.startsWith(TASK_RECORD_KEY_PREFIX) &&
          textOf(operation).includes('"settled"'),
      ),
    )
    .then(save.release);
  const peer = await holder.peer([]);
  closing.push(() => peer.dispose());
  return { holder, peer, refused };
}

const billingOn = (frames: readonly ReceivedFrame[]): unknown => {
  const last = frames.at(-1)!.event as { type: string; usage?: { billing?: unknown }[] };
  expect(last.type).toBe(EventType.RUN_FINISHED);
  return last.usage?.[0]?.billing;
};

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

/** Starts a run as the holder of the plan, and reads its stream to the first frame. */
async function startAsHolder(harness: Harness) {
  const reader = new FrameReader(
    await harness.handler(startRequest(runAgentInput(), as(HOLDER), AGENT)),
  );
  const first = await reader.next();
  return { reader, runId: String(bureauMetadata(first!.event)['runId']) };
}

describe('who reads that a run billed a plan', () => {
  it('is the holder, and not a caller refused a model, at every answer that serves the task', async () => {
    const { holder } = await open([step('plan', 'Done.')]);
    const { reader, runId } = await startAsHolder(holder);
    expect(billingOn(await reader.rest())).toEqual(['plan']);

    for (const [key, billing] of [
      [HOLDER, ['plan']],
      [OTHER, ['unknown']],
    ] as const) {
      const list = await answer(holder, key, 'bureau.tasks.list', {});
      const get = await answer(holder, key, 'bureau.tasks.get', { taskId: runId });
      const inspect = await answer(holder, key, 'bureau.tasks.inspect', { taskId: runId });
      const cancel = await answer(holder, key, 'bureau.tasks.cancel', { taskId: runId });
      for (const [name, view] of [
        ['list', list['tasks'][0]],
        ['get', get],
        ['inspect', inspect['task']],
        ['cancel', cancel['task']],
      ] as const) {
        expect([name, view.usage.billing]).toEqual([name, billing]);
        // Only who is billed is hidden.
        expect(view.usage).toMatchObject({ promptTokens: 5, runtime: 'local' });
      }
    }
  });

  it.each(['the stream of the holder of the run', 'the stream of a peer'] as const)(
    'is the holder, and not a caller refused a model, on %s',
    async (stream) => {
      const { holder, peer } = await open([
        { kind: 'block', barrier: 'generating' },
        step('plan', 'Done.'),
      ]);
      const served = stream === 'the stream of a peer' ? peer : holder;
      const { reader, runId } = await startAsHolder(holder);
      await holder.generate.reached('generating');
      const attached = await Promise.all(
        [HOLDER, OTHER].map(
          async (key) => new FrameReader(await served.handler(attachRunRequest(runId, as(key)))),
        ),
      );
      for (const each of attached) await each.next();
      holder.generate.release('generating');

      const [mine, theirs] = await Promise.all(attached.map((each) => each.rest()));
      await reader.rest();
      expect(billingOn(mine!)).toEqual(['plan']);
      expect(billingOn(theirs!)).toEqual(['unknown']);
    },
  );

  it.each(['the holder of the run', 'a peer'] as const)(
    'is judged as the last frame is built, so a grant that ends mid-run ends on the stream of %s',
    async (which) => {
      const { holder, peer, refused } = await open(
        [{ kind: 'block', barrier: 'generating' }, step('plan', 'Done.')],
        new Set<string>(),
      );
      const { reader, runId } = await startAsHolder(holder);
      await holder.generate.reached('generating');
      const attached = new FrameReader(
        await (which === 'a peer' ? peer : holder).handler(attachRunRequest(runId, as(OTHER))),
      );
      await attached.next();

      refused.add(OTHER_OWNER);
      holder.generate.release('generating');

      expect(billingOn(await attached.rest())).toEqual(['unknown']);
      await reader.rest();
      const task = await answer(holder, OTHER, 'bureau.tasks.get', { taskId: runId });
      expect(task['usage'].billing).toEqual(['unknown']);
    },
  );

  it('is nobody when the check fails, and the run still ends on the stream', async () => {
    let readable = true;
    const holder = await openHarness({
      script: [{ kind: 'block', barrier: 'generating' }, step('plan', 'Done.')],
      hiddenModels: async () => {
        if (!readable) throw new Error('The connections could not be read.');
        return undefined;
      },
    });
    closing.push(() => holder.dispose());
    const { reader } = await startAsHolder(holder);
    await holder.generate.reached('generating');
    readable = false;
    holder.generate.release('generating');
    expect(billingOn(await reader.rest())).toEqual(['unknown']);
  });
});

it('is not said over A2A, and over MCP only to who may read the plan', async () => {
  const planned = async () => step('plan', 'Done.').response;
  let refused = false;
  await withA2A(
    { asker: planned },
    async (opened) => {
      const task = await sendForTask(opened, 'asker', {
        message: message('Go.'),
        configuration: { returnImmediately: false },
      });
      const viaMcp = async () => {
        const response = await opened.handler(
          new Request('http://localhost/mcp', {
            method: 'POST',
            headers: {
              accept: 'application/json, text/event-stream',
              'content-type': 'application/json',
              'mcp-protocol-version': MCP_LEGACY_PROTOCOL_VERSION,
              ...as(HOLDER),
            },
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: 1,
              method: 'tools/call',
              params: { name: 'bureau.tasks.get', arguments: { taskId: task.id } },
            }),
          }),
        );
        const text = await response.text();
        const data = text.split('\n').find((line) => line.startsWith('data: '));
        const { result } = JSON.parse(data?.slice(6) ?? text) as {
          result: { structuredContent: any };
        };
        return result.structuredContent.usage.billing;
      };
      expect(await viaMcp()).toEqual(['plan']);
      refused = true;
      expect(await viaMcp()).toEqual(['unknown']);

      for (const [method, params] of [
        ['GetTask', { id: task.id }],
        ['ListTasks', {}],
      ] as const) {
        const { body } = await call(opened, 'asker', method, params);
        const said = JSON.stringify(body.result);
        expect(said).toContain(task.id);
        expect(said).not.toContain('billing');
      }
    },
    {
      handlerOptions: { hiddenModels: async () => (refused ? () => true : undefined), mcp: {} },
    },
  );
});

it('a hidden plan joins an unknown source rather than repeating it', async () => {
  const usage = { promptTokens: 1, completionTokens: 1, totalTokens: 2, costUsd: null };
  const read = async (billing: ('api-key' | 'plan' | 'unknown')[]) => {
    const served = await servedTaskUsage({ ...usage, billing }, async () => false);
    return served.billing;
  };
  expect(await read(['api-key', 'plan', 'unknown'])).toEqual(['api-key', 'unknown']);
  expect(await read(['plan'])).toEqual(['unknown']);
  expect(await read(['api-key'])).toEqual(['api-key']);
  expect(await servedTaskUsage(usage, async () => false)).toEqual(usage);
  expect(await mayReadPlanBilling({ hiddenModels: async () => undefined }, {} as never)).toBe(true);
});
