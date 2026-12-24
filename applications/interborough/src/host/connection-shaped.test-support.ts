/** What the two `connection-shaped-*` test files ask of the real host. */
import { waitUntil } from '@lostgradient/testing/wait-until';
import { expect } from 'bun:test';

import type { sharedWorkspace } from './connection-workspace.test-support.ts';

export type Workspace = Awaited<ReturnType<typeof sharedWorkspace>>;

/** Calls the Bureau operation `method` as `actor`, which must answer it. */
export async function bureau(workspace: Workspace, actor: string, method: string, params: object) {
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
export async function holderSchedule(workspace: Workspace): Promise<string> {
  const made = await bureau(workspace, 'admin', 'bureau.schedules.create', {
    agentName: 'planner',
    spec: '12h',
    input: 'the holder’s words',
  });
  return made['id'] as string;
}

/** A schedule of `actor`'s own, which fires only when it is told to. */
export async function ownSchedule(workspace: Workspace, actor: string): Promise<string> {
  const made = await bureau(workspace, actor, 'bureau.schedules.create', {
    agentName: 'planner',
    spec: '12h',
    input: 'plan',
  });
  return made['id'] as string;
}

export async function planId(workspace: Workspace): Promise<string> {
  const answered = await workspace.operation('admin', 'list');
  const listed = answered.result as { connections: { id: string; kind: string }[] };
  return listed.connections.find((connection) => connection.kind === 'plan')!.id;
}

/** Everything its owner reads of run `runId`, with what is particular to the home taken out. */
export async function readsOf(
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

/** What the run ended with, once it has. */
export async function outcome(workspace: Workspace, runId: string): Promise<string> {
  let ended = '';
  await waitUntil(async () => {
    const task = await workspace.host.bureau.tasks.get(runId);
    ended = JSON.stringify(task ?? {});
    return /"(completed|failed)"/u.test(ended);
  });
  return ended;
}
