/**
 * COR-3235: recalled memory carries the words of whoever shaped the run that stored it, so in a
 * shared workspace a run recalls only what was stored by people already on its own record.
 */
import { waitUntil } from '@lostgradient/testing/wait-until';
import { describe, expect, test } from 'bun:test';

import { sharedWorkspace } from './connection-workspace.test-support.ts';

type Workspace = Awaited<ReturnType<typeof sharedWorkspace>>;

async function bureau(workspace: Workspace, actor: string, method: string, params: object) {
  const reply = await workspace.call(actor, 'POST', '/bureau/jsonrpc', {
    jsonrpc: '2.0',
    id: 1,
    method,
    params,
  });
  const body = JSON.parse(reply.text) as { result?: any; error?: unknown };
  expect(body.error, reply.text).toBeUndefined();
  return body.result;
}

/** Has the holder's schedule edited by `editor`, and fired once on the shared key. */
async function rememberedAfterEditBy(workspace: Workspace, editor: string): Promise<void> {
  const made = await bureau(workspace, 'admin', 'bureau.schedules.create', {
    agentName: 'either',
    spec: '12h',
    input: 'SHARED-KEY the quarterly budget',
  });
  await bureau(workspace, editor, 'bureau.schedules.update', {
    scheduleId: made.id,
    spec: '1s',
    input: 'SHARED-KEY the quarterly budget EDITORS-WORDS',
  });
  let run: string | undefined;
  await waitUntil(async () => {
    const listed = await workspace.host.bureau.schedules.list();
    run = listed?.items.find((item) => item.id === made.id)?.currentWorkflowId ?? run;
    return run !== undefined;
  });
  await bureau(workspace, 'admin', 'bureau.schedules.pause', { scheduleId: made.id });
  await waitUntil(async () => {
    const listed = await bureau(workspace, 'admin', 'bureau.memory.list', { agentId: 'either' });
    return JSON.stringify(listed).includes('EDITORS-WORDS');
  });
}

/** The holder asks about the same thing in a new chat, and reads what the plan was sent. */
async function newChat(workspace: Workspace): Promise<string> {
  const before = workspace.sent.length;
  const response = await fetch(new URL('/bureau/ag-ui/agents/either/run', workspace.host.url), {
    method: 'POST',
    headers: {
      'x-api-key': 'admin',
      'content-type': 'application/json',
      accept: 'text/event-stream',
    },
    body: JSON.stringify({
      threadId: `session-${crypto.randomUUID()}`,
      runId: crypto.randomUUID(),
      messages: [
        { id: crypto.randomUUID(), role: 'user', content: 'What about the quarterly budget?' },
      ],
      tools: [],
      context: [],
      state: {},
      forwardedProps: {},
    }),
  });
  const events = await response.text();
  expect(workspace.sent.length, events).toBeGreaterThan(before);
  return workspace.sent.slice(before).join('\n');
}

describe('what a new chat on the plan recalls', () => {
  test('leaves out what another administrator’s words went into', async () => {
    const workspace = await sharedWorkspace();
    await workspace.signIn('admin');
    await rememberedAfterEditBy(workspace, 'other-admin');

    expect(await newChat(workspace)).not.toContain('EDITORS-WORDS');
  });

  test('keeps what the holder’s own words went into', async () => {
    const workspace = await sharedWorkspace();
    await workspace.signIn('admin');
    await rememberedAfterEditBy(workspace, 'admin');

    expect(await newChat(workspace)).toContain('EDITORS-WORDS');
  });
});
