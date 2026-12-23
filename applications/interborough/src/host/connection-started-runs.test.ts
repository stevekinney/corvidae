/**
 * COR-3235: the plan through each other way a run starts in a workspace with members, over the real
 * host. Each is judged on the people whose words it sends, or refused.
 */
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { createToolbox } from 'armorer';
import { describe, expect, test } from 'bun:test';
import { Conversation } from 'conversationalist';

import { sharedWorkspace } from './connection-workspace.test-support.ts';

type Workspace = Awaited<ReturnType<typeof sharedWorkspace>>;

async function bureau(workspace: Workspace, actor: string, method: string, params: object) {
  const reply = await workspace.call(actor, 'POST', '/bureau/jsonrpc', {
    jsonrpc: '2.0',
    id: 1,
    method,
    params,
  });
  return JSON.parse(reply.text) as { result?: Record<string, unknown>; error?: unknown };
}

async function ok(workspace: Workspace, actor: string, method: string, params: object) {
  const answered = await bureau(workspace, actor, method, params);
  expect(answered.error, JSON.stringify(answered)).toBeUndefined();
  return answered.result!;
}

/** Saves a workflow whose one agent step runs on the plan. */
async function save(workspace: Workspace, actor: string, id: string, trigger: object) {
  await ok(workspace, actor, 'bureau.workflows.create', {
    id,
    definition: {
      trigger,
      steps: [
        { kind: 'activity', handler: 'agent', input: { agent: 'either', message: `${id} words` } },
      ],
    },
  });
}

/** How an instance ended, once it has. */
async function ending(workspace: Workspace, actor: string, runId: unknown): Promise<string> {
  let status = '';
  await waitUntil(async () => {
    const answered = await bureau(workspace, actor, 'bureau.workflows.runs.get', { runId });
    const answeredStatus = answered.result?.['status'];
    status = typeof answeredStatus === 'string' ? answeredStatus : '';
    return status === 'completed' || status === 'failed';
  });
  return status;
}

async function held() {
  const workspace = await sharedWorkspace();
  await workspace.signIn('admin');
  return workspace;
}

describe('a run in a workspace with members', () => {
  test('that a workflow starts is judged on who saved it and who started it', async () => {
    const workspace = await held();
    await save(workspace, 'admin', 'digest', { kind: 'signal', name: 'go' });

    const own = await ok(workspace, 'admin', 'bureau.workflows.start', { id: 'digest' });
    expect(await ending(workspace, 'admin', own['runId'])).toBe('completed');
    expect(workspace.responses()).toBe(1);

    const others = await ok(workspace, 'other-admin', 'bureau.workflows.start', { id: 'digest' });
    expect(await ending(workspace, 'other-admin', others['runId'])).toBe('failed');
    const signalled = await ok(workspace, 'other-admin', 'bureau.workflows.signal', { name: 'go' });
    const [instance] = signalled['started'] as string[];
    expect(await ending(workspace, 'other-admin', instance)).toBe('failed');
    expect(workspace.responses()).toBe(1);
  });

  test('that is a retry is judged as the run it retries was', async () => {
    const workspace = await sharedWorkspace();
    await save(workspace, 'admin', 'digest', { kind: 'signal', name: 'go' });
    const retried = async (actor: string, runId: unknown) => {
      const before = workspace.answeredRuns.length;
      const again = await ok(workspace, actor, 'bureau.workflows.runs.retry', { runId });
      await waitUntil(() => workspace.answeredRuns.length > before);
      return ending(workspace, actor, again['runId'] ?? runId);
    };

    // The holder's own, which failed before they signed in.
    const own = await ok(workspace, 'admin', 'bureau.workflows.start', { id: 'digest' });
    expect(await ending(workspace, 'admin', own['runId'])).toBe('failed');
    await workspace.signIn('admin');
    expect(await retried('admin', own['runId'])).toBe('completed');
    expect(workspace.responses()).toBe(1);

    // Another administrator's, refused, stays refused.
    const others = await ok(workspace, 'other-admin', 'bureau.workflows.start', { id: 'digest' });
    expect(await ending(workspace, 'other-admin', others['runId'])).toBe('failed');
    expect(await retried('other-admin', others['runId'])).toBe('failed');
    expect(workspace.responses()).toBe(1);
  });

  test('that a hook starts is judged on who saved the hook and whose run fired it', async () => {
    const workspace = await held();
    await save(workspace, 'admin', 'digest', { kind: 'signal', name: 'go' });
    /** `actor`'s hook, then a chat of their own on the plan, and who its instance was judged on. */
    const fire = async (actor: string) => {
      const before = workspace.answeredRuns.length;
      await ok(workspace, actor, 'bureau.hooks.create', {
        action: { type: 'start-workflow', workflowId: 'digest' },
        events: ['run.settled', 'run.error'],
      });
      await workspace.run(actor);
      await waitUntil(() => workspace.answeredRuns.length > before);
      return workspace.host.bureau.contributorsOf(workspace.answeredRuns[before]!);
    };

    expect(await fire('admin')).toEqual({ known: true, people: ['team:admin'] });
    // The holder's chat, and the instance their hook started from it.
    await waitUntil(() => workspace.responses() === 2);
    expect(await fire('other-admin')).toEqual({
      known: true,
      people: ['team:admin', 'team:other-admin'],
    });
    // Neither their chat nor the instance it started reached the plan.
    expect(workspace.responses()).toBe(2);
  });

  // How a compaction's summarizer asks: a conversation and no run, so nobody can be judged on it.
  test('that there is none of, as when a chat is summarized, is refused', async () => {
    const workspace = await held();
    const conversation = new Conversation();
    conversation.appendUserMessage('words from a chat');
    const summarize = workspace.host.generateFor({ provider: 'chatgpt', model: 'gpt-5' });

    await rejectionOf(summarize({ conversation, step: 0, toolbox: createToolbox([]) }));
    expect(workspace.responses()).toBe(0);
  });

  test('that tries an unsaved agent is refused, whoever asks', async () => {
    const workspace = await held();
    const definition = { name: 'Tried', model: 'chatgpt/gpt-5', instructions: 'Answer.' };

    const own = await ok(workspace, 'admin', 'bureau.agents.try', { definition, message: 'try' });
    const taskId = own['taskId'] as string;
    await waitUntil(async () => {
      const task = await workspace.host.bureau.tasks.get(taskId);
      return task?.status === 'failed';
    });
    // Bureau names nobody as the writer of a definition that was never saved.
    expect(await workspace.host.bureau.contributorsOf(taskId)).toEqual({ known: false });
    // Another member is not told the model exists.
    const others = await bureau(workspace, 'other-admin', 'bureau.agents.try', {
      definition,
      message: 'try',
    });
    expect(JSON.stringify(others.error)).toContain('unknown-model');
    expect(workspace.responses()).toBe(0);
  });
});
