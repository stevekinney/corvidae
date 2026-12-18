/**
 * A2A is Weft's alone (COR-3188): on a Bureau whose execution engine holds contexts of its own, an
 * A2A message naming one of them is answered as it was before `bureau.tasks.start` could continue
 * such a context: Weft starts the task under that context ID, as it starts one under any ID it
 * does not hold, and no Run starts on the engine. A read or cancel naming one of the engine's
 * Runs is answered as for a task Weft does not hold.
 */
import { describe, expect, it } from 'bun:test';

import { type SessionState, sessionStateQuery } from '../temporal/contract.ts';
import { createTemporalBureauExecution } from '../temporal/driver.ts';
import { createFakeTemporal } from '../temporal/fake-temporal.test-support.ts';
import { message, PUBLIC_URL, send } from './a2a-mount.test-support.ts';
import { answering, openBureau, OWNER } from './management/management-fixtures.test-support.ts';

const REPLY = 'Answered on Weft.';

async function withEngineContext(
  body: (
    opened: Awaited<ReturnType<typeof openBureau>>,
    temporal: ReturnType<typeof createFakeTemporal>,
    contextId: string,
    runId: string,
  ) => Promise<void>,
): Promise<void> {
  const temporal = createFakeTemporal();
  const opened = await openBureau({
    generate: answering(REPLY),
    a2aAgents: ['default'],
    handlerOptions: { publicUrl: PUBLIC_URL },
    bureauOptions: {
      execution: createTemporalBureauExecution({
        client: temporal.client,
        taskQueue: 'queue',
        resolveAgent: (name) =>
          name === 'default' ? { revision: 'default-r1', maximumSteps: 1 } : undefined,
      }),
    },
  });
  try {
    const started = await opened.bureau.execution.start({
      principal: OWNER.alice,
      agentName: 'default',
      commandId: 'first',
      input: 'first',
    });
    if (started.status !== 'admitted') throw new Error(`The engine answered ${started.status}.`);
    const runId = started.reference.run.id;
    const idle = (): SessionState => ({ review: undefined, result: undefined, verdict: undefined });
    temporal.executions.get(runId.split('@')[0] ?? '')?.queries.set(sessionStateQuery, idle);
    await body(opened, temporal, started.reference.session.id, runId);
  } finally {
    await opened.dispose();
  }
}

describe('an A2A message on a context the execution engine holds', () => {
  it('starts its task on Weft, as for a context Weft does not hold, and no Run', async () => {
    await withEngineContext(async (opened, temporal, contextId) => {
      expect(opened.bureau.execution.contexts?.owns(contextId)).toBe(true);
      const runs = temporal.executions.size;
      // Answered at once, so a task the engine took is answered and not waited on.
      const held = await send(opened, 'default', {
        message: message('Again.', { contextId }),
        configuration: { returnImmediately: true },
      });
      expect(temporal.executions.size).toBe(runs);
      const unknownId = 'context-weft-does-not-hold';
      const unknown = await send(opened, 'default', {
        message: message('Again.', { contextId: unknownId }),
        configuration: { returnImmediately: true },
      });
      for (const [answer, id] of [
        [held, contextId],
        [unknown, unknownId],
      ] as const) {
        expect(answer.body.error).toBeUndefined();
        expect(answer.body.result?.task?.contextId).toBe(id);
        // A Weft run, never one of the engine's Runs.
        expect(String(answer.body.result?.task?.id)).toStartWith('run-');
      }
      expect(await opened.bureau.tasks.get(held.body.result.task.id)).toMatchObject({
        contextId,
        agentName: 'default',
      });
    });
  });

  it('answers a read or cancel of a Run the engine holds as a task it does not hold', async () => {
    await withEngineContext(async (opened, temporal, _contextId, runId) => {
      expect(await opened.bureau.tasks.get(runId)).toBeDefined();
      const unknownId = `${runId.split('@')[0]}@00000000-0000-0000-0000-000000000000`;
      /** What A2A answers `method` for the task `id`, with `id` and the message's ID masked. */
      const answer = async (method: string, params: (id: string) => unknown, id: string) => {
        const response = await opened.handler(
          new Request('http://localhost/a2a/default', {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'A2A-Version': '1.0',
              'X-API-Key': 'alice-key',
            },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: params(id) }),
          }),
        );
        const text = await response.text();
        return `${response.status} ${text.replaceAll(id, '<id>').replaceAll(/"m-\d+"/g, '"<m>"')}`;
      };
      const reads: [string, (id: string) => unknown][] = [
        ['GetTask', (id) => ({ id })],
        ['CancelTask', (id) => ({ id })],
        ['SubscribeToTask', (id) => ({ id })],
        ['SendMessage', (taskId) => ({ message: message('Again.', { taskId }) })],
        [
          'CreateTaskPushNotificationConfig',
          (taskId) => ({ taskId, url: 'https://example.test/hook' }),
        ],
      ];
      for (const [method, params] of reads) {
        const held = await answer(method, params, runId);
        expect(held).toBe(await answer(method, params, unknownId));
        expect(held).not.toContain('"result"');
      }
      expect(temporal.canceled).toEqual([]);
    });
  });

  it('streams a message to its end on Weft, and starts no Run', async () => {
    await withEngineContext(async (opened, temporal, contextId) => {
      const runs = temporal.executions.size;
      const response = await opened.handler(
        new Request('http://localhost/a2a/default', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'A2A-Version': '1.0',
            'X-API-Key': 'alice-key',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'SendStreamingMessage',
            params: { message: message('Again.', { contextId }) },
          }),
        }),
      );
      // Before the body is read: a stream over a Run the engine took would never end.
      expect(temporal.executions.size).toBe(runs);
      const streamed = await response.text();
      expect(streamed).toContain(REPLY);
      expect(streamed).toContain('TASK_STATE_COMPLETED');
    });
  });
});
