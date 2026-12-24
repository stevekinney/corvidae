/**
 * COR-3235: the plan and a chat's earlier messages, through the real host. A request of the plan's
 * carries the chat's history, so everyone who shaped any of it must be allowed to use the plan.
 *
 * A schedule fires on Weft's one-second poll of the real clock, which is why this file is a slow lane.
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
  const body = JSON.parse(reply.text) as { result?: Record<string, unknown>; error?: unknown };
  expect(body.error, reply.text).toBeUndefined();
  return body.result!;
}

/** Edits the schedule to fire at once, waits for that run to end, and answers it. */
async function fire(
  workspace: Workspace,
  actor: string,
  scheduleId: string,
  input: string,
): Promise<string> {
  const before = new Set(workspace.answeredRuns);
  await bureau(workspace, actor, 'bureau.schedules.update', { scheduleId, spec: '1s', input });
  // The fire before this one left it paused.
  if (before.size > 0) await bureau(workspace, 'admin', 'bureau.schedules.resume', { scheduleId });
  let run: string | undefined;
  await waitUntil(() => {
    run = workspace.answeredRuns.find((id) => !before.has(id));
    return run !== undefined;
  });
  await bureau(workspace, 'admin', 'bureau.schedules.pause', { scheduleId });
  await waitUntil(async () => {
    const task = await workspace.host.bureau.tasks.get(run!);
    return /"(completed|failed)"/u.test(JSON.stringify(task ?? {}));
  });
  return run!;
}

describe('the earlier messages of a chat', () => {
  test('keep the plan from a holder’s run after someone without access wrote in it', async () => {
    const workspace = await sharedWorkspace();
    await workspace.signIn('admin');
    const made = await bureau(workspace, 'admin', 'bureau.schedules.create', {
      agentName: 'either',
      spec: '12h',
      input: 'holder words',
      continueChat: true,
    });
    const scheduleId = made['id'] as string;

    // Another administrator's fire, answered on the shared key, leaves their words in the chat.
    await fire(workspace, 'other-admin', scheduleId, 'SHARED-KEY OTHER-ADMIN-PROMPT');
    expect(workspace.responses()).toBe(0);
    // Then the holder's own, on the plan.
    const own = await fire(workspace, 'admin', scheduleId, 'holder words');

    // Their words are sent with it, so the run holds them as someone who shaped it.
    expect(await workspace.host.bureau.contributorsOf(own)).toEqual({
      known: true,
      people: ['team:admin', 'team:other-admin'],
    });
    expect(workspace.sent.filter((body) => body.includes('OTHER-ADMIN-PROMPT'))).toEqual([]);
    expect(workspace.responses()).toBe(0);
  });

  test('let the holder’s schedule go on using the plan in a chat only they wrote in', async () => {
    const workspace = await sharedWorkspace();
    await workspace.signIn('admin');
    const made = await bureau(workspace, 'admin', 'bureau.schedules.create', {
      agentName: 'either',
      spec: '12h',
      input: 'holder words',
      continueChat: true,
    });
    const scheduleId = made['id'] as string;

    await fire(workspace, 'admin', scheduleId, 'first words');
    await fire(workspace, 'admin', scheduleId, 'second words');

    expect(workspace.responses()).toBe(2);
    expect(workspace.sent.at(-1)).toContain('first words');
  });
});
