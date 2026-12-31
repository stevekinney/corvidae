/**
 * How a run began is stored with the run, and a goal, a schedule and a workflow pass theirs to the
 * runs they start. The key in these tests has the administrator's own owner, so only what the start
 * recorded can tell the two apart.
 */
import { type AuthenticatedPrincipal, principalFromApiKey } from '@lostgradient/backchannel';
import type { GenerateFunction } from '@lostgradient/operative';
import { generateEncryptionKey } from '@lostgradient/cryptography';
import { waitUntil } from '@lostgradient/testing/wait-until';
import {
  approvalOnlyPolicy,
  createProcessLocalApprovalStateStore,
  createTool,
  createToolbox,
} from 'armorer';
import { afterEach, describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';

import type { AgentDefinitions } from './agent-catalog.ts';
import type { BureauContexts, ContextInputRequest } from './bureau-types/contexts.ts';
import type { Bureau } from './bureau-types/facade.ts';
import type { BureauTasks, StartTaskOptions } from './bureau-types/tasks.ts';
import type { SaysHowRunsBegin } from './run-starter.ts';
import { workflowFileDirectory } from './sources/workflow-file-directory.ts';
import { KNOWN_MODEL } from './testing/agent-file-fixtures.test-support.ts';
import { TASK_RECORD_KEY_PREFIX } from './task-registry.ts';
import { reviewedToolOperations } from './tool-operations.ts';
import {
  approvalOf,
  type ApprovalWorld,
  type ApprovalWorldOptions,
  chargesOnce,
  createApprovalWorld,
  DAY,
  decide,
  HOUR,
  memberOf,
  person,
  serveCallers,
} from './testing/expired-reviews.test-support.ts';
import { workflowFileText } from './testing/workflow-file-fixtures.test-support.ts';
import {
  CHECK,
  createCheckValidator,
  goalStatus,
  TERMINAL_STATUSES,
} from './testing/goal-fixtures.test-support.ts';

/**
 * Every call that starts work, sends words to a run, or changes what a schedule or a goal starts
 * later. `says` files hold the methods through `SaysHowRunsBegin`, so a call that leaves `startedBy`
 * out fails the type check, however its options are written (`leavesItOut`). The others
 * have no request of a caller behind them, for the reason given. The starts of Interborough's host
 * are listed in its `run-starts.test.ts`.
 */
const STARTING_CALL =
  /\b(?:(?:tasks|reviewedTasks|execution)[?!]?\s*\.\s*start|workflows[?!]?\s*\.\s*(?:start|signal|retryRun)|hooks[?!]?\s*\.\s*retryDelivery|goals[?!]?\s*\.\s*(?:create|update)|schedules[?!]?\s*\.\s*(?:create|createWorkflow|update|resume|unskip|runNow)|agents[?!]?\s*\.\s*try|contexts[?!]?\s*\.\s*(?:fork|input|resumeTurn))\(/g;
const STARTING_CALLS: Readonly<Record<string, { readonly count: number; readonly why: string }>> = {
  'http/a2a-request-handler.ts': { count: 1, why: 'says: a message sent to a running task' },
  'http/ag-ui-mount.ts': { count: 1, why: 'says: a message sent to a chat' },
  'http/ag-ui-thread-admission.ts': { count: 1, why: 'says: a turn on an idle chat' },
  'http/create-bureau-handler.ts': {
    count: 3,
    why: 'the host object passes the operation’s own request through',
  },
  'http/management/agent-definitions-operations.ts': { count: 1, why: 'says: a try of an agent' },
  'http/management/contexts-fork-operation.ts': { count: 1, why: 'says: a branch of a chat' },
  'http/management/contexts-input-operation.ts': {
    count: 1,
    why: 'says: words for a running turn',
  },
  'http/management/contexts-resume-turn-operation.ts': { count: 1, why: 'says: a resumed turn' },
  'http/management/goals-operations.ts': { count: 2, why: 'says: create and update' },
  'http/management/schedules-operations.ts': { count: 6, why: 'says: six writes of a schedule' },
  'http/management/hooks-operations.ts': { count: 1, why: 'says: a delivery sent again' },
  'http/management/workflows-operations.ts': {
    count: 3,
    why: 'says: a start, a signal and a retry',
  },
  'http/review-continuation.ts': {
    count: 1,
    why: 'says: what the run whose review is decided says',
  },
  'tool-operations.ts': { count: 2, why: 'says: a reviewed tool call, asked for or reserved' },
  'hooks/create-hooks.ts': {
    count: 1,
    why: 'an event starts it: the delivery says how the run it is about began',
  },
  'plugins/plugin-registry.ts': { count: 2, why: 'the code of a plugin starts it' },
  'tasks/engine-tasks.ts': { count: 1, why: 'an engine that asks for its own approvals runs it' },
  'weft-execution-driver.ts': { count: 1, why: 'a run handed over by such an engine' },
  'workflow-runtime.ts': { count: 1, why: 'the test start passes its own request on' },
  'workflow-tools.ts': {
    count: 2,
    why: 'an agent’s tool: the origin names its run, whose own record is read',
  },
};

function startingCallsIn(directory: string): Record<string, number> {
  const found: Record<string, number> = {};
  for (const file of readdirSync(directory, { recursive: true, encoding: 'utf8' })) {
    if (!file.endsWith('.ts') || /\.(?:test|bench|test-support|test-d|d)\.ts$/.test(file)) continue;
    // `temporal/` starts the engine's own workflows, which carry what they are handed.
    if (/^(?:test|testing|temporal)\//.test(file)) continue;
    const source = readFileSync(join(directory, file), 'utf8').replaceAll(
      /\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm,
      '',
    );
    const count = source.match(STARTING_CALL)?.length ?? 0;
    if (count > 0) found[file] = count;
  }
  return found;
}

it('every place that starts work is listed, with what says how it begins', () => {
  expect(startingCallsIn(import.meta.dir)).toEqual(
    Object.fromEntries(Object.entries(STARTING_CALLS).map(([file, { count }]) => [file, count])),
  );
});

/**
 * Never called: the type check reads it. Each call leaves out how the work begins, and fails, with
 * its options written in the call, spread into it or kept in a variable.
 */
const leavesItOut = (
  tasks: SaysHowRunsBegin<Pick<BureauTasks, 'start'>, 'start'>,
  contexts: SaysHowRunsBegin<Pick<BureauContexts, 'input'>, 'input'>,
  options: StartTaskOptions,
  request: ContextInputRequest,
): void => {
  // @ts-expect-error: no options.
  void tasks.start('payer', 'Hello');
  // @ts-expect-error: options written in the call.
  void tasks.start('payer', 'Hello', { principal: 'owner' });
  // @ts-expect-error: options in a variable.
  void tasks.start('payer', 'Hello', options);
  // @ts-expect-error: options spread into the call.
  void tasks.start('payer', 'Hello', { ...options });
  // @ts-expect-error: a request in a variable.
  void contexts.input('chat', request);
  void tasks.start('payer', 'Hello', { ...options, startedBy: undefined });
  void contexts.input('chat', { ...request, startedBy: 'api-key' });
};

it('a start that leaves out how it begins fails the type check, however its options are written', () => {
  expect(leavesItOut).toBeFunction();
});

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

const owner = 'owner:admin';
const callers = {
  key: memberOf('service', { method: 'api-key', owner, manages: true }),
  administrator: memberOf('admin', { owner, manages: true }),
};
/** The same two on a host with no workspace, which alone schedules workflows. */
const callersWithoutWorkspace: typeof callers = {
  key: principalFromApiKey({
    subject: 'service',
    scopes: [
      'bureau.schedules:read',
      'bureau.schedules:write',
      'bureau.workflows:write',
      'bureau.hooks:write',
    ],
  }),
  administrator: person as AuthenticatedPrincipal,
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

/** Runs the Bureau's timers as they are an hour from now, which fires an hourly schedule once. */
const anHourLater = (bureau: Bureau<AgentDefinitions>) => bureau.maintain(Date.now() + HOUR);

/** Each way a caller begins work. A try, which is on no list of tasks, answers its run's id. */
const STARTS: Readonly<
  Record<string, (served: Served, who: Who, bureau: Bureau<AgentDefinitions>) => Promise<unknown>>
> = {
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
  'a schedule': async (served, who, bureau) => {
    const created = await served.rpc(who, 'bureau.schedules.create', {
      agentName: 'payer',
      spec: '1h',
      input: 'Charge it',
    });
    expect(created.error).toBeUndefined();
    await anHourLater(bureau);
  },
  'a workflow': async (served, who) => {
    const started = await served.rpc(who, 'bureau.workflows.start', { id: 'digest' });
    expect(started.error).toBeUndefined();
  },
  'a workflow that a signal starts': async (served, who) => {
    const signaled = await served.rpc(who, 'bureau.workflows.signal', { name: 'go' });
    expect(signaled.result.started).toHaveLength(1);
  },
  'a run of a schedule the administrator made, asked for ahead of its time': async (
    served,
    who,
  ) => {
    const created = await served.rpc('administrator', 'bureau.schedules.create', {
      agentName: 'payer',
      spec: '30d',
      input: 'Charge it',
    });
    const { id: scheduleId } = created.result;
    const started = await served.rpc(who, 'bureau.schedules.runnow', { scheduleId });
    expect(started.result.outcome).toBe('started');
  },
  'a try of an agent': async (served, who) => {
    const tried = await served.rpc(who, 'bureau.agents.try', {
      definition: { model: KNOWN_MODEL, tools: ['charge-card'], instructions: 'Charge.' },
      message: 'Charge it',
    });
    expect(tried.error).toBeUndefined();
    return tried.result.taskId;
  },
};

/** Charges as {@link chargesOnce} does, and lets a message that says otherwise pass uncharged. */
const chargesWhenAsked = (): GenerateFunction => {
  const charge = chargesOnce();
  return async (context) => {
    const asked = context.conversation.getMessages().findLast((message) => message.role === 'user');
    return asked?.content === 'Hello' ? { content: 'Hello.', toolCalls: [] } : charge(context);
  };
};

/** `kind: 'file'` is an agent whose tools a chat's permission mode covers. */
async function open(
  options: Pick<ApprovalWorldOptions, 'generate' | 'kind' | 'bureauOptions'> = {},
): Promise<{ world: ApprovalWorld; bureau: Bureau<AgentDefinitions> }> {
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
  await writeFile(
    join(workflows, 'on-go.json'),
    workflowFileText('on-go', {
      agent: 'payer',
      trigger: { kind: 'signal', name: 'go' },
      steps: [
        { kind: 'activity', handler: 'agent', input: { agent: 'payer', message: 'Charge it' } },
      ],
    }),
  );
  const world = await createApprovalWorld({
    kind: options.kind ?? 'code',
    authority: async (run) =>
      run.startedBy === undefined
        ? undefined
        : { mayAnswer: () => true, lifetimeMilliseconds: DAY },
    ...(options.generate === undefined ? {} : { generate: options.generate }),
    bureauOptions: {
      validators: [createCheckValidator()],
      workflowSource: workflowFileDirectory(workflows, { watch: false }),
      ...options.bureauOptions,
    },
  });
  cleanups.push(() => world.dispose());
  return { world, bureau: await world.open() };
}

const serve = (
  bureau: Bureau<AgentDefinitions>,
  as: typeof callers = callers,
  a2aAgents: readonly string[] = [],
): Served => serveCallers(bureau, as, { publicUrl: 'http://localhost', a2aAgents });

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
        const served = serve(bureau, callers, ['payer']);

        const started = await start(served, who, bureau);
        const runId = typeof started === 'string' ? started : await theRun(bureau);

        expect(await bureau.internals.runStarter(runId)).toBe(starter);
        if (!ASKS_IN_REVIEWS.has(what)) return;
        const { id } = await theReview(bureau);
        const read = await served.rpc('administrator', 'bureau.reviews.get', { id });
        expect(read.result).toMatchObject({ id });
        // An AG-UI run is a chat's and an A2A message a task's, and the review of one a caller began
        // says so.
        const caller = new Map<string, object>([
          ['an AG-UI run', { chat: true }],
          ['an A2A message', { task: true }],
          ['a schedule', {}],
        ]).get(what);
        expect(read.result.caller).toEqual(starter === undefined ? undefined : caller);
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

  for (const [who, starter] of [
    ['key', 'api-key'],
    ['administrator', undefined],
  ] as const) {
    it(`is kept for a stopped turn the ${who} resumes`, async () => {
      const generate = chargesWhenAsked();
      const { bureau } = await open({
        kind: 'file',
        generate: async (context) => {
          const { ids, messages } = context.conversation.current;
          const last = ids.at(-1) ?? '';
          if (last.endsWith(':continuation')) return { content: 'Done.', toolCalls: [] };
          // The turn charges, and fails before it says so.
          if (messages[last]?.toolResult !== undefined) throw new Error('the model failed');
          return generate(context);
        },
      });
      const served = serve(bureau);
      const contextId = await chatAllowingEverything(bureau, served);
      const { id: failed } = await bureau.tasks.start('payer', 'Charge it', {
        principal: owner,
        contextId,
      });
      await waitUntil(
        async () => {
          const session = await bureau.contexts.get(contextId);
          const record = await bureau.internals.taskRegistry.record(failed);
          return record?.settled !== undefined && session?.metadata['lastRunId'] === failed;
        },
        { message: 'the turn to fail' },
      );

      const { result, error } = await served.rpc(who, 'bureau.contexts.resumeturn', {
        contextId,
        commandId: 'resume-1',
        runId: failed,
      });

      expect(error).toBeUndefined();
      expect(await bureau.internals.runStarter(result.runId)).toBe(starter);
    });

    it(`is kept for the run that goes on after a review of a run the ${who} began`, async () => {
      const { bureau } = await open();
      const served = serve(bureau);
      const response = await served.post(
        who,
        '/ag-ui/agents/payer/run',
        agUiInput('thread-1', 'ag-ui-1'),
        { accept: 'text/event-stream' },
      );
      void response.text().catch(() => undefined);
      const { id } = await theReview(bureau);

      const decided = await served.rpc('administrator', 'bureau.reviews.resolve', {
        id,
        decision: 'approve',
      });

      expect(decided.result.continuation.status).toBe('started');
      const { runId } = decided.result.continuation;
      expect(await bureau.internals.runStarter(runId)).toBe(starter);
    });
  }

  for (const [whose, begins, sends, starter] of [
    ['a key began', 'key', false, 'api-key'],
    ['a person began', 'administrator', false, undefined],
    ['a person began and a key sent more to', 'administrator', true, 'api-key'],
  ] as const) {
    it(`is kept for the run that goes on after a chat answers the approval of a run ${whose}`, async () => {
      const goOn = Promise.withResolvers<void>();
      const { bureau } = await open({
        generate: async ({ conversation }) => {
          await goOn.promise;
          const messages = conversation.getMessages();
          const said = messages.findLast((message) => message.role === 'user')?.content;
          const asked = messages.some((message) => message.toolCall !== undefined);
          if (asked || (sends && said !== 'Charge more')) {
            return { content: 'Done.', toolCalls: [] };
          }
          const call = { id: 'charge-1', name: 'charge-card', arguments: { cents: 1 } };
          return { content: 'Asking first.', toolCalls: [call] };
        },
      });
      const served = serve(bureau);
      const headers = { accept: 'text/event-stream' };
      const path = '/ag-ui/agents/payer/run';
      const started = await served.post(begins, path, agUiInput('thread-1', 'ag-ui-1'), headers);
      void started.text().catch(() => undefined);
      const runId = await theRun(bureau);
      if (sends) {
        const sent = await served.rpc('key', 'bureau.contexts.input', {
          contextId: 'thread-1',
          input: { id: 'more-1', payload: 'Charge more' },
        });
        expect(sent.error).toBeUndefined();
      }
      goOn.resolve();
      const { id } = await theReview(bureau);
      // The chat answers once the run has written what it asks into it.
      await waitUntil(
        async () => {
          const chat = await bureau.contexts.get('thread-1');
          return JSON.stringify(chat?.conversationHistory).includes('charge-1');
        },
        { message: 'the chat to hold the call' },
      );

      const resumed = await served.post(
        'administrator',
        path,
        {
          ...agUiInput('thread-1', 'ag-ui-2'),
          messages: [],
          resume: [{ interruptId: id, status: 'resolved', payload: { decision: 'approve' } }],
        },
        headers,
      );

      expect(resumed.status).toBe(200);
      expect(await resumed.text()).toContain('RUN_FINISHED');
      const page = await bureau.internals.taskRegistry.enumerate({ limit: 20, offset: 0 });
      const next = page.tasks.filter((task) => task.id !== runId);
      expect(next).toHaveLength(1);
      expect(await bureau.internals.runStarter(next[0]!.id)).toBe(starter);
    });
  }

  it('is kept for a tool request a key makes, which a person reviews', async () => {
    const store = createProcessLocalApprovalStateStore();
    const adjust = createTool({
      namespace: 'inventory',
      name: 'adjust',
      version: '1.0.0',
      description: 'Adjust stock',
      input: z.strictObject({ intentId: z.string(), itemId: z.string() }),
      policy: approvalOnlyPolicy(() => ({ decision: 'approval', reason: 'Review it' })),
      execute: async ({ itemId }) => ({ itemId }),
    });
    const reviewed = reviewedToolOperations(
      createToolbox([adjust], {
        approvalSecret: 'reviewed-secret',
        approvalStateStore: store,
        approvalPolicy: { mode: 'always' },
      }),
      [
        {
          tool: adjust.id,
          agent: 'inventory-adjust',
          request: 'inventory.adjust.request',
          get: 'inventory.adjust.get',
          intentId: 'intentId',
          outputSchema: z.strictObject({ itemId: z.string() }),
          effectSchema: z.strictObject({ kind: z.literal('inventory') }),
          intents: {
            prepare: async ({ runId }) => ({ intentId: runId, itemId: 'one' }),
            readRun: async () => ({ itemId: 'one' }),
            read: async () => ({ itemId: 'one' }),
            effect: async () => ({ kind: 'inventory' }),
          },
          access: {
            requestScopes: ['inventory:write'],
            readScopes: ['inventory:read'],
            mayRead: () => true,
            mayDecide: () => true,
          },
          mcpExposable: false,
        },
      ],
      {
        approvalStateStore: store,
        requestContext: () => ({
          authority: {
            principalId: 'requester',
            tenantId: 'fixture',
            ownerId: 'fixture',
            capabilities: [],
            authorizationRevision: '1',
          },
        }),
      },
    );
    const { bureau } = await open({
      bureauOptions: {
        agents: reviewed.agents,
        reviewPolicy: reviewed.reviewPolicy,
        requestAuthorityValidator: () => true,
      },
    });
    const served = serveCallers(
      bureau,
      { key: principalFromApiKey({ subject: 'service', scopes: ['inventory:write'] }) },
      { operations: reviewed.operations },
    );

    const requested = await served.rpc('key', 'inventory.adjust.request', {
      commandId: 'one',
      itemId: 'one',
    });

    expect(requested.error).toBeUndefined();
    const { runId } = await theReview(bureau);
    // The record says it, and not only the key's owner, which could say it too.
    const record = await bureau.internals.taskRegistry.record(runId);
    expect(record?.startedBy).toBe('api-key');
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

/** A chat of the administrator's that is set to allow everything. */
async function chatAllowingEverything(
  bureau: Bureau<AgentDefinitions>,
  served: Served,
): Promise<string> {
  const greeted = await bureau.tasks.start('payer', 'Hello', { principal: owner });
  await greeted.result();
  await allowEverything(served, greeted.contextId);
  return greeted.contextId;
}

async function allowEverything(served: Served, contextId: string): Promise<void> {
  const steered = await served.rpc('administrator', 'bureau.contexts.steer', {
    contextId,
    commandId: 'allow',
    permissionMode: 'allow-all',
  });
  expect(steered).toMatchObject({ result: { outcome: 'accepted' } });
}

describe('a schedule', () => {
  const WORKFLOW = { workflowType: 'digest', workflowInput: null, spec: '30d' };
  const AGENT = { agentName: 'payer', input: 'Charge it', spec: '30d' };

  async function opened() {
    const { bureau } = await open();
    return { bureau, served: serve(bureau, callersWithoutWorkspace, ['payer']) };
  }

  /** Makes a schedule as the administrator, and answers its id. */
  async function made(served: Served, target: object): Promise<string> {
    const created = await served.rpc('administrator', 'bureau.schedules.create', target);
    expect(created.error).toBeUndefined();
    return created.result.id;
  }

  /** Calls a schedule operation as `who` at the schedule's current revision. */
  async function change(
    served: Served,
    who: Who,
    operation: string,
    scheduleId: string,
    input: object = {},
  ) {
    const read = await served.rpc(who, 'bureau.schedules.get', { scheduleId });
    const answered = await served.rpc(who, `bureau.schedules.${operation}`, {
      scheduleId,
      expectedRevision: read.result.revision,
      ...input,
    });
    expect(answered.error).toBeUndefined();
    return read.result;
  }

  /** How a run of the schedule begins when the administrator asks for one, which adds no mark. */
  async function marked(bureau: Bureau<AgentDefinitions>, served: Served, scheduleId: string) {
    const started = await served.rpc('administrator', 'bureau.schedules.runnow', { scheduleId });
    expect(started.result.outcome).toBe('started');
    return bureau.internals.runStarter(await theRun(bureau));
  }

  for (const [who, asks] of [
    ['key', true],
    ['administrator', false],
  ] as const) {
    it(`the ${who} edits ${asks ? 'asks' : 'does not ask'} in a chat that allows everything`, async () => {
      const { world, bureau } = await open({ kind: 'file', generate: chargesWhenAsked() });
      const served = serve(bureau);
      const sessionId = await chatAllowingEverything(bureau, served);
      const scheduleId = await made(served, { ...AGENT, input: 'Hello', sessionId });

      await change(served, who, 'update', scheduleId, { input: 'Charge it', spec: '1h' });
      await anHourLater(bureau);

      await waitUntil(() => world.charges.length + bureau.reviews.list().length > 0, {
        message: 'the charge, or the approval',
      });
      if (!asks) {
        expect(bureau.reviews.list()).toEqual([]);
        return;
      }
      expect(world.charges).toEqual([]);
      const { runId } = await theReview(bureau);
      expect(await bureau.internals.runStarter(runId)).toBe('api-key');
    });
  }

  for (const [what, target, input] of [
    ['the text of an agent’s runs', AGENT, { spec: '30d', input: 'Charge again' }],
    ['when an agent runs', AGENT, { spec: '20d' }],
    ['when a workflow runs', WORKFLOW, { spec: '20d' }],
    ['what a workflow is given', WORKFLOW, { spec: '30d', workflowInput: { a: 1 } }],
    ['an agent to a workflow', AGENT, { ...WORKFLOW }],
    ['a workflow to an agent', WORKFLOW, { ...AGENT }],
  ] as const) {
    it(`counts as a key’s once a key changes ${what}, whoever edits it afterward`, async () => {
      const { bureau, served } = await opened();
      const scheduleId = await made(served, target);

      await change(served, 'key', 'update', scheduleId, input);
      await change(served, 'administrator', 'update', scheduleId, {
        spec: '10d',
        description: 'Mine',
      });

      expect(await marked(bureau, served, scheduleId)).toBe('api-key');
    });

    it(`stays a person’s when the administrator changes ${what}`, async () => {
      const { bureau, served } = await opened();
      const scheduleId = await made(served, target);

      await change(served, 'administrator', 'update', scheduleId, input);

      expect(await marked(bureau, served, scheduleId)).toBeUndefined();
    });
  }

  for (const [kind, target] of [
    ['an agent', AGENT],
    ['a workflow', WORKFLOW],
  ] as const) {
    it(`of ${kind} counts as a key’s once a key resumes it, and keeps its cadence`, async () => {
      const { bureau, served } = await opened();
      const scheduleId = await made(served, target);
      const before = await change(served, 'administrator', 'pause', scheduleId);

      await change(served, 'key', 'resume', scheduleId);

      const after = await served.rpc('administrator', 'bureau.schedules.get', { scheduleId });
      expect(after.result).toMatchObject({ status: 'active', intervalMs: before.intervalMs });
      expect(await marked(bureau, served, scheduleId)).toBe('api-key');
    });

    it(`of ${kind} stays a key’s when a person writes what it is given after a key did`, async () => {
      const { bureau, served } = await opened();
      const scheduleId = await made(served, target);
      const given = (text: string) => ({
        spec: '30d',
        ...(target === AGENT ? { input: text } : { workflowInput: { text } }),
      });

      await change(served, 'key', 'update', scheduleId, given('By a key'));
      await change(served, 'administrator', 'update', scheduleId, given('By a person'));

      expect(await marked(bureau, served, scheduleId)).toBe('api-key');
    });

    it(`of ${kind} counts as a key’s once a key takes back a skip`, async () => {
      const { bureau, served } = await opened();
      const scheduleId = await made(served, target);
      const read = await served.rpc('administrator', 'bureau.schedules.get', { scheduleId });
      const occurrence = read.result.nextFireAt;
      await change(served, 'administrator', 'skipnext', scheduleId);

      await change(served, 'key', 'unskip', scheduleId, { occurrence });

      const after = await served.rpc('administrator', 'bureau.schedules.get', { scheduleId });
      expect(after.result).toMatchObject({ nextFireAt: occurrence, skippedOccurrences: [] });
      expect(await marked(bureau, served, scheduleId)).toBe('api-key');
    });

    it(`of ${kind} stays a person’s when a key reads, skips and pauses it`, async () => {
      const { bureau, served } = await opened();
      const scheduleId = await made(served, target);

      await served.rpc('key', 'bureau.schedules.list', {});
      await change(served, 'key', 'skipnext', scheduleId);
      await change(served, 'key', 'pause', scheduleId);
      await change(served, 'administrator', 'resume', scheduleId);

      expect(await marked(bureau, served, scheduleId)).toBeUndefined();
    });
  }

  it('counts as a key’s once a key resumes it on a host with a workspace', async () => {
    const workspace = {
      workspaceId: 'workspace',
      resolveMembership: async ({ subject }: Pick<AuthenticatedPrincipal, 'subject'>) =>
        (subject === 'service' ? callers.key : callers.administrator).workspace ?? null,
      resolveOwnerMembership: async () => callers.administrator.workspace ?? null,
    };
    const { bureau } = await open({ bureauOptions: { workspace } });
    const served = serveCallers(bureau, callers, { publicUrl: 'http://localhost', workspace });
    const scheduleId = await made(served, AGENT);
    await change(served, 'administrator', 'pause', scheduleId);

    await change(served, 'key', 'resume', scheduleId);

    expect(await marked(bureau, served, scheduleId)).toBe('api-key');
  });

  it('a key edits has its run counted as a key’s after the schedule is canceled', async () => {
    const { bureau, served } = await opened();
    const scheduleId = await made(served, WORKFLOW);
    await change(served, 'key', 'update', scheduleId, { spec: '20d' });
    const started = await served.rpc('administrator', 'bureau.schedules.runnow', { scheduleId });
    const instance: string = started.result.taskId;
    expect(await bureau.internals.runStarter(instance)).toBe('api-key');

    await change(served, 'administrator', 'cancel', scheduleId);

    // Its later steps begin as the instance does.
    expect(await bureau.internals.runStarter(instance)).toBe('api-key');
    expect(await bureau.internals.runStarter(await theRun(bureau))).toBe('api-key');
  });
});

/** Work a person made: how a run of it begins is up to who sets it off. */
describe('work a person made that is set off', () => {
  const SCHEDULES = {
    'a schedule of a workflow': { workflowType: 'digest', workflowInput: null, spec: '30d' },
    'a schedule of an agent': { agentName: 'payer', input: 'Charge it', spec: '30d' },
  } as const;
  const SETTERS = [
    ['key', 'api-key'],
    ['administrator', undefined],
  ] as const;

  /** The run of the step an instance took last. */
  async function stepRun(bureau: Bureau<AgentDefinitions>, taken = 0): Promise<string> {
    let steps: string[] = [];
    await waitUntil(
      async () => {
        const page = await bureau.internals.taskRegistry.enumerate({ limit: 20, offset: 0 });
        steps = page.tasks.map(({ id }) => id).filter((id) => id.startsWith('workflow-agent-'));
        return steps.length > taken;
      },
      { message: 'the step to run' },
    );
    return steps[0]!;
  }

  async function reaches(bureau: Bureau<AgentDefinitions>, runId: string, status: string) {
    await waitUntil(
      async () => {
        const run = await bureau.workflows!.getRun(runId);
        return run?.status === status;
      },
      { message: `the instance to be ${status}` },
    );
  }

  /** Runs a schedule the administrator made ahead of its time, as `who`, and answers the run's id. */
  async function runNow(served: Served, who: Who, target: object): Promise<string> {
    const created = await served.rpc('administrator', 'bureau.schedules.create', target);
    expect(created.error).toBeUndefined();
    const { id: scheduleId } = created.result;
    const started = await served.rpc(who, 'bureau.schedules.runnow', { scheduleId });
    expect(started.result.outcome).toBe('started');
    return started.result.taskId;
  }

  for (const [who, starter] of SETTERS) {
    for (const [what, target] of Object.entries(SCHEDULES)) {
      it(`is the ${who}’s run of ${what} asked for ahead of its time, also after a restart`, async () => {
        const { world, bureau } = await open();
        const runId = await runNow(serve(bureau, callersWithoutWorkspace, ['payer']), who, target);
        const asks = 'agentName' in target ? runId : await stepRun(bureau);
        expect(await bureau.internals.runStarter(runId)).toBe(starter);
        expect(await bureau.internals.runStarter(asks)).toBe(starter);

        const reopened = await world.open();

        expect(await reopened.internals.runStarter(runId)).toBe(starter);
        expect(await reopened.internals.runStarter(asks)).toBe(starter);
      });
    }

    it(`is the ${who}’s run of a schedule when the Bureau stops before it records the task`, async () => {
      const { world, bureau } = await open();
      const served = serve(bureau, callersWithoutWorkspace, ['payer']);
      const runId = await runNow(served, who, SCHEDULES['a schedule of an agent']);
      await theReview(bureau);
      const kv = bureau.internals.kv!;
      const [at] = await kv.list(TASK_RECORD_KEY_PREFIX);
      await kv.delete(at!);

      const reopened = await world.open();

      expect(await reopened.internals.runStarter(runId)).toBe(starter);
    });

    it(`is the ${who}’s run once the ${who} retries one that failed, also after a restart`, async () => {
      let fails = true;
      const { world, bureau } = await open({
        generate: async () => {
          if (fails) throw new Error('the model failed');
          return { content: 'Done.', toolCalls: [] };
        },
      });
      const served = serve(bureau, callersWithoutWorkspace, ['payer']);
      const started = await served.rpc('administrator', 'bureau.workflows.start', { id: 'digest' });
      const { runId } = started.result;
      await reaches(bureau, runId, 'failed');
      const failed = await stepRun(bureau);
      expect(await bureau.internals.runStarter(runId)).toBeUndefined();

      fails = false;
      const retried = await served.rpc(who, 'bureau.workflows.runs.retry', { runId });

      expect(retried.error).toBeUndefined();
      await reaches(bureau, runId, 'completed');
      const again = await stepRun(bureau, 1);
      expect(again).not.toBe(failed);
      for (const opened of [bureau, await world.open()]) {
        expect(await opened.internals.runStarter(runId)).toBe(starter);
        expect(await opened.internals.runStarter(again)).toBe(starter);
        expect(await opened.internals.runStarter(failed)).toBeUndefined();
      }
    });

    it(`is the ${who}’s run of a workflow a hook starts for a run the ${who} began`, async () => {
      const { world, bureau, served, hookId } = await openWithHook();

      const { result } = await bureau.tasks
        .start('payer', 'Hello', { principal: owner, startedBy: starter })
        .then(async (run) => ({ result: await run.result() }));
      expect(result.content).toBe('Hello.');

      const runId = await startedByHook(served, hookId);
      for (const opened of [bureau, await world.open()]) {
        expect(await opened.internals.runStarter(runId)).toBe(starter);
      }
    });

    it(`is the ${who}’s run of a workflow a hook starts once the ${who} sends its delivery again`, async () => {
      const { world, bureau, served, hookId } = await openWithHook();
      const paused = async (state: 'pause' | 'resume') => {
        const read = await served.rpc('administrator', 'bureau.workflows.get', { id: 'digest' });
        const changed = await served.rpc('administrator', `bureau.workflows.${state}`, {
          id: 'digest',
          expectedHash: read.result.hash,
        });
        expect(changed.error).toBeUndefined();
      };
      await paused('pause');
      const run = await bureau.tasks.start('payer', 'Hello', { principal: owner });
      await run.result();
      const { id: deliveryId } = await settledDelivery(served, hookId, 'failed');
      await paused('resume');

      const retried = await served.rpc(who, 'bureau.hooks.deliveries.retry', {
        hookId,
        deliveryId,
      });

      expect(retried.result.status).toBe('delivered');
      const runId = await startedByHook(served, hookId);
      for (const opened of [bureau, await world.open()]) {
        expect(await opened.internals.runStarter(runId)).toBe(starter);
      }
    });
  }

  /** The hook's one delivery, once it is `status`. */
  async function settledDelivery(served: Served, hookId: string, status: string) {
    let found: { id: string; attempts: { receipt?: { runId: string } }[] } | undefined;
    await waitUntil(
      async () => {
        const listed = await served.rpc('administrator', 'bureau.hooks.deliveries', { hookId });
        found = listed.result.deliveries.find(
          (delivery: { status: string }) => delivery.status === status,
        );
        return found !== undefined;
      },
      { message: `the delivery to be ${status}` },
    );
    return found!;
  }

  /** The instance the hook started. */
  async function startedByHook(served: Served, hookId: string): Promise<string> {
    const { attempts } = await settledDelivery(served, hookId, 'delivered');
    return attempts.at(-1)!.receipt!.runId;
  }

  /** A Bureau whose administrator made a hook that starts a workflow when a run ends. */
  async function openWithHook() {
    const { world, bureau } = await open({
      generate: chargesWhenAsked(),
      bureauOptions: { hooks: {}, answerEncryption: { current: await generateEncryptionKey() } },
    });
    const served = serve(bureau, callersWithoutWorkspace, ['payer']);
    const hook = await bureau.hooks!.create({
      action: { type: 'start-workflow', workflowId: 'digest' },
      events: ['run.settled'],
    });
    return { world, bureau, served, hookId: hook.id };
  }
});

describe('a goal', () => {
  for (const [who, starter] of [
    ['key', 'api-key'],
    ['administrator', undefined],
  ] as const) {
    it(`the ${who} edits has its later attempts begun by ${starter === undefined ? 'a person' : 'a key'}`, async () => {
      // The first attempt has ended and its check waits, so the goal's chat is there to set.
      const checking = Promise.withResolvers<void>();
      const edited = Promise.withResolvers<void>();
      const { world, bureau } = await open({
        kind: 'file',
        generate: chargesWhenAsked(),
        bureauOptions: {
          validators: [
            createCheckValidator({
              before: async () => {
                checking.resolve();
                await edited.promise;
              },
            }),
          ],
        },
      });
      const served = serve(bureau);
      const created = await served.rpc('administrator', 'bureau.goals.create', {
        agentName: 'payer',
        prompt: 'Hello',
        identity: { name: 'goal', version: '1' },
        validator: CHECK,
        bounds: { maximumAttempts: 3, maximumTotalSteps: 10 },
        retryPolicy: { retryOn: ['validator-fail-retryable'] },
        idempotencyKey: 'goal-1',
      });
      const { goalRunId } = created.result.goal;
      await checking.promise;
      const attempt = await theRun(bureau);
      const checked = await bureau.goals.get(goalRunId);
      await allowEverything(served, checked!.attempts[0]!.sessionId);

      const edit = async (editor: Who, change: object) => {
        const read = await served.rpc(editor, 'bureau.goals.get', { goalRunId });
        const answered = await served.rpc(editor, 'bureau.goals.update', {
          goalRunId,
          expectedRevision: read.result.revision,
          ...change,
        });
        expect(answered.result.outcome).toBe('updated');
      };
      await edit(who, { prompt: 'Charge it' });
      await edit('administrator', { maximumAttempts: 2 });
      edited.resolve();

      await waitUntil(
        async () => {
          const status = await goalStatus(bureau, goalRunId);
          return TERMINAL_STATUSES.some((terminal) => terminal === status);
        },
        { message: 'the goal to end' },
      );
      const goal = await bureau.goals.get(goalRunId);
      const second = goal!.attempts[1]!.runId;
      expect(await bureau.internals.runStarter(second)).toBe(starter);
      // The attempt that was running when the goal changed is still the administrator's.
      expect(await bureau.internals.runStarter(attempt)).toBeUndefined();
      expect(world.charges).toEqual([]);
    });
  }
});
