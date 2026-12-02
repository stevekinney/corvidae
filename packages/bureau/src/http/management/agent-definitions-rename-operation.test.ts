import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { generateEncryptionKey } from '@lostgradient/cryptography';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, it } from 'bun:test';

import { createSqliteStorageFixture } from '../../test/storage-fixtures.ts';
import {
  type AgentFileOperations,
  nodeAgentFileOperations,
} from '../../sources/agent-file-operations.ts';
import { agentFileDirectory } from '../../sources/agent-file-directory.ts';
import { workflowFileDirectory } from '../../sources/workflow-file-directory.ts';
import { KNOWN_MODEL, lookupTool } from '../../testing/agent-file-fixtures.test-support.ts';
import { workflowFileText } from '../../testing/workflow-file-fixtures.test-support.ts';

import { callAs, disposeServed, seed, serve } from './agent-definitions-fixtures.test-support.ts';

afterEach(disposeServed);

function serveWithExclusiveRename(options: Parameters<typeof serve>[0] = {}) {
  return serve({
    ...options,
    overrides: {
      savedAgentRenameRecovery: { exclusiveSourceAndScheduleOwner: true },
      ...options.overrides,
    },
  });
}

describe('bureau.agents.definitions.rename', () => {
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
    expect(rename.error).toMatchObject({ data: { weftCode: 'UnsupportedCapability' } });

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
