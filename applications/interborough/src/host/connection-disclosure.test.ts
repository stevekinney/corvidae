/**
 * COR-3235: what a member who may not see the plan reads when a run of theirs names its model. It is
 * what a home with no plan says, whatever state the plan is in, on everything they can read.
 */
import { waitUntil } from '@lostgradient/testing/wait-until';
import { describe, expect, test } from 'bun:test';

import { sharedWorkspace } from './connection-workspace.test-support.ts';

type Workspace = Awaited<ReturnType<typeof sharedWorkspace>>;

const NO_PLAN = 'The model catalog holds no \\"gpt-5\\" model for the chatgpt provider.';

/** What is particular to one run, and so no sign of the plan's state. */
function withoutParticulars(text: string): string {
  return text
    .replaceAll(/[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}/gu, 'ID')
    .replaceAll(/(run|session)-\d+-ID/gu, '$1-ID')
    .replaceAll(/team:(bob|other-admin)/gu, 'team:CALLER')
    .replaceAll(/agui-live-v1\.[\w-]+(\.[\w-]+)*(\.\d+)?/gu, 'CURSOR')
    .replaceAll(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/gu, 'TIME')
    .replaceAll(
      /"(timestamp|duration|cursor|sequence|createdAt|updatedAt)":\s*"?\d+"?/gu,
      '"$1":0',
    );
}

/** Everything a caller can read of one run of theirs. */
async function surfaces(workspace: Workspace, actor: string): Promise<Record<string, string>> {
  const stream = await workspace.run(actor);
  const runId = /"runId":"(run-[\w-]+)","sessionId"/u.exec(stream)?.[1];
  expect(runId, stream).toBeDefined();
  const read = async (method: string, params: object) => {
    const reply = await workspace.call(actor, 'POST', '/bureau/jsonrpc', {
      jsonrpc: '2.0',
      id: 1,
      method,
      params,
    });
    return `${reply.status} ${reply.text}`;
  };
  await waitUntil(async () => {
    const reply = await read('bureau.tasks.get', { taskId: runId });
    return reply.includes('"failed"');
  });
  const errors = stream.split('\n').filter((line) => line.includes('RUN_ERROR'));
  const answered = await read('bureau.tasks.get', { taskId: runId });
  const task = JSON.parse(answered.slice(4)) as { result: Record<string, unknown> };
  const { status, finishReason, statusMessage, failure } = task.result;
  const rest = async (method: string, params: object) =>
    withoutParticulars(await read(method, params));
  return {
    error: withoutParticulars(errors.join('\n')),
    task: withoutParticulars(JSON.stringify({ status, finishReason, statusMessage, failure })),
    explain: await rest('bureau.tasks.explain', { runId }),
    timeline: await rest('bureau.runs.timeline', { runId }),
    audit: await rest('bureau.audit.query', { runId }),
  };
}

async function planId(workspace: Workspace): Promise<string> {
  const answered = await workspace.operation('admin', 'list');
  const listed = answered.result as { connections: { id: string; kind: string }[] };
  return listed.connections.find((connection) => connection.kind === 'plan')!.id;
}

describe('a member who may not see the plan', () => {
  test('reads the same of a run that names its model, in every state of the plan', async () => {
    const workspace = await sharedWorkspace();
    const answers = new Map<string, Record<string, unknown>>();
    const record = async (state: string) => {
      for (const actor of ['bob', 'other-admin']) {
        answers.set(`${actor}, ${state}`, await surfaces(workspace, actor));
      }
    };

    await record('no plan');
    await workspace.signIn('admin');
    await record('the plan held');
    workspace.lookups.before = (owner) => {
      if (owner === 'team:admin') throw new Error('the directory is down');
    };
    // Only the holder is looked up, so a member's own request still authenticates.
    await record('unreadable');
    workspace.lookups.before = undefined;
    const signedOut = await workspace.call('admin', 'DELETE', '/host/chatgpt');
    expect(signedOut.status, signedOut.text).toBe(200);
    await record('disconnected');

    const [first, ...rest] = [...answers];
    expect(first![1]['error']).toContain(NO_PLAN);
    for (const [when, answer] of rest) expect(answer, when).toEqual(first![1]);
    expect(workspace.responses()).toBe(0);
    expect(await planId(workspace)).toBeString();
  });

  test('reads the same of the plan itself when its holder cannot be looked up', async () => {
    const workspace = await sharedWorkspace();
    const read = async () => {
      const answers: Record<string, string> = {};
      for (const actor of ['bob', 'other-admin']) {
        const { text } = await workspace.operation(actor, 'list');
        answers[`${actor} list`] = text;
        const status = await workspace.call(actor, 'GET', '/host/chatgpt');
        answers[`${actor} status`] = `${status.status} ${status.text}`;
        answers[`${actor} removal`] = JSON.stringify(
          await workspace.call(actor, 'DELETE', '/host/chatgpt'),
        );
      }
      return answers;
    };
    const none = await read();
    await workspace.signIn('admin');
    workspace.lookups.before = (owner) => {
      if (owner === 'team:admin') throw new Error('the directory is down');
    };
    expect(await read()).toEqual(none);
    // Nobody takes the plan over while its holder cannot be looked up.
    const attempted = await workspace.call('other-admin', 'POST', '/host/chatgpt/sign-in');
    expect(attempted.status, attempted.text).toBe(403);
    workspace.lookups.before = undefined;
    const own = await workspace.operation('admin', 'list');
    expect(own.text).toContain('"access":"owner"');
  });

  test('cannot start an agent file that names its model, with a plan connected or not', async () => {
    const workspace = await sharedWorkspace({
      'agents/filed.md': '---\nname: Filed\nmodel: chatgpt/gpt-5\n---\nAnswer.\n',
    });
    const start = async (actor: string) => {
      const answered = await workspace.call(actor, 'POST', '/bureau/ag-ui/agents/filed/run', {
        threadId: 'session-filed',
        runId: crypto.randomUUID(),
        messages: [{ id: crypto.randomUUID(), role: 'user', content: 'plan' }],
        tools: [],
        context: [],
        state: {},
        forwardedProps: {},
      });
      return `${answered.status} ${withoutParticulars(answered.text)}`;
    };
    const before = await start('bob');
    expect(before).toContain('THREAD_NOT_FOUND');
    await workspace.signIn('admin');
    await waitUntil(() => workspace.host.bureau.agents.find('filed') !== undefined);
    expect(await start('bob')).toBe(before);
    expect(await start('other-admin')).toBe(before);
    expect(await start('admin')).toContain('RUN_STARTED');
  });
});
