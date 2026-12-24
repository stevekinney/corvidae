/**
 * COR-3235: runs other people shaped, through the real host. Bureau records who shaped each run, and
 * the plan is spent only when every one of them may use it.
 */
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { createToolbox } from 'armorer';
import { describe, expect, test } from 'bun:test';
import { Conversation } from 'conversationalist';

import { sharedWorkspace } from './connection-workspace.test-support.ts';

/** What a refusal says when it is about who shaped the run, not the sign-in or the plan's limit. */
const NOT_FOR_THIS_RUN = /can’t be used for this run/u;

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

/** The holder's schedule, which fires only when it is told to or edited to. */
async function holderSchedule(workspace: Workspace): Promise<string> {
  const made = await bureau(workspace, 'admin', 'bureau.schedules.create', {
    agentName: 'planner',
    spec: '12h',
    input: 'the holder’s words',
  });
  return made['id'] as string;
}

/** A schedule of `actor`'s own, which fires only when it is told to. */
async function ownSchedule(workspace: Workspace, actor: string): Promise<string> {
  const made = await bureau(workspace, actor, 'bureau.schedules.create', {
    agentName: 'planner',
    spec: '12h',
    input: 'plan',
  });
  return made['id'] as string;
}

async function planId(workspace: Workspace): Promise<string> {
  const answered = await workspace.operation('admin', 'list');
  const listed = answered.result as { connections: { id: string; kind: string }[] };
  return listed.connections.find((connection) => connection.kind === 'plan')!.id;
}

/** Everything its owner reads of run `runId`, with what is particular to the home taken out. */
async function readsOf(
  workspace: Workspace,
  runId: string,
  actor = 'admin',
): Promise<Record<string, string>> {
  const answers: Record<string, string> = {};
  for (const [name, method, params] of [
    ['get', 'bureau.tasks.get', { taskId: runId }],
    ['explain', 'bureau.tasks.explain', { runId }],
    ['list', 'bureau.tasks.list', {}],
    ['timeline', 'bureau.runs.timeline', { runId }],
  ] as const) {
    const answered = await bureau(workspace, actor, method, params);
    // The list is read for what it says of this run: a fast schedule may have fired twice.
    const own =
      name === 'list'
        ? (answered['tasks'] as { id: string }[]).filter((task) => task.id === runId)
        : answered;
    answers[name] = JSON.stringify(own)
      .replaceAll(/schedule-\d+-[\da-f-]{36}/gu, 'SCHEDULE')
      .replaceAll(/[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}/gu, 'ID')
      .replaceAll(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/gu, 'TIME')
      .replaceAll(/"(timestamp|duration)":\d+/gu, '"$1":0');
  }
  return answers;
}

/** The holder's schedule after another administrator changed it, fired, and what its owner reads. */
async function refusedSchedule(workspace: Workspace) {
  const runId = await fireAs(workspace, 'other-admin', await holderSchedule(workspace));
  await outcome(workspace, runId);
  return { runId, answers: await readsOf(workspace, runId) };
}

/** Edits the schedule to fire at once, and answers the run the clock starts for it. */
async function fireAs(workspace: Workspace, actor: string, scheduleId: string): Promise<string> {
  await bureau(workspace, actor, 'bureau.schedules.update', {
    scheduleId,
    spec: '1s',
    input: 'someone’s words',
  });
  let run: string | undefined;
  await waitUntil(async () => {
    const listed = await workspace.host.bureau.schedules.list();
    run = listed?.items.find((item) => item.id === scheduleId)?.currentWorkflowId ?? run;
    return run !== undefined;
  });
  // Paused, so that one run is all there is to count.
  await bureau(workspace, 'admin', 'bureau.schedules.pause', { scheduleId });
  return run!;
}

/** One call of the plan's model for run `runId`, as its agent makes it. */
async function planCall(workspace: Workspace, runId: string): Promise<unknown> {
  const conversation = new Conversation();
  conversation.appendUserMessage('plan');
  const generate = workspace.host.generateFor({ provider: 'chatgpt', model: 'gpt-5' });
  return generate({ conversation, step: 0, toolbox: createToolbox([]), runId });
}

/** What the run ended with, once it has. */
async function outcome(workspace: Workspace, runId: string): Promise<string> {
  let ended = '';
  await waitUntil(async () => {
    const task = await workspace.host.bureau.tasks.get(runId);
    ended = JSON.stringify(task ?? {});
    return /"(completed|failed)"/u.test(ended);
  });
  return ended;
}

describe('a run someone else shaped', () => {
  test('does not get the plan after another administrator edits the schedule', async () => {
    const workspace = await sharedWorkspace();
    await workspace.signIn('admin');
    const scheduleId = await holderSchedule(workspace);

    const runId = await fireAs(workspace, 'other-admin', scheduleId);
    const ended = await outcome(workspace, runId);

    expect(await workspace.host.bureau.contributorsOf(runId)).toEqual({
      known: true,
      people: ['team:other-admin'],
    });
    expect(workspace.responses(), ended).toBe(0);
    // What a call of the plan for that run throws, which is the run's failure.
    const refused = await rejectionOf(planCall(workspace, runId));
    expect(refused).toMatchObject({ message: expect.stringMatching(NOT_FOR_THIS_RUN) });
    expect(workspace.responses()).toBe(0);
  });

  test('gets it when the editor may use the plan', async () => {
    const workspace = await sharedWorkspace();
    await workspace.signIn('admin');
    const answered = await workspace.operation('admin', 'list');
    const listed = answered.result as { connections: { id: string; kind: string }[] };
    await workspace.operation('admin', 'grants.create', {
      connectionId: listed.connections.find((connection) => connection.kind === 'plan')!.id,
      grantee: 'team:other-admin',
      permissions: ['use'],
    });
    const scheduleId = await holderSchedule(workspace);

    const runId = await fireAs(workspace, 'other-admin', scheduleId);
    const ended = await outcome(workspace, runId);

    expect(workspace.responses(), ended).toBe(1);
  });

  test('gets it from the holder’s own schedule, run by hand too, and not by another', async () => {
    const workspace = await sharedWorkspace();
    await workspace.signIn('admin');
    const scheduleId = await holderSchedule(workspace);
    const fired = await fireAs(workspace, 'admin', scheduleId);
    await outcome(workspace, fired);
    expect(workspace.responses()).toBe(1);

    const own = await bureau(workspace, 'admin', 'bureau.schedules.runnow', { scheduleId });
    const answered = await outcome(workspace, own['taskId'] as string);
    expect(workspace.responses(), answered).toBe(2);

    // Another administrator’s press, on a schedule of their own, is theirs: no plan.
    const theirs = await bureau(workspace, 'other-admin', 'bureau.schedules.create', {
      agentName: 'planner',
      spec: '12h',
      input: 'plan',
    });
    const ran = await bureau(workspace, 'other-admin', 'bureau.schedules.runnow', {
      scheduleId: theirs['id'],
    });
    const ended = await outcome(workspace, ran['taskId'] as string);

    expect(workspace.responses(), ended).toBe(2);
    // Who may not use the plan is told what a home with none says.
    const refused = await rejectionOf(planCall(workspace, ran['taskId'] as string));
    expect(refused).toMatchObject({ message: expect.stringContaining('holds no "gpt-5" model') });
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

  test('keeps why it was refused, for who may use the plan', async () => {
    const workspace = await sharedWorkspace();
    await workspace.signIn('admin');
    const scheduleId = await holderSchedule(workspace);
    const fired = await fireAs(workspace, 'other-admin', scheduleId);
    await outcome(workspace, fired);
    const pressed = await bureau(workspace, 'admin', 'bureau.schedules.runnow', { scheduleId });
    const byHand = pressed['taskId'] as string;
    await outcome(workspace, byHand);

    for (const runId of [fired, byHand]) {
      const task = await bureau(workspace, 'admin', 'bureau.tasks.get', { taskId: runId });
      expect(task).toMatchObject({ status: 'failed', refusal: 'plan-not-for-this-run' });
      const explained = await bureau(workspace, 'admin', 'bureau.tasks.explain', { runId });
      expect(explained).toMatchObject({
        refusal: 'plan-not-for-this-run',
        summary: expect.stringContaining('refused the plan'),
      });
    }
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

  // The one person who can read a run that holds a reason without being allowed the plan is its
  // owner, once they have lost it.
  test('reads, to an owner who has lost the plan, as it does where none was connected', async () => {
    const without = await sharedWorkspace();
    const baseline = await refusedSchedule(without);

    const workspace = await sharedWorkspace();
    await workspace.signIn('admin');
    const refused = await refusedSchedule(workspace);
    expect(refused.answers['get']).toContain('plan-not-for-this-run');

    workspace.lookups.before = (owner) => {
      if (owner === 'team:admin') throw new Error('the directory is down');
    };
    expect(await readsOf(workspace, refused.runId)).toEqual(baseline.answers);
    workspace.lookups.before = undefined;
    const signedOut = await workspace.call('admin', 'DELETE', '/host/chatgpt');
    expect(signedOut.status, signedOut.text).toBe(200);
    expect(await readsOf(workspace, refused.runId)).toEqual(baseline.answers);
  });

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

  // The engine relay is the deployment operator's, and a workspace that authenticates has none:
  // Bureau would not record who changed a run through it, so it must stay closed here.
  test('cannot be changed by anyone through a call relayed to Weft', async () => {
    const workspace = await sharedWorkspace();
    await workspace.signIn('admin');
    const runId = await fireAs(workspace, 'admin', await holderSchedule(workspace));
    await outcome(workspace, runId);

    const paths = [`/v1/workflows/${runId}/signal/anything`, '/jsonrpc'];
    for (const actor of ['admin', 'other-admin', 'bob'])
      for (const path of paths) {
        const reply = await workspace.call(actor, 'POST', path, {
          jsonrpc: '2.0',
          id: 1,
          method: 'weft.workflows.signal',
          params: { workflowId: runId, name: 'anything' },
        });
        expect(reply.status, `${actor} ${path}`).toBe(403);
      }
    // Nor the local operator, whom a home with one person knows by sending no credential.
    for (const path of paths) {
      const reply = await fetch(new URL(path, workspace.host.url), {
        method: 'POST',
        headers: { origin: workspace.host.url.origin, 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'weft.workflows.list', params: {} }),
      });
      expect(reply.status, `no credential ${path}`).toBe(401);
    }

    expect(await workspace.host.bureau.contributorsOf(runId)).toMatchObject({ known: true });
  });
});
