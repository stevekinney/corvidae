/**
 * COR-3235: recalled memory carries the words of whoever shaped the run that stored it, so in a
 * shared workspace a run recalls only what was stored by people already on its own record.
 *
 * A schedule fires on Weft's one-second poll of the real clock, which is why this file is a slow lane.
 */
import { waitUntil } from '@lostgradient/testing/wait-until';
import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';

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

  test('judges a memory on who is kept with it once its run’s record has gone', async () => {
    for (const [editor, recalled] of [
      ['admin', true],
      ['other-admin', false],
    ] as const) {
      const workspace = await sharedWorkspace();
      await workspace.signIn('admin');
      await rememberedAfterEditBy(workspace, editor);
      forgetRunRecords(workspace);

      const sent = await newChat(workspace);

      expect(sent.includes('EDITORS-WORDS'), editor).toBe(recalled);
    }
  });
});

/** Removes every record of who shaped a run, as each goes with its task when that expires. */
function forgetRunRecords(workspace: Workspace): void {
  const database = new Database(join(workspace.home, 'database.sqlite'));
  const tables = database.query("select name from sqlite_master where type='table'").all() as {
    name: string;
  }[];
  let deleted = 0;
  for (const { name } of tables) {
    const columns = database.query(`pragma table_info("${name}")`).all() as { name: string }[];
    if (!columns.some((column) => column.name === 'key')) continue;
    deleted += database
      .query(`delete from "${name}" where key like ?`)
      .run('%bureau-run-contributors%').changes;
  }
  database.close();
  expect(deleted).toBeGreaterThan(0);
}
