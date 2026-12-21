import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { generateEncryptionKey } from '@lostgradient/cryptography';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { afterEach, describe, expect, it } from 'bun:test';
import { WorkflowExecutionAlreadyStartedError } from '@temporalio/client';

import { agentFileDirectory } from '../../sources/agent-file-directory.ts';
import {
  type AgentFileOperations,
  nodeAgentFileOperations,
} from '../../sources/agent-file-operations.ts';
import { workflowFileDirectory } from '../../sources/workflow-file-directory.ts';
import { createSqliteStorageFixture } from '../../test/storage-fixtures.ts';
import { KNOWN_MODEL, lookupTool } from '../../testing/agent-file-fixtures.test-support.ts';
import { workflowFileText } from '../../testing/workflow-file-fixtures.test-support.ts';
import { createTemporalBureauExecution } from '../../temporal/driver.ts';
import { createFakeTemporal } from '../../temporal/fake-temporal.test-support.ts';
import {
  type ScheduleCommand,
  type ScheduleControllerStart,
  type ScheduleRecord,
  scheduleCommandUpdate,
  scheduleRecordMemoKey,
} from '../../temporal/schedule-contract.ts';
import { advanceSchedule } from '../../temporal/schedule-record.ts';

import {
  callAs,
  disposeServed,
  seed,
  serve,
  serveWithExclusiveRename,
} from './agent-definitions-fixtures.test-support.ts';

afterEach(disposeServed);

describe('bureau.agents.definitions.rename', () => {
  it('fences a missing controller before completing a rename after restart', async () => {
    const root = await mkdtemp(join(tmpdir(), 'bureau-engine-missing-start-'));
    const directory = join(root, 'agents');
    await mkdir(directory, { recursive: true });
    const storage = createSqliteStorageFixture({ path: join(root, 'bureau.sqlite') });
    let scheduleId = '';
    const temporal = createFakeTemporal({
      beforeStart: (type, id) => {
        if (type === 'bureauScheduleController' && scheduleId === '') {
          scheduleId = id;
          throw new Error('start response unavailable');
        }
      },
    });
    const execution = createTemporalBureauExecution({
      client: temporal.client,
      taskQueue: 'queue',
      resolveAgent: () => ({ revision: 'r1', maximumSteps: 1 }),
    });
    const open = async (store: typeof storage.storage) =>
      serveWithExclusiveRename({
        directory,
        overrides: { storage: store, durableOwnership: { ownership: 'none' }, execution },
      });
    try {
      const first = await open(storage.storage);
      await seed(first);
      expect(
        await rejectionOf(
          first.bureau.schedules.create({
            agentName: 'researcher',
            input: 'Report',
            spec: '1h',
          }),
        ),
      ).toMatchObject({ message: 'start response unavailable' });
      expect(temporal.executions.has(scheduleId)).toBe(false);
      await first.dispose();
      const second = await open(await storage.reopen());
      const renamed = await callAs(second.local, 'bureau.agents.definitions.rename', {
        id: 'researcher',
        to: 'investigator',
        expectedHash: second.hashOf('researcher'),
      });
      expect(renamed.error).toBeUndefined();
      expect(temporal.executions.get(scheduleId)?.type).toBe('bureauScheduleRefusal');
      expect(
        await rejectionOf(
          temporal.workflow.start('bureauScheduleController', {
            workflowId: scheduleId,
            args: [],
          }),
        ),
      ).toBeInstanceOf(WorkflowExecutionAlreadyStartedError);
    } finally {
      await disposeServed();
      await storage.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });
  it('recovers an engine schedule whose successful start lost its answer', async () => {
    const root = await mkdtemp(join(tmpdir(), 'bureau-engine-start-recovery-'));
    const directory = join(root, 'agents');
    await mkdir(directory, { recursive: true });
    const storage = createSqliteStorageFixture({ path: join(root, 'bureau.sqlite') });
    let loseAnswer = true;
    const temporal = createFakeTemporal({
      afterStart: (type) => {
        if (type === 'bureauScheduleController' && loseAnswer) {
          loseAnswer = false;
          throw new Error('start response unavailable');
        }
      },
      beforeList: () => {
        throw new Error('visibility unavailable');
      },
      onUpdate: (execution, name, args) => {
        if (name !== scheduleCommandUpdate) throw new Error('unexpected update');
        const { identity } = execution.args[0] as ScheduleControllerStart;
        const record = execution.memo[scheduleRecordMemoKey] as ScheduleRecord;
        const advanced = advanceSchedule({
          identity,
          record,
          now: Date.now(),
          step: { kind: 'command', command: args[0] as ScheduleCommand },
        });
        execution.memo[scheduleRecordMemoKey] = advanced.record;
        return advanced.outcome;
      },
    });
    const execution = createTemporalBureauExecution({
      client: temporal.client,
      taskQueue: 'queue',
      resolveAgent: () => ({ revision: 'r1', maximumSteps: 1 }),
    });
    const open = async (store: typeof storage.storage) =>
      serveWithExclusiveRename({
        directory,
        overrides: { storage: store, durableOwnership: { ownership: 'none' }, execution },
      });
    try {
      const first = await open(storage.storage);
      await seed(first);
      const failure = await rejectionOf(
        first.bureau.schedules.create({ agentName: 'researcher', input: 'Report', spec: '1h' }),
      );
      expect(failure).toMatchObject({ message: 'start response unavailable' });
      const controller = [...temporal.executions.values()].find(
        (item) => item.type === 'bureauScheduleController',
      );
      expect(controller).toBeDefined();
      const blocked = await callAs(first.local, 'bureau.agents.definitions.rename', {
        id: 'researcher',
        to: 'investigator',
        expectedHash: first.hashOf('researcher'),
      });
      expect(blocked.error).toBeDefined();
      await first.dispose();
      const second = await open(await storage.reopen());
      const renamed = await callAs(second.local, 'bureau.agents.definitions.rename', {
        id: 'researcher',
        to: 'investigator',
        expectedHash: second.hashOf('researcher'),
      });
      expect(renamed.error).toBeUndefined();
      expect(await second.bureau.schedules.agentName(controller!.workflowId)).toBe('investigator');
    } finally {
      await disposeServed();
      await storage.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });
  it('keeps the schedule admission when a controller start has an uncertain outcome', async () => {
    const temporal = createFakeTemporal({
      beforeStart: (type) => {
        if (type === 'bureauScheduleController') throw new Error('start response unavailable');
      },
    });
    const execution = createTemporalBureauExecution({
      client: temporal.client,
      taskQueue: 'queue',
      resolveAgent: () => ({ revision: 'r1', maximumSteps: 1 }),
    });
    const served = await serveWithExclusiveRename({ overrides: { execution } });
    await seed(served);
    const failure = await rejectionOf(
      served.bureau.schedules.create({ agentName: 'researcher', input: 'Report', spec: '1h' }),
    );
    expect(failure).toMatchObject({ message: 'start response unavailable' });
    const blocked = await callAs(served.local, 'bureau.agents.definitions.rename', {
      id: 'researcher',
      to: 'investigator',
      expectedHash: served.hashOf('researcher'),
    });
    expect(blocked.error).toBeDefined();
  });
  it('does not scan past an admitted engine schedule still starting', async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const temporal = createFakeTemporal({
      beforeStart: async (type) => {
        if (type === 'bureauScheduleController') {
          entered.resolve();
          await release.promise;
        }
      },
      onUpdate: (execution, name, args) => {
        if (name !== scheduleCommandUpdate) throw new Error('unexpected update');
        const { identity } = execution.args[0] as ScheduleControllerStart;
        const record = execution.memo[scheduleRecordMemoKey] as ScheduleRecord;
        const advanced = advanceSchedule({
          identity,
          record,
          now: Date.now(),
          step: { kind: 'command', command: args[0] as ScheduleCommand },
        });
        execution.memo[scheduleRecordMemoKey] = advanced.record;
        return advanced.outcome;
      },
    });
    const execution = createTemporalBureauExecution({
      client: temporal.client,
      taskQueue: 'queue',
      resolveAgent: () => ({ revision: 'r1', maximumSteps: 1 }),
    });
    const served = await serveWithExclusiveRename({ overrides: { execution } });
    await seed(served);
    try {
      const pending = served.bureau.schedules.create({
        agentName: 'researcher',
        input: 'Report',
        spec: '1h',
      });
      await entered.promise;
      const blocked = await callAs(served.local, 'bureau.agents.definitions.rename', {
        id: 'researcher',
        to: 'investigator',
        expectedHash: served.hashOf('researcher'),
      });
      expect(blocked.error).toBeDefined();
      release.resolve();
      const schedule = await pending;
      expect(schedule).toBeDefined();
      const renamed = await callAs(served.local, 'bureau.agents.definitions.rename', {
        id: 'researcher',
        to: 'investigator',
        expectedHash: served.hashOf('researcher'),
      });
      expect(renamed.error).toBeUndefined();
      expect(await served.bureau.schedules.agentName(schedule!.id)).toBe('investigator');
    } finally {
      release.resolve();
    }
  });
  it('refuses an old saved-agent schedule whose resolver finishes after cutover', async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const temporal = createFakeTemporal();
    const execution = createTemporalBureauExecution({
      client: temporal.client,
      taskQueue: 'queue',
      resolveAgent: async () => {
        entered.resolve();
        await release.promise;
        return { revision: 'r1', maximumSteps: 1 };
      },
    });
    const served = await serveWithExclusiveRename({ overrides: { execution } });
    await seed(served);
    const pending = rejectionOf(
      served.bureau.schedules.create({ agentName: 'researcher', input: 'Report', spec: '1h' }),
    );
    await entered.promise;
    const renamed = await callAs(served.local, 'bureau.agents.definitions.rename', {
      id: 'researcher',
      to: 'investigator',
      expectedHash: served.hashOf('researcher'),
    });
    expect(renamed.error).toBeUndefined();
    release.resolve();
    expect(await pending).toMatchObject({ name: 'UnknownScheduleAgentError' });
    expect(
      [...temporal.executions.values()].filter((item) => item.type === 'bureauScheduleController'),
    ).toEqual([]);
  });
  it('rewrites an engine schedule through its locator while visibility is unavailable', async () => {
    const temporal = createFakeTemporal({
      beforeList: () => {
        throw new Error('visibility is unavailable');
      },
      onUpdate: (execution, name, args) => {
        if (name !== scheduleCommandUpdate) throw new Error('unexpected update');
        const { identity } = execution.args[0] as ScheduleControllerStart;
        const record = execution.memo[scheduleRecordMemoKey] as ScheduleRecord;
        const advanced = advanceSchedule({
          identity,
          record,
          now: Date.now(),
          step: { kind: 'command', command: args[0] as ScheduleCommand },
        });
        execution.memo[scheduleRecordMemoKey] = advanced.record;
        return advanced.outcome;
      },
    });
    const execution = createTemporalBureauExecution({
      client: temporal.client,
      taskQueue: 'queue',
      resolveAgent: () => ({ revision: 'r1', maximumSteps: 1 }),
    });
    const served = await serveWithExclusiveRename({ overrides: { execution } });
    await seed(served);
    const schedule = await served.bureau.schedules.create({
      agentName: 'researcher',
      input: 'Report',
      spec: '1h',
      continueChat: true,
    });
    expect(schedule).toBeDefined();
    const stale = await rejectionOf(
      served.bureau.schedules.update(
        schedule!.id,
        { spec: '1h', agentName: 'investigator' },
        { expectedRevision: 0 },
      ),
    );
    expect(stale).toMatchObject({ name: 'ScheduleStaleRevisionError' });
    const renamed = await callAs(served.local, 'bureau.agents.definitions.rename', {
      id: 'researcher',
      to: 'investigator',
      expectedHash: served.hashOf('researcher'),
    });
    expect(renamed.error).toBeUndefined();
    expect(await served.bureau.schedules.agentName(schedule!.id)).toBe('investigator');
    const controller = temporal.executions.get(schedule!.id);
    const record = controller?.memo[scheduleRecordMemoKey] as ScheduleRecord;
    expect(record.schedule.input).toMatchObject({
      agentName: 'investigator',
      continueChat: true,
      renamedSessionAgentName: 'researcher',
    });
    await served.bureau.schedules.update(schedule!.id, { spec: '1h', input: 'Revised' });
    expect(
      (controller!.memo[scheduleRecordMemoKey] as ScheduleRecord).schedule.input
        .renamedSessionAgentName,
    ).toBe('researcher');
    const renamedAgain = await callAs(served.local, 'bureau.agents.definitions.rename', {
      id: 'investigator',
      to: 'analyst',
      expectedHash: served.hashOf('investigator'),
    });
    expect(renamedAgain.error).toBeUndefined();
    expect(
      (controller!.memo[scheduleRecordMemoKey] as ScheduleRecord).schedule.input,
    ).toMatchObject({
      agentName: 'analyst',
      renamedSessionAgentName: 'researcher',
    });
    await served.bureau.schedules.update(schedule!.id, { spec: '1h', continueChat: true });
    expect(
      (controller!.memo[scheduleRecordMemoKey] as ScheduleRecord).schedule.input
        .renamedSessionAgentName,
    ).toBeUndefined();
  });
  it('previews the authorized dependent rewrites without changing the saved agent', async () => {
    const served = await serveWithExclusiveRename();
    await seed(served);

    const impact = await callAs(served.local, 'bureau.agents.definitions.renameimpact', {
      id: 'researcher',
      to: 'investigator',
    });

    expect(impact).toMatchObject({ result: { rewrites: {}, blocked: [] } });
    const unchanged = await callAs(served.local, 'bureau.agents.definitions.get', {
      id: 'researcher',
    });
    expect(unchanged.result).toMatchObject({ id: 'researcher' });
  });

  it('blocks the preview and cutover when the host cannot recover exclusive admissions', async () => {
    const served = await serve();
    await seed(served);
    const id = 'researcher';
    const to = 'investigator';

    const preview = await callAs(served.local, 'bureau.agents.definitions.renameimpact', {
      id,
      to,
    });
    expect(preview.result).toMatchObject({ blocked: [{ code: 'rename-unavailable' }] });
    const rename = await callAs(served.local, 'bureau.agents.definitions.rename', {
      id,
      to,
      expectedHash: served.hashOf(id),
    });
    expect(rename.error).toMatchObject({
      data: {
        capability: 'saved-agent-rename',
        httpStatus: 501,
        weftCode: 'UnsupportedCapability',
      },
    });

    const source = await callAs(served.local, 'bureau.agents.definitions.get', { id });
    expect(source.result).toMatchObject({ id });
    const deleted = await callAs(served.local, 'bureau.agents.definitions.delete', {
      id,
      expectedHash: served.hashOf(id),
    });
    expect(deleted.error).toBeUndefined();
  });

  it('changes a saved agent through the normal authorized endpoint', async () => {
    const served = await serveWithExclusiveRename();
    await seed(served);

    const renamed = await callAs(served.local, 'bureau.agents.definitions.rename', {
      id: 'researcher',
      to: 'investigator',
      expectedHash: served.hashOf('researcher'),
      definition: {
        name: 'Investigator',
        description: null,
        model: KNOWN_MODEL,
        tools: ['lookup-order'],
        card: [],
        a2a: false,
        instructions: 'Investigate carefully.\n',
      },
    });

    expect(renamed.error).toBeUndefined();
    expect(renamed.result).toMatchObject({
      from: 'researcher',
      to: 'investigator',
      phase: 'cutover',
    });
    const retired = await callAs(served.local, 'bureau.agents.definitions.get', {
      id: 'researcher',
    });
    expect(retired.error).toMatchObject({ data: { weftCode: 'NotFound' } });
    const published = await callAs(served.local, 'bureau.agents.definitions.get', {
      id: 'investigator',
    });
    expect(published.result).toMatchObject({
      id: 'investigator',
      definition: { name: 'Investigator', instructions: 'Investigate carefully.\n' },
    });
  });

  it('refuses a rename before publication when an invalid workflow still names the source', async () => {
    const root = await mkdtemp(join(tmpdir(), 'bureau-rename-invalid-workflow-'));
    const agents = join(root, 'agents');
    const workflows = join(root, 'workflows');
    await Promise.all([mkdir(agents, { recursive: true }), mkdir(workflows, { recursive: true })]);
    const served = await serveWithExclusiveRename({
      directory: agents,
      overrides: { workflowSource: workflowFileDirectory(workflows) },
    });
    try {
      await seed(served);
      await writeFile(
        join(workflows, 'broken.json'),
        workflowFileText('broken', {
          agent: 'researcher',
          steps: [
            {
              kind: 'activity',
              handler: 'not-registered',
              input: { agent: 'researcher', message: 'Still names the source.' },
            },
          ],
        }),
      );
      await served.bureau.workflows?.refresh();
      expect(served.bureau.workflows?.list()).toContainEqual(
        expect.objectContaining({ id: 'broken', state: 'invalid' }),
      );

      const renamed = await callAs(served.local, 'bureau.agents.definitions.rename', {
        id: 'researcher',
        to: 'investigator',
        expectedHash: served.hashOf('researcher'),
      });

      expect(renamed.error?.message).toContain('cannot be updated until it is repaired');
      expect(served.bureau.agents.list()).toContainEqual(
        expect.objectContaining({ id: 'researcher' }),
      );
      expect(served.bureau.agents.list()).not.toContainEqual(
        expect.objectContaining({ id: 'investigator' }),
      );
    } finally {
      await served.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('resumes one durable rename after restart without duplicating its agent or losing its live references', async () => {
    const root = await mkdtemp(join(tmpdir(), 'bureau-saved-agent-rename-'));
    const storage = createSqliteStorageFixture({ path: join(root, 'bureau.sqlite') });
    let failRetirement = true;
    const operations: AgentFileOperations = {
      ...nodeAgentFileOperations,
      async remove(path) {
        if (failRetirement && path.endsWith('/researcher.md')) {
          failRetirement = false;
          await nodeAgentFileOperations.remove(path);
          throw new Error('simulated interruption after source retirement');
        }
        await nodeAgentFileOperations.remove(path);
      },
    };
    const agentDirectory = join(root, 'agents');
    const workflowDirectory = join(root, 'workflows');
    await mkdir(agentDirectory, { recursive: true });
    const open = async (store: typeof storage.storage) =>
      serveWithExclusiveRename({
        directory: agentDirectory,
        overrides: {
          storage: store,
          durableOwnership: { ownership: 'none' },
          agentSource: agentFileDirectory(agentDirectory, {
            tools: { 'lookup-order': lookupTool },
            operations,
          }),
          workflowSource: workflowFileDirectory(workflowDirectory),
          hooks: {},
          answerEncryption: { current: await generateEncryptionKey() },
        },
      });

    try {
      const first = await open(storage.storage);
      await seed(first);
      const before = first.hashOf('researcher');
      const historical = await first.bureau.tasks.start('researcher', 'Remember this history.');
      await historical.result();
      const historicalSession = await first.bureau.contexts.get(historical.contextId);
      const schedule = await first.bureau.schedules.create({
        agentName: 'researcher',
        input: 'Continue the retained chat.',
        spec: '1h',
        sessionId: historical.contextId,
      });
      const workflow = await first.bureau.workflows?.create('research-digest', {
        agent: 'researcher',
        trigger: { kind: 'manual' },
        steps: [
          {
            kind: 'activity',
            handler: 'agent',
            input: { agent: 'researcher', message: 'Summarize the research.' },
          },
        ],
      });
      const hook = await first.bureau.hooks?.create({
        name: 'Research settled',
        action: { type: 'notify' },
        events: ['run.settled'],
        scope: { kind: 'agent', id: 'researcher' },
      });
      expect(schedule).toBeDefined();
      expect(workflow).toBeDefined();
      expect(hook).toBeDefined();
      expect(historicalSession).toMatchObject({ agentName: 'researcher' });

      const interrupted = await callAs(first.local, 'bureau.agents.definitions.rename', {
        id: 'researcher',
        to: 'investigator',
        expectedHash: before,
      });
      expect(interrupted.error?.message).toBe('internal error');
      await first.dispose();

      const second = await open(await storage.reopen());
      const resumed = await callAs(second.local, 'bureau.agents.definitions.rename', {
        id: 'researcher',
        to: 'investigator',
        expectedHash: before,
      });
      expect(resumed.error).toBeUndefined();
      expect(resumed.result).toMatchObject({
        from: 'researcher',
        to: 'investigator',
        phase: 'cutover',
      });
      expect(
        second.bureau.agents
          .list()
          .filter(({ id }) => id === 'researcher' || id === 'investigator'),
      ).toEqual([expect.objectContaining({ id: 'investigator' })]);
      expect(await second.bureau.schedules.agentName(schedule!.id)).toBe('investigator');
      expect(await second.bureau.schedules.continuesChat(schedule!.id)).toBe(true);
      expect(await second.bureau.contexts.get(historical.contextId)).toMatchObject({
        agentName: 'researcher',
        incarnation: historicalSession?.incarnation,
      });
      // The cutover's durable authorization is required after boot as well: the retained chat
      // still names the historical agent, while this fire resolves the renamed saved agent.
      const fired = await second.bureau.schedules.runNow(schedule!.id);
      const workflowId = fired !== undefined && 'workflowId' in fired ? fired.workflowId : '';
      expect(workflowId).not.toBe('');
      await waitUntil(async () => {
        const state = await second.bureau.durableEngine()!.get(workflowId);
        return state?.status === 'completed';
      });
      // An ordinary input-only edit keeps the exact retained-chat authorization; it cannot add
      // one, nor can it turn a session or agent change into an authorized mismatch.
      expect(
        await second.bureau.schedules.update(schedule!.id, {
          spec: '1h',
          input: 'Continue after a normal schedule edit.',
        }),
      ).toBe(true);
      const afterEdit = await second.bureau.schedules.runNow(schedule!.id);
      const editedWorkflowId =
        afterEdit !== undefined && 'workflowId' in afterEdit ? afterEdit.workflowId : '';
      expect(editedWorkflowId).not.toBe('');
      await waitUntil(async () => {
        const state = await second.bureau.durableEngine()!.get(editedWorkflowId);
        return state?.status === 'completed';
      });
      // The original session agent, not the immediate predecessor, is the authorization that a
      // second saved-ID change carries forward.
      const renamedAgain = await callAs(second.local, 'bureau.agents.definitions.rename', {
        id: 'investigator',
        to: 'analyst',
        expectedHash: second.hashOf('investigator'),
      });
      expect(renamedAgain.error).toBeUndefined();
      expect(await second.bureau.schedules.agentName(schedule!.id)).toBe('analyst');
      const afterSecondRename = await second.bureau.schedules.runNow(schedule!.id);
      const secondWorkflowId =
        afterSecondRename !== undefined && 'workflowId' in afterSecondRename
          ? afterSecondRename.workflowId
          : '';
      expect(secondWorkflowId).not.toBe('');
      await waitUntil(async () => {
        const state = await second.bureau.durableEngine()!.get(secondWorkflowId);
        return state?.status === 'completed';
      });
      expect(await second.bureau.workflows?.get('research-digest')).toMatchObject({
        agent: 'analyst',
        document: expect.objectContaining({
          steps: [
            expect.objectContaining({ input: expect.objectContaining({ agent: 'analyst' }) }),
          ],
        }),
      });
      expect(await second.bureau.hooks?.get(hook!.id)).toMatchObject({
        scope: { kind: 'agent', id: 'analyst' },
      });
      await second.dispose();
    } finally {
      await disposeServed();
      await storage.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });
});
