/**
 * How a run began is stored with the run, and a goal, a schedule and a workflow pass theirs to the
 * runs they start. The key in these tests has the administrator's own owner, so only what the start
 * recorded can tell the two apart.
 */
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { AgentDefinitions } from './agent-catalog.ts';
import type { Bureau } from './bureau-types/facade.ts';
import { workflowFileDirectory } from './sources/workflow-file-directory.ts';
import {
  approvalOf,
  type ApprovalWorld,
  createApprovalWorld,
  DAY,
  decide,
  memberOf,
  serveCallers,
} from './testing/approval-authority.test-support.ts';
import { workflowFileText } from './testing/workflow-file-fixtures.test-support.ts';
import { CHECK, createCheckValidator } from './testing/goal-fixtures.test-support.ts';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

const owner = 'owner:admin';
const callers = {
  key: memberOf('service', { method: 'api-key', owner, manages: true }),
  administrator: memberOf('admin', { owner, manages: true }),
};
type Who = keyof typeof callers;
type Served = ReturnType<typeof serveCallers>;

const agUiInput = (threadId: string, runId: string) => ({
  threadId,
  runId,
  messages: [{ id: `message-${runId}`, role: 'user', content: 'Charge it' }],
  tools: [],
  context: [],
  state: {},
  forwardedProps: {},
});

/** Each way a caller begins work, and whether the run is the caller's own start or one it caused. */
const STARTS: Readonly<Record<string, (served: Served, who: Who) => Promise<unknown>>> = {
  'an A2A message': async (served, who) =>
    served.post(
      who,
      '/a2a/payer',
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'SendMessage',
        params: {
          message: { messageId: 'm-1', role: 'ROLE_USER', parts: [{ text: 'Charge it' }] },
          configuration: { returnImmediately: true },
        },
      },
      { 'A2A-Version': '1.0' },
    ),
  'an AG-UI run': async (served, who) => {
    const response = await served.post(
      who,
      '/ag-ui/agents/payer/run',
      agUiInput('thread-1', 'ag-ui-1'),
      { accept: 'text/event-stream' },
    );
    void response.text().catch(() => undefined);
    return response;
  },
  'a goal': async (served, who) => {
    const created = await served.rpc(who, 'bureau.goals.create', {
      agentName: 'payer',
      prompt: 'Charge it',
      identity: { name: 'goal', version: '1' },
      validator: CHECK,
      bounds: { maximumAttempts: 1, maximumTotalSteps: 10 },
      idempotencyKey: 'goal-1',
    });
    expect(created.error).toBeUndefined();
  },
  'a schedule': async (served, who) => {
    const created = await served.rpc(who, 'bureau.schedules.create', {
      agentName: 'payer',
      spec: '1s',
      input: 'Charge it',
    });
    expect(created.error).toBeUndefined();
  },
  'a workflow': async (served, who) => {
    const started = await served.rpc(who, 'bureau.workflows.start', { id: 'digest' });
    expect(started.error).toBeUndefined();
  },
};

async function open(): Promise<{ world: ApprovalWorld; bureau: Bureau<AgentDefinitions> }> {
  const directory = await mkdtemp(join(tmpdir(), 'bureau-run-starter-'));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const workflows = join(directory, 'workflows');
  await mkdir(workflows);
  await writeFile(
    join(workflows, 'digest.json'),
    workflowFileText('digest', {
      agent: 'payer',
      trigger: { kind: 'schedule', spec: '30d' },
      steps: [
        { kind: 'activity', handler: 'agent', input: { agent: 'payer', message: 'Charge it' } },
      ],
    }),
  );
  const world = await createApprovalWorld({
    authority: async (run) =>
      run.startedBy === undefined
        ? undefined
        : { mayAnswer: () => true, lifetimeMilliseconds: DAY },
    bureauOptions: {
      validators: [createCheckValidator()],
      workflowSource: workflowFileDirectory(workflows, { watch: false }),
    },
  });
  cleanups.push(() => world.dispose());
  return { world, bureau: await world.open() };
}

const serve = (bureau: Bureau<AgentDefinitions>): Served =>
  serveCallers(bureau, callers, {
    publicUrl: 'http://localhost',
    a2aAgents: ['payer'],
  });

/** The one review waiting, once a run asks. */
async function theReview(bureau: Bureau<AgentDefinitions>) {
  await waitUntil(() => bureau.reviews.list().length > 0, { message: 'the approval' });
  return bureau.reviews.list()[0]!;
}

/** The first run of the agent, once one is recorded. */
async function theRun(bureau: Bureau<AgentDefinitions>): Promise<string> {
  let id: string | undefined;
  await waitUntil(
    async () => {
      const page = await bureau.internals.taskRegistry.enumerate({ limit: 20, offset: 0 });
      id = page.tasks.find((task) => task.agentName === 'payer')?.id;
      return id !== undefined;
    },
    { message: 'the run to be recorded' },
  );
  return id!;
}

// The approval of a goal's attempt or a workflow's step is no review of its own.
const ASKS_IN_REVIEWS: ReadonlySet<string> = new Set([
  'an A2A message',
  'an AG-UI run',
  'a schedule',
]);

describe('how a run began', () => {
  for (const [what, start] of Object.entries(STARTS)) {
    // A2A has no person: whoever reaches it is a caller, with a key or on a host that needs none.
    const unkeyed = what === 'an A2A message' ? 'a2a' : undefined;
    for (const [who, starter] of [
      ['key', 'api-key'],
      ['administrator', unkeyed],
    ] as const) {
      it(`is kept for ${what} the ${who} began`, async () => {
        const { bureau } = await open();
        const served = serve(bureau);

        await start(served, who);

        expect(await bureau.internals.runStarter(await theRun(bureau))).toBe(starter);
        if (!ASKS_IN_REVIEWS.has(what)) return;
        const { id } = await theReview(bureau);
        const read = await served.rpc('administrator', 'bureau.reviews.get', { id });
        expect(read.result).toMatchObject({ id });
        expect(read.result.caller).toEqual(starter === undefined ? undefined : {});
      });
    }
  }

  it('is each run’s own in a chat a person and a key both use', async () => {
    const { bureau } = await open();
    const served = serve(bureau);
    const theirs = await bureau.tasks.start('payer', 'Charge it', { principal: owner });
    const asked = await approvalOf(bureau, theirs.id);
    await decide(bureau, asked.id, callers.administrator);
    const response = await served.post(
      'key',
      '/ag-ui/agents/payer/run',
      agUiInput(theirs.contextId, 'ag-ui-2'),
      { accept: 'text/event-stream' },
    );
    void response.text().catch(() => undefined);

    const { runId } = await theReview(bureau);

    expect(await bureau.internals.runStarter(runId)).toBe('api-key');
    expect(await bureau.internals.runStarter(theirs.id)).toBeUndefined();
  });

  it('is there when the Bureau stops right after the start', async () => {
    const { world, bureau } = await open();
    const { id } = await bureau.tasks.start('payer', 'Charge it', {
      principal: owner,
      startedBy: 'api-key',
    });

    const reopened = await world.open();

    expect(await reopened.internals.runStarter(id)).toBe('api-key');
    const record = await reopened.internals.taskRegistry.record(id);
    expect(record?.startedBy).toBe('api-key');
  });
});
