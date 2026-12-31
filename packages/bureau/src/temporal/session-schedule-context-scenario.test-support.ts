/**
 * COR-3185: repeating schedules on a local Temporal server, whose visibility lists them. A
 * schedule that names an existing context continues it with each run; one that continues a chat
 * makes it with its first run and continues it after; a Bureau lists its own schedules and no
 * other Bureau's; and every controller's history replays on the current Workflow code.
 */
import assert from 'node:assert/strict';

import { createBureau, type Bureau } from '@lostgradient/bureau';
import {
  createTemporalBureauExecution,
  createTemporalSessionActivities,
  temporalScheduleRecorder,
} from '@lostgradient/bureau/temporal';
import { AgentScheduledEvent } from '@lostgradient/operative';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { DefaultLogger, Runtime, Worker } from '@temporalio/worker';

const workflowsPath = process.argv[2];
assert(workflowsPath);
Runtime.install({ logger: new DefaultLogger('ERROR') });
const environment = await TestWorkflowEnvironment.createLocal();
const taskQueue = 'corvidae-bureau-schedule-contexts';
const principal = 'operator';
const began = performance.now();
const note = (text: string) => {
  process.stderr.write(`[+${((performance.now() - began) / 1000).toFixed(1)}s] ${text}\n`);
};

const execution = createTemporalBureauExecution({
  client: environment.client,
  taskQueue,
  resolveAgent: (name) =>
    name === 'chatter' ? { revision: 'chatter-r1', maximumSteps: 1 } : undefined,
});

/** The session a Run's memo names, and whether it continues a context's incarnation. */
async function sessionOf(runId: string) {
  const [workflowId, executionRunId] = runId.split('@');
  assert(workflowId !== undefined && executionRunId !== undefined);
  const handle = environment.client.workflow.getHandle(workflowId, executionRunId);
  await waitUntil(
    async () => {
      const description = await handle.describe();
      return description.status.name === 'COMPLETED';
    },
    { message: `Run ${runId} to complete` },
  );
  const description = await handle.describe();
  const identity = description.memo?.['bureauAgentSession'] as
    { sessionId?: string; recurringScheduleId?: string; incarnation?: string } | undefined;
  assert(identity !== undefined);
  return identity;
}

async function startedNow(bureau: Bureau, scheduleId: string) {
  const started = await bureau.schedules.runNow(scheduleId);
  assert(started?.outcome === 'started', JSON.stringify(started));
  return started.workflowId;
}

try {
  const worker = await Worker.create({
    taskQueue,
    connection: environment.nativeConnection,
    workflowsPath,
    activities: createTemporalSessionActivities({
      resolveAgent: (request) =>
        request.agentName === 'chatter'
          ? { generate: async () => ({ content: 'Noted.', toolCalls: [] }) }
          : undefined,
      schedules: { record: temporalScheduleRecorder(execution) },
    }),
  });
  const histories = await worker.runUntil(async () => {
    const bureau = await createBureau({ id: 'corvidae-schedule-contexts', execution });
    const other = await createBureau({ id: 'corvidae-other-schedules', execution });
    /** The session each `schedule.created` named, by schedule. */
    const announced = new Map<string, string | undefined>();
    bureau.addEventListener(AgentScheduledEvent.type, (event) => {
      announced.set(event.scheduleId, event.sessionId);
    });
    try {
      // A context the operator made, which a schedule then continues with each run.
      const first = await bureau.execution.start({
        agentName: 'chatter',
        input: 'Remember this.',
        principal,
        commandId: 'first',
      });
      assert(first.status === 'admitted');
      const contextId = first.reference.session.id;
      await sessionOf(first.reference.run.id);
      const continuing = await bureau.schedules.create({
        agentName: 'chatter',
        input: 'Go on.',
        spec: '0 9 * * *',
        timeZone: 'UTC',
        sessionId: contextId,
        principal,
      });
      assert(continuing !== undefined);
      assert.equal(await bureau.schedules.continuesChat(continuing.id), true);
      for (const _run of [1, 2]) {
        const identity = await sessionOf(await startedNow(bureau, continuing.id));
        assert.equal(identity.sessionId, contextId);
        assert.equal(identity.recurringScheduleId, continuing.id);
        assert(identity.incarnation !== undefined);
      }
      const context = await bureau.contexts.get(contextId);
      assert(context !== null && context !== undefined);
      note('a schedule continues the context it names');

      // A schedule that continues a chat makes it with its first run.
      const chatting = await bureau.schedules.create({
        agentName: 'chatter',
        input: 'Keep talking.',
        spec: '0 9 * * *',
        timeZone: 'UTC',
        continueChat: true,
        principal,
      });
      assert(chatting !== undefined);
      // As on Weft, `schedule.created` names the chat's session, which its first run makes.
      const named = announced.get(chatting.id);
      assert(named !== undefined);
      const made = await sessionOf(await startedNow(bureau, chatting.id));
      assert.equal(made.sessionId, named);
      assert(made.incarnation === undefined);
      const after = await sessionOf(await startedNow(bureau, chatting.id));
      assert.equal(after.sessionId, made.sessionId);
      assert(after.incarnation !== undefined);
      note('a chat the first run made is continued by the next');

      // A schedule that names another owner's context is refused as a missing one.
      await assert.rejects(
        bureau.schedules.create({
          agentName: 'chatter',
          input: 'Not yours.',
          spec: '0 9 * * *',
          sessionId: contextId,
          principal: 'intruder',
        }),
        /Session "[^"]+" not found/,
      );

      // Each Bureau lists its own schedules, from visibility, and reads no other Bureau's.
      const own = new Set([continuing.id, chatting.id]);
      await waitUntil(
        async () => {
          const listed = await bureau.schedules.list();
          return listed?.items.filter(({ id }) => own.has(id)).length === own.size;
        },
        { message: 'both schedules to be listed' },
      );
      const listed = await bureau.schedules.list({ limit: 1 });
      assert.equal(listed?.total, 2);
      assert.equal(listed?.items.length, 1);
      const othersListed = await other.schedules.list();
      assert.deepEqual(othersListed?.items, []);
      assert.equal(await other.schedules.get(continuing.id), null);
      assert.equal(await other.ownerOf({ kind: 'schedule', id: continuing.id }), undefined);
      assert.equal(await bureau.ownerOf({ kind: 'schedule', id: continuing.id }), principal);
      note('each Bureau lists its own schedules');

      const recorded = [];
      for (const scheduleId of own) {
        recorded.push({
          workflowId: scheduleId,
          history: await environment.client.workflow.getHandle(scheduleId).fetchHistory(),
        });
      }
      return recorded;
    } finally {
      await bureau.dispose();
      await other.dispose();
    }
  });
  const replayed = [];
  for await (const result of Worker.runReplayHistories({ workflowsPath }, histories)) {
    replayed.push(result);
  }
  assert.equal(replayed.length, histories.length);
  assert.deepEqual(
    replayed.filter((result) => result.error !== undefined),
    [],
  );
  process.stdout.write('Bureau Temporal schedule contexts verified.\n');
} finally {
  note('stopping the Temporal server');
  await environment.teardown();
}
