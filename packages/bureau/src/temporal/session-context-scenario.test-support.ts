import assert from 'node:assert/strict';

import { createBureau, type AgentExecutionReference } from '@lostgradient/bureau';
import {
  createTemporalBureauExecution,
  createTemporalSessionActivities,
} from '@lostgradient/bureau/temporal';
import type { GenerateFunction } from '@lostgradient/operative';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { DefaultLogger, Runtime, Worker } from '@temporalio/worker';
import { createTool, createToolbox, type ToolRequestContext } from 'armorer';
import { z } from 'zod';

const workflowsPath = process.argv[2];
assert(workflowsPath);
Runtime.install({ logger: new DefaultLogger('ERROR') });
const environment = await TestWorkflowEnvironment.createLocal();
const taskQueue = 'corvidae-bureau-contexts';
const scope = 'corvidae-contexts';
const principal = 'operator';
const contextPattern = /^bureau-[0-9a-f]{64}(?:-[^@]+)?$/;

/** The rows each first step was asked to answer, by the text of its latest user row. */
const requests = new Map<string, { id: string; role: string; content: unknown }[]>();
/** Every user text a step was given, by agent, in delivery order. */
const delivered: string[] = [];
/** The authority each `record_authority` call ran under. */
const authorities: { value: string; revision: string | undefined }[] = [];
const checks = { host: true, worker: true };

function text(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part: { type?: string; text?: string }) => (part.type === 'text' ? part.text : ''))
      .join('');
  }
  return '';
}

/** Echoes the latest user row; `tool:<value>` first records the authority it runs under. */
const echo: GenerateFunction = async ({ conversation, step }) => {
  const messages = conversation.getMessages({ includeHidden: true });
  const latest = messages.findLast((message) => message.role === 'user');
  const said = text(latest?.content);
  if (step === 0) {
    requests.set(
      said,
      messages.map(({ id, role, content }) => ({ id, role, content })),
    );
    for (const message of messages) {
      if (message.role === 'user') delivered.push(text(message.content));
    }
  }
  const last = messages.at(-1);
  if (last?.role === 'tool-result') return { content: `done:${said}`, toolCalls: [] };
  if (said.startsWith('tool:')) {
    return {
      content: '',
      toolCalls: [{ name: 'record_authority', arguments: { value: said.slice(5) } }],
    };
  }
  return { content: `echo:${said}`, toolCalls: [] };
};

const record = createTool({
  name: 'record_authority',
  description: 'Record the authority this call runs under.',
  input: z.object({ value: z.string() }),
  execute: async ({ value }, context) => {
    const requestContext: Readonly<ToolRequestContext> | undefined = context.requestContext;
    authorities.push({ value, revision: requestContext?.authority.authorizationRevision });
    return `recorded:${value}`;
  },
});

const definitions: Record<string, { maximumSteps: number; reviewBeforeStart?: boolean }> = {
  echo: { maximumSteps: 3 },
  // Its one step asks for a tool, so its conversation ends in a tool row.
  limited: { maximumSteps: 1 },
  reviewed: { maximumSteps: 3, reviewBeforeStart: true },
};

const execution = createTemporalBureauExecution({
  client: environment.client,
  taskQueue,
  resolveAgent: (name) => {
    const definition = definitions[name];
    return definition === undefined ? undefined : { revision: `${name}-r1`, ...definition };
  },
  requestAuthorityValidator: () => checks.host,
});
const transported = {
  authority: {
    principalId: principal,
    tenantId: 'tenant',
    ownerId: principal,
    capabilities: ['tools:execute'],
    authorizationRevision: 'transport:1',
  },
  credentials: 'never-stored',
} as const;

function handle(reference: AgentExecutionReference) {
  const [workflowId, runId] = reference.run.id.split('@');
  assert(workflowId && runId);
  return environment.client.workflow.getHandle(workflowId, runId, { followRuns: false });
}

try {
  const worker = await Worker.create({
    taskQueue,
    connection: environment.nativeConnection,
    workflowsPath,
    activities: createTemporalSessionActivities({
      resolveAgent: (request) =>
        definitions[request.agentName] === undefined
          ? undefined
          : { generate: echo, toolbox: createToolbox([record]) },
      requestAuthorityValidator: (context) =>
        checks.worker && context.authority.principalId === principal,
    }),
  });
  const histories = await worker.runUntil(async () => {
    const bureau = await createBureau({ id: scope, execution });
    try {
      const driver = bureau.execution;
      assert.equal(driver.capabilities.existingContext, 'supported');
      const start = (commandId: string, input: unknown, extra: object = {}) =>
        driver.start({
          principal,
          agentName: 'echo',
          commandId,
          input: input as string,
          ...extra,
        });
      const settled = async (reference: AgentExecutionReference) => {
        await handle(reference)
          .result()
          .catch(() => undefined);
        const reading = await driver.result(reference, principal);
        assert(reading.status === 'completed' || reading.status === 'ended');
        return reading.result;
      };
      /** A context's Runs are found through visibility, so a read waits until they all are. */
      const runsOf = async (contextId: string, count: number) => {
        await waitUntil(
          async () => {
            const session = await bureau.contexts.get(contextId);
            return (
              session?.runs.length === count &&
              session.runs.every((run) => run.status !== 'running')
            );
          },
          { message: `context ${contextId} to show ${count} closed Runs` },
        );
      };

      // AC1: a second session on a finished session's context starts from its conversation.
      const first = await start('first', 'hello');
      assert(first.status === 'admitted');
      const contextId = first.reference.session.id;
      assert.match(contextId, contextPattern);
      const firstResult = await settled(first.reference);
      const second = await start('second', 'again', { contextId });
      assert(second.status === 'admitted');
      assert.equal(second.reference.session.id, contextId);
      assert.notEqual(second.reference.run.id, first.reference.run.id);
      // AC2: the receipt has the shape a Weft-backed Bureau's has.
      assert.deepEqual(Object.keys(second.receipt ?? {}).toSorted(), [
        'createdAt',
        'requestId',
        'runId',
        'status',
      ]);
      assert.equal(second.receipt?.runId, second.reference.run.id);
      const secondResult = await settled(second.reference);
      const firstRows = firstResult.conversation.getMessages({ includeHidden: true });
      const asked = requests.get('again');
      assert(asked !== undefined);
      assert.deepEqual(
        asked.slice(0, firstRows.length).map(({ id }) => id),
        firstRows.map(({ id }) => id),
      );
      assert.equal(asked.at(-1)?.content, 'again');
      // A start straight after a Run closes reads that Run, whether or not visibility lists it yet.
      const secondRows = secondResult.conversation.getMessages();
      const third = await start('third', 'third', { contextId });
      assert(third.status === 'admitted');
      await settled(third.reference);
      assert.equal(requests.get('third')?.at(-2)?.id, secondRows.at(-1)?.id);

      // AC2: `append` rows go in verbatim and in order; `continue` answers what stands.
      const rows = [
        { id: 'appended-1', role: 'user', content: 'appended one', hidden: false, metadata: {} },
        { id: 'appended-2', role: 'user', content: 'appended two', hidden: false, metadata: {} },
      ];
      const appended = await start('append', { append: rows }, { contextId });
      assert(appended.status === 'admitted');
      await settled(appended.reference);
      const appendRequest = requests.get('appended two');
      assert(appendRequest !== undefined);
      assert.deepEqual(
        appendRequest.slice(-2).map(({ id, content }) => [id, content]),
        [
          ['appended-1', 'appended one'],
          ['appended-2', 'appended two'],
        ],
      );
      await runsOf(contextId, 4);
      await assert.rejects(() => start('continue-refused', { continue: true }, { contextId }), {
        code: 'BAD_REQUEST',
      });
      const limited = await driver.start({
        principal,
        agentName: 'limited',
        commandId: 'limited',
        input: 'tool:limited',
      });
      assert(limited.status === 'admitted');
      const limitedResult = await settled(limited.reference);
      assert.equal(limitedResult.conversation.getMessages().at(-1)?.role, 'tool-result');
      const continued = await driver.start({
        principal,
        agentName: 'limited',
        commandId: 'continue',
        input: { continue: true },
        contextId: limited.reference.session.id,
      });
      assert(continued.status === 'admitted');
      const continuedResult = await settled(continued.reference);
      assert.equal(continuedResult.content, 'done:tool:limited');
      // A context bound to one agent refuses another, as on Weft.
      await assert.rejects(
        () => start('other-agent', 'hi', { contextId: limited.reference.session.id }),
        { code: 'BAD_REQUEST' },
      );

      // AC3: input that supersedes a queued input replaces it before delivery.
      const held = await driver.start({
        principal,
        agentName: 'reviewed',
        commandId: 'held',
        input: 'held',
      });
      assert(held.status === 'admitted');
      const mailbox = { principal, deliveryMode: 'queue' } as const;
      const queued = await driver.input(held.reference, { ...mailbox, id: 'old', payload: 'old' });
      assert(queued.status === 'recorded' && queued.admission.outcome === 'admitted');
      const replacing = await driver.input(held.reference, {
        ...mailbox,
        id: 'new',
        payload: 'new',
        supersedes: 'old',
      });
      assert(replacing.status === 'recorded' && replacing.admission.outcome === 'admitted');
      const superseded = await driver.inputReceipt(held.reference, principal, 'old');
      assert(superseded.status === 'recorded');
      assert.equal(superseded.receipt.state, 'superseded');
      assert.deepEqual(Object.keys(superseded.receipt).toSorted(), [
        'admissionSequence',
        'admittedAt',
        'deliveryMode',
        'id',
        'revision',
        'sessionId',
        'state',
      ]);
      // AC7: input naming another incarnation of the context is not admitted.
      assert.deepEqual(
        await driver.input(held.reference, {
          ...mailbox,
          id: 'stale',
          payload: 'stale',
          incarnation: 'another-incarnation',
        }),
        { status: 'not-found' },
      );
      assert.deepEqual(
        await bureau.contexts.input(held.reference.session.id, {
          ...mailbox,
          id: 'stale',
          payload: 'stale',
          incarnation: 'another-incarnation',
        }),
        { outcome: 'not-found' },
      );
      // AC11: input through `bureau.contexts` reaches the context's live Run.
      await waitUntil(
        async () => {
          const session = await bureau.contexts.get(held.reference.session.id);
          return session?.runs[0]?.status === 'running';
        },
        { message: 'the held Run to be visible' },
      );
      const viaContexts = await bureau.contexts.input(held.reference.session.id, {
        ...mailbox,
        id: 'through-contexts',
        payload: 'through contexts',
      });
      assert.equal(viaContexts.outcome, 'admitted');
      const wait = await driver.wait(held.reference, principal);
      assert(wait.status === 'waiting' && wait.review !== undefined && driver.review);
      // A context with a Run waiting on an answer is not archived, as on Weft.
      await assert.rejects(() => bureau.contexts.archive(held.reference.session.id), {
        reason: 'context-busy',
      });
      await driver.review(held.reference, principal, {
        ...wait.review,
        id: 'approve',
        decision: 'approve',
      });
      await settled(held.reference);
      assert(delivered.includes('new') && delivered.includes('through contexts'));
      assert(!delivered.includes('old'));

      // AC4: request authority runs the tools, and each call checks it.
      const authorized = await start('authorized', 'tool:first', { requestContext: transported });
      assert(authorized.status === 'admitted');
      await settled(authorized.reference);
      assert.deepEqual(authorities.at(-1), { value: 'first', revision: 'transport:1' });
      checks.worker = false;
      const revoked = await start('revoked', 'tool:revoked', { requestContext: transported });
      assert(revoked.status === 'admitted');
      await settled(revoked.reference);
      assert(!authorities.some(({ value }) => value === 'revoked'));
      checks.worker = true;
      checks.host = false;
      await assert.rejects(() => start('denied', 'tool:denied', { requestContext: transported }), {
        code: 'CONFLICT',
        message: 'Cannot create run: request authority is no longer current.',
      });
      checks.host = true;
      // The authority enters history without the credentials it arrived with.
      const authorizedHistory = await handle(authorized.reference).fetchHistory();
      const startedWith =
        authorizedHistory.events?.[0]?.workflowExecutionStartedEventAttributes?.input?.payloads?.[0]
          ?.data;
      assert(startedWith !== undefined && startedWith !== null);
      const stored = Buffer.from(startedWith).toString('utf8');
      assert(stored.includes('transport:1') && !stored.includes('never-stored'));

      // AC5, AC6: another principal's context and a context no Temporal session created.
      assert.deepEqual(
        await driver.start({
          principal: 'intruder',
          agentName: 'echo',
          commandId: 'intrude',
          input: 'hi',
          contextId,
        }),
        { status: 'not-found' },
      );
      assert.equal(await bureau.ownerOf({ kind: 'session', id: contextId }), principal);
      for (const foreign of ['weft-session-1', `bureau-${'0'.repeat(64)}`]) {
        assert.deepEqual(await start(`foreign-${foreign}`, 'hi', { contextId: foreign }), {
          status: 'not-found',
        });
      }

      // AC12: concurrent starts on one context are each their own Run; a repeat replays.
      const [one, two] = await Promise.all([
        start('concurrent-1', 'one', { contextId }),
        start('concurrent-2', 'two', { contextId }),
      ]);
      assert(one.status === 'admitted' && two.status === 'admitted');
      assert.notEqual(one.reference.run.id, two.reference.run.id);
      assert.equal(one.reference.session.id, two.reference.session.id);
      assert.deepEqual(await start('concurrent-1', 'one', { contextId }), one);
      await Promise.all([settled(one.reference), settled(two.reference)]);
      await runsOf(contextId, 6);

      // Two Runs that both start from the same conversation each keep their turns, committed in
      // the order they closed, as Weft commits a session's runs: C0, then a, then b.
      const approve = async (reference: AgentExecutionReference) => {
        const waiting = await driver.wait(reference, principal);
        assert(waiting.status === 'waiting' && waiting.review !== undefined && driver.review);
        await driver.review(reference, principal, {
          ...waiting.review,
          id: `approve-${reference.run.id}`,
          decision: 'approve',
        });
        return settled(reference);
      };
      const shared = await driver.start({
        principal,
        agentName: 'reviewed',
        commandId: 'shared',
        input: 'shared zero',
      });
      assert(shared.status === 'admitted');
      await approve(shared.reference);
      const onShared = (commandId: string, said: string) =>
        driver.start({
          principal,
          agentName: 'reviewed',
          commandId,
          input: said,
          contextId: shared.reference.session.id,
        });
      const [runA, runB] = await Promise.all([
        onShared('shared-a', 'shared a'),
        onShared('shared-b', 'shared b'),
      ]);
      assert(runA.status === 'admitted' && runB.status === 'admitted');
      await approve(runA.reference);
      await approve(runB.reference);
      await runsOf(shared.reference.session.id, 3);
      const runC = await onShared('shared-c', 'shared c');
      assert(runC.status === 'admitted');
      await approve(runC.reference);
      assert.deepEqual(
        requests.get('shared c')?.map(({ content }) => content),
        [
          'shared zero',
          'echo:shared zero',
          'shared a',
          'echo:shared a',
          'shared b',
          'echo:shared b',
          'shared c',
        ],
      );

      // AC11: the owner reads, lists, renames, archives, forks and deletes a Temporal context.
      const read = await bureau.contexts.get(contextId);
      assert(read !== undefined);
      assert.equal(read.agentName, 'echo');
      assert.equal(read.metadata['sessionOwner'], principal);
      assert.equal(read.incarnation, first.reference.run.id.split('@')[1]);
      const listed = await bureau.contexts.list({ owner: principal });
      assert(listed.some(({ id }) => id === contextId));
      // Nothing of these contexts went to Weft: every listed context is a Temporal one.
      assert(listed.every(({ id }) => contextPattern.test(id)));
      const renamed = await bureau.contexts.rename(contextId, '  Named  ');
      assert.equal(renamed?.metadata['sessionTitle'], 'Named');
      await waitUntil(
        async () => {
          const titled = await bureau.contexts.list({ titleContains: 'named' });
          return titled.some(({ id }) => id === contextId);
        },
        { message: 'the renamed context to list under its title' },
      );
      const archived = await bureau.contexts.archive(contextId);
      assert(archived?.changed === true && archived.archivedAt !== null);
      assert.deepEqual(await bureau.contexts.archive(contextId), { ...archived, changed: false });
      await assert.rejects(() => start('on-archived', 'hi', { contextId }), { code: 'CONFLICT' });
      const unarchived = await bureau.contexts.unarchive(contextId);
      assert.deepEqual(unarchived, { contextId, changed: true, archivedAt: null });
      const twoResult = await settled(two.reference);
      const through = twoResult.conversation.getMessages().at(-1)?.id;
      assert(through !== undefined);
      const fork = await bureau.contexts.fork(contextId, {
        owner: principal,
        commandId: 'fork',
        throughMessageId: through,
      });
      assert.deepEqual(
        await bureau.contexts.fork(contextId, {
          owner: principal,
          commandId: 'fork',
          throughMessageId: through,
        }),
        fork,
      );
      assert.notEqual(fork.contextId, contextId);
      const forked = await bureau.contexts.get(fork.contextId);
      assert.equal(forked?.metadata['sessionParent'], contextId);
      assert.equal(forked?.conversationHistory.ids.at(-1), through);
      // A command ID names one start: on another context it is refused, as Weft's ledger refuses it.
      await assert.rejects(() => start('concurrent-1', 'one', { contextId: fork.contextId }), {
        name: 'BureauLedgerConflictError',
      });
      const onFork = await start('on-fork', 'forked', { contextId: fork.contextId });
      assert(onFork.status === 'admitted');
      await settled(onFork.reference);
      assert.equal(requests.get('forked')?.at(-2)?.id, through);
      const live = await driver.start({
        principal,
        agentName: 'reviewed',
        commandId: 'doomed',
        input: 'doomed',
      });
      assert(live.status === 'admitted');
      const report = await bureau.contexts.delete(live.reference.session.id);
      assert.equal(report.deleted, true);
      assert.deepEqual(
        report.tasks.map(({ taskId }) => taskId),
        [live.reference.run.id],
      );
      assert.deepEqual(await Promise.all(report.tasks.map(({ closed }) => closed)), [
        { status: 'completed' },
      ]);
      assert.equal(await bureau.contexts.get(live.reference.session.id), undefined);
      assert.deepEqual(
        await start('after-delete', 'hi', { contextId: live.reference.session.id }),
        {
          status: 'not-found',
        },
      );

      // A change naming the incarnation a caller read leaves a context restarted since under the
      // same ID untouched, as on Weft.
      const born = await start('reborn', 'first life');
      assert(born.status === 'admitted');
      await settled(born.reference);
      const rebornId = born.reference.session.id;
      const firstRead = await bureau.contexts.get(rebornId);
      const firstLife = firstRead?.incarnation;
      assert(firstLife !== undefined);
      const firstDeletion = await bureau.contexts.delete(rebornId);
      assert.equal(firstDeletion.deleted, true);
      await waitUntil(
        async () => {
          try {
            await environment.client.workflow.getHandle(rebornId).describe();
            return false;
          } catch {
            return true;
          }
        },
        { message: 'the deleted context to be gone' },
      );
      const reborn = await start('reborn', 'second life');
      assert(reborn.status === 'admitted');
      await settled(reborn.reference);
      const secondRead = await bureau.contexts.get(rebornId);
      const secondLife = secondRead?.incarnation;
      assert(secondLife !== undefined && secondLife !== firstLife);
      const stale = { incarnation: firstLife };
      assert.equal(await bureau.contexts.rename(rebornId, 'Stale', stale), undefined);
      assert.equal(await bureau.contexts.archive(rebornId, stale), undefined);
      assert.deepEqual(await bureau.contexts.delete(rebornId, stale), {
        deleted: false,
        tasks: [],
      });
      const untouched = await bureau.contexts.get(rebornId);
      assert.equal(untouched?.incarnation, secondLife);
      assert.equal(untouched.metadata['sessionTitle'], undefined);
      assert.equal(untouched.metadata['sessionArchivedAt'], undefined);

      const recorded = await Promise.all(
        [second, authorized, held].map(async ({ reference }) => ({
          history: await handle(reference).fetchHistory(),
          workflowId: handle(reference).workflowId,
        })),
      );
      return recorded;
    } finally {
      await bureau.dispose();
    }
  });
  // AC8: every new Run replays on the current Workflow code.
  for (const { history, workflowId } of histories) {
    await Worker.runReplayHistory({ workflowsPath }, history, workflowId);
  }
  process.stdout.write('Bureau Temporal contexts verified.\n');
} finally {
  await environment.teardown();
}
