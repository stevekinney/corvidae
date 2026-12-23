/**
 * COR-3235: a home one person uses leaves no memory out for want of knowing who shaped it, whether
 * the run that stored it has no record, as one stored before these records, or its task has expired.
 */
import { createAgent, stopWhen } from '@lostgradient/operative';
import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startHost, type Host } from './host.ts';

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

/** Every system message `remembering` was last given. */
let given = '';

const remembering = createAgent({
  name: 'remembering',
  generate: async ({ conversation }) => {
    const messages = conversation.getMessages();
    given = JSON.stringify(messages.filter((message) => message.role === 'system'));
    const asked = messages.findLast((message) => message.role === 'user');
    return { content: `Noted: ${JSON.stringify(asked?.content)}`, toolCalls: [] };
  },
  stopWhen: stopWhen.noToolCalls(),
});

async function chat(host: Host, threadId: string, content: string): Promise<string> {
  const response = await fetch(new URL('/bureau/ag-ui/agents/remembering/run', host.url), {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify({
      threadId,
      runId: crypto.randomUUID(),
      messages: [{ id: crypto.randomUUID(), role: 'user', content }],
      tools: [],
      context: [],
      state: {},
      forwardedProps: {},
    }),
  });
  return response.text();
}

describe('a home one person uses', () => {
  test('recalls a memory whose run has no record and one whose task has expired', async () => {
    const home = await mkdtemp(join(tmpdir(), 'interborough-one-person-'));
    cleanups.push(() => rm(home, { recursive: true, force: true }));
    const host = await startHost({
      environment: { INTERBOROUGH_HOME: home },
      port: 0,
      extraAgents: { agents: { remembering } },
    });
    cleanups.push(() => host.close());
    const stored: string[] = [];
    for (const [thread, colour] of [
      ['thread-1', 'amethyst'],
      ['thread-2', 'basalt'],
    ] as const) {
      const answered = await chat(host, thread, `The budget is ${colour}.`);
      stored.push(/"runId":"(run-[^"]+)"/u.exec(answered)![1]!);
    }
    // A record a run stored before these never had, and one that went with its expired task,
    // read the same: there is none. A memory stored before them names nobody who shaped it either,
    // which is what a key of another name of the same length leaves.
    const database = new Database(join(home, 'database.sqlite'));
    const tables = database.query("select name from sqlite_master where type='table'").all() as {
      name: string;
    }[];
    let deleted = 0;
    let unnamed = 0;
    for (const { name } of tables) {
      const columns = database.query(`pragma table_info("${name}")`).all() as { name: string }[];
      if (!columns.some((column) => column.name === 'key')) continue;
      const rows = database.query(`select key, value from "${name}"`).all() as {
        key: string;
        value: Uint8Array;
      }[];
      for (const { key, value } of rows) {
        const bytes = Buffer.from(value);
        let at = bytes.indexOf('shapedBy');
        if (at === -1) continue;
        for (; at !== -1; at = bytes.indexOf('shapedBy')) bytes.write('shapedXx', at);
        database.query(`update "${name}" set value = ? where key = ?`).run(bytes, key);
        unnamed += 1;
      }
      for (const taskId of stored)
        deleted += database
          .query(`delete from "${name}" where key like ?`)
          .run(`%bureau-run-contributors%${taskId}`).changes;
    }
    database.close();
    expect(deleted).toBeGreaterThan(0);
    expect(unnamed).toBeGreaterThanOrEqual(stored.length);
    for (const taskId of stored)
      expect(await host.bureau.contributorsOf(taskId)).toEqual({ known: false });

    await chat(host, 'thread-3', 'What is the budget?');

    expect(given).toContain('amethyst');
    expect(given).toContain('basalt');
  });
});
