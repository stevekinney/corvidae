/**
 * COR-3235: a model call that is not a run's step, through the real host. A goal's judge on the plan
 * is judged by who shaped the attempt it judges: the holder's own goal is judged, and another
 * administrator's spends nothing.
 */
import { waitUntil } from '@lostgradient/testing/wait-until';
import { describe, expect, test } from 'bun:test';

import { sharedWorkspace } from './connection-workspace.test-support.ts';

const RUBRIC = 'The answer reads like release notes.';
const JUDGE = {
  'validators/judge.json': JSON.stringify({
    kind: 'judge',
    description: 'Reads like release notes.',
    model: 'chatgpt/gpt-5',
    rubric: RUBRIC,
  }),
};

type Workspace = Awaited<ReturnType<typeof sharedWorkspace>>;

async function rpc(workspace: Workspace, actor: string, method: string, params: object) {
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

/** Starts a judged goal on the agent that answers on the shared key, and waits for it to end. */
async function judgedGoal(workspace: Workspace, actor: string): Promise<void> {
  let version: string | undefined;
  await waitUntil(async () => {
    const listed = await rpc(workspace, actor, 'bureau.validators.list', {});
    version = listed.validators.find((entry: any) => entry.name === 'judge')?.version;
    return version !== undefined;
  });
  const made = await rpc(workspace, actor, 'bureau.goals.create', {
    agentName: 'either',
    prompt: 'SHARED-KEY write them',
    identity: { name: `goal-${actor}`, version: '1' },
    validator: { name: 'judge', version },
    bounds: { maximumAttempts: 1, maximumTotalSteps: 5 },
  });
  await waitUntil(async () => {
    const goal = await rpc(workspace, actor, 'bureau.goals.get', {
      goalRunId: made.goal.goalRunId,
    });
    return ['succeeded', 'failed', 'exhausted', 'cancelled'].includes(goal.status);
  });
}

const judged = (workspace: Workspace) => workspace.sent.filter((body) => body.includes(RUBRIC));

describe('a goal’s judge on the plan', () => {
  test('is asked for the holder’s own goal', async () => {
    const workspace = await sharedWorkspace(JUDGE);
    await workspace.signIn('admin');

    await judgedGoal(workspace, 'admin');

    expect(judged(workspace).length).toBeGreaterThan(0);
  });

  test('is not asked for another administrator’s goal', async () => {
    const workspace = await sharedWorkspace(JUDGE);
    await workspace.signIn('admin');

    await judgedGoal(workspace, 'other-admin');

    expect(workspace.sent).toEqual([]);
  });
});
