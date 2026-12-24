/**
 * COR-3235: runs other people shaped that need no schedule to fire, through the real host: a chat
 * whose shaping is not fully known, and a schedule run by hand. What a schedule fires is in
 * `connection-shaped-runs.slow.test.ts`.
 */
import { describe, expect, test } from 'bun:test';

import {
  bureau,
  holderSchedule,
  outcome,
  ownSchedule,
  planId,
  readsOf,
} from './connection-shaped.test-support.ts';
import { sharedWorkspace } from './connection-workspace.test-support.ts';

/** What a refusal says when it is about who shaped the run, not the sign-in or the plan's limit. */
const NOT_FOR_THIS_RUN = /can’t be used for this run/u;

describe('a run someone else shaped', () => {
  test('tells its owner in the chat, and what to do', async () => {
    const workspace = await sharedWorkspace();
    await workspace.signIn('admin');
    // Only the record is stood in for: no request of the owner's own leaves a chat not known.
    workspace.host.bureau.contributorsOf = async () => ({ known: false });

    const answer = await workspace.run('admin');

    expect(workspace.responses(), answer).toBe(0);
    expect(answer).toContain('RUN_ERROR');
    expect(answer).toMatch(NOT_FOR_THIS_RUN);
  });

  test('gets no plan from the holder’s own schedule, run by hand by another', async () => {
    const workspace = await sharedWorkspace();
    await workspace.signIn('admin');
    const scheduleId = await holderSchedule(workspace);
    const before = workspace.requests.length;

    // The other administrator may not press “Run now” on the holder’s schedule over the API.
    const refused = await workspace.call('other-admin', 'POST', '/bureau/jsonrpc', {
      jsonrpc: '2.0',
      id: 1,
      method: 'bureau.schedules.runnow',
      params: { scheduleId },
    });
    expect(refused.text).toContain('"NotFound"');
    // A press the host makes for them, which the Bureau records as theirs.
    const ran = await workspace.host.bureau.schedules.runNow(scheduleId, {
      actor: { principal: 'team:other-admin' },
    });
    if (ran?.outcome !== 'started') throw new Error(`The press started nothing: ${ran?.outcome}`);
    const runId = ran.workflowId;
    const ended = await outcome(workspace, runId);

    expect(ended).toContain('"failed"');
    expect(await workspace.host.bureau.contributorsOf(runId)).toMatchObject({
      known: true,
      people: expect.arrayContaining(['team:other-admin']),
    });
    expect(workspace.requests.slice(before)).toEqual([]);
  });

  test('tells someone the plan was shared with, until it is not', async () => {
    // What the same run of theirs reads as where no plan was ever connected.
    const without = await sharedWorkspace();
    const plain = await bureau(without, 'other-admin', 'bureau.schedules.runnow', {
      scheduleId: await ownSchedule(without, 'other-admin'),
    });
    await outcome(without, plain['taskId'] as string);
    const baseline = await readsOf(without, plain['taskId'] as string, 'other-admin');

    const workspace = await sharedWorkspace();
    await workspace.signIn('admin');
    const connectionId = await planId(workspace);
    await workspace.operation('admin', 'grants.create', {
      connectionId,
      grantee: 'team:other-admin',
      permissions: ['use'],
    });
    // Only the record is stood in for: a run of the grantee's whose shaping is not fully known.
    workspace.host.bureau.contributorsOf = async () => ({ known: false });
    const scheduleId = await ownSchedule(workspace, 'other-admin');
    const ran = await bureau(workspace, 'other-admin', 'bureau.schedules.runnow', { scheduleId });
    const runId = ran['taskId'] as string;
    await outcome(workspace, runId);
    const read = () => bureau(workspace, 'other-admin', 'bureau.tasks.get', { taskId: runId });

    expect(await read()).toHaveProperty('refusal', 'plan-not-for-this-run');
    await workspace.operation('admin', 'grants.revoke', {
      connectionId,
      grantee: 'team:other-admin',
    });
    expect(await readsOf(workspace, runId, 'other-admin')).toEqual(baseline);
  });
});
