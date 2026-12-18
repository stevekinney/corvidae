/**
 * A Temporal-backed Bureau's Runs through `bureau.tasks`, its audit trail and its management
 * operations, as a Weft-backed Bureau serves its own tasks (COR-3188), against a real Temporal
 * server: listed and read as task views from visibility and each Run, filtered and paged, kept
 * from every other principal but one holding the cross-owner scope, listed the same by a new host,
 * continued on their context through `bureau.tasks.start`, audited when started, cancelled and
 * decided, kept off attention while they wait on a person, and a decision's surface kept on the
 * conversation, the closed review and the audit entry. Its Workers run in this process.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { principalFromApiKey } from '@lostgradient/backchannel';
import {
  createBureau,
  createBureauHandler,
  createMemoryAssetStorage,
  type AgentExecutionReference,
  type Bureau,
} from '@lostgradient/bureau';
import { createTemporalBureauExecution } from '@lostgradient/bureau/temporal';
import { createAgent } from '@lostgradient/operative';
import { MemoryStorage } from '@lostgradient/storage';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { DefaultLogger, Runtime, Worker } from '@temporalio/worker';

import { sessionMemoKey, sessionWorkflowName, type SessionIdentity } from './contract';
import {
  APPROVAL_AGENTS,
  approvalActivities,
  approvalDefinition,
  approvalStore,
  savedResultFile,
} from './session-approval-fixtures.test-support';
import { APPROVAL_VERIFIED } from './session-approval-protocol.test-support';

const [workflowsPath] = process.argv.slice(2);
assert(workflowsPath);
Runtime.install({ logger: new DefaultLogger('ERROR') });
const environment = await TestWorkflowEnvironment.createLocal();
const directory = await mkdtemp(join(tmpdir(), 'corvidae-bureau-tasks-'));
const journalPath = join(directory, 'journal.json');
const approvals = approvalStore(join(directory, 'approvals.json'), journalPath);
const savedResults = savedResultFile(join(directory, 'saved-results.json'));
const scope = 'corvidae-tasks';
const taskQueue = 'corvidae-tasks';

const LISTS = 'lists Temporal sessions through bureau.tasks';
const AUDITS = 'audits Temporal start, cancel and review decisions';
const OWNERS = 'keeps Temporal tasks with their owner';
const RESTARTS = 'lists Temporal tasks after a host restart';
const CONTINUES = 'continues a Temporal context through bureau.tasks.start';
const SURFACE = "keeps a Temporal decision's surface";
const ATTENTION = 'keeps a waiting Temporal session off bureau.attention as Weft does';

/** The agent the Bureau admits with a review before its first step. */
const PRE_START = 'approval-safe';

/** The owners of record a credential's subject gives, as the management operations derive them. */
const ALICE = 'api-key:alice';
const BOB = 'api-key:bob';
const KEYS: Record<string, { readonly subject: string; readonly scopes: string[] }> = {
  'alice-key': { subject: 'alice', scopes: [] },
  'bob-key': { subject: 'bob', scopes: [] },
  'reader-key': { subject: 'reader', scopes: ['bureau.tasks:read'] },
};

/** The agent whose Worker cannot resolve its revision, so its first step fails the Run. */
const BROKEN = 'broken';

/** A Bureau on the scenario's queue, with storage of its own, so it keeps an audit trail. */
function host() {
  return createBureau({
    id: scope,
    // The management handler serves the asset operations too, so it needs an asset service.
    assets: { storage: createMemoryAssetStorage() },
    storage: new MemoryStorage(),
    // A Weft agent, whose context starts and continues on Weft beside the Temporal ones.
    agents: { weft: createAgent({ generate: async () => ({ content: 'Weft.', toolCalls: [] }) }) },
    execution: createTemporalBureauExecution({
      client: environment.client,
      taskQueue,
      resolveAgent: (name) =>
        name === PRE_START
          ? { ...approvalDefinition, reviewBeforeStart: true }
          : (APPROVAL_AGENTS as readonly string[]).includes(name)
            ? approvalDefinition
            : name === BROKEN
              ? { revision: 'broken-r1', maximumSteps: 1 }
              : undefined,
    }),
  });
}

/** The tests a case failed in. Each failure is reported as it happens, so one run shows them all. */
const failures = new Set<string>();
async function check(
  tests: string | readonly string[],
  name: string,
  run: () => Promise<void>,
): Promise<void> {
  try {
    await run();
  } catch (error) {
    for (const test of typeof tests === 'string' ? [tests] : tests) failures.add(test);
    process.stderr.write(
      `Case "${name}" of "${String(tests)}" failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
    );
  }
}

function handle(reference: AgentExecutionReference) {
  const [workflowId, runId] = reference.run.id.split('@');
  assert(workflowId && runId);
  return environment.client.workflow.getHandle(workflowId, runId, { followRuns: false });
}

/** The reference of a Run a task handle names. */
function referenceOf(id: string, contextId: string): AgentExecutionReference {
  return {
    version: 1,
    run: { kind: 'agent-run', scope, id },
    session: { kind: 'session', scope, id: contextId },
  };
}

/** The Runs whose closed histories the scenario replays at its end. */
const replays: AgentExecutionReference[] = [];

/** What a management operation answered. */
interface Answer {
  readonly result?: Record<string, unknown> & {
    readonly tasks?: readonly Record<string, unknown>[];
    readonly totalSize?: number;
  };
  readonly error?: { readonly message?: string; readonly data?: { readonly httpStatus?: number } };
}

/** The scenario's Bureau, with its one Weft agent. */
type Host = Awaited<ReturnType<typeof host>>;
/** A task as `bureau.tasks` reads it. */
type TaskView = NonNullable<Awaited<ReturnType<Bureau['tasks']['get']>>>;

/** Every page of the owner's listing, by `limit`, with the `totalSize` each page answered. */
async function everyPage(
  on: Host,
  query: { readonly owner?: string; readonly status?: TaskView['status'] },
  limit: number,
): Promise<{ ids: string[]; totals: number[] }> {
  const ids: string[] = [];
  const totals: number[] = [];
  let pageToken: string | undefined;
  do {
    const page = await on.tasks.list({
      principal: ALICE,
      ...query,
      limit,
      ...(pageToken === undefined ? {} : { pageToken }),
    });
    ids.push(...page.tasks.map((task) => task.id));
    totals.push(page.totalSize);
    pageToken = page.nextPageToken ?? undefined;
  } while (pageToken !== undefined);
  return { ids, totals };
}

try {
  const bureau = await host();
  const handler = createBureauHandler(bureau, {
    authentication: {
      auditSink: () => undefined,
      resolveApiKeyPrincipal: async (key) => {
        const held = Object.hasOwn(KEYS, key) ? KEYS[key] : undefined;
        return held === undefined
          ? null
          : principalFromApiKey({ subject: held.subject, scopes: [...held.scopes] });
      },
    },
  });
  const call = async (key: string, method: string, params: unknown): Promise<Answer> => {
    const response = await handler(
      new Request('http://localhost/jsonrpc', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'X-API-Key': key },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      }),
    );
    return (await response.json()) as Answer;
  };
  const start = async (agentName: string, id: string) => {
    const started = await bureau.execution.start({
      principal: ALICE,
      agentName,
      commandId: id,
      input: id,
    });
    assert.equal(started.status, 'admitted');
    replays.push(started.reference);
    return started.reference;
  };
  /** The review the Run holds once it waits, as the driver's `wait` names it. */
  const heldReview = async (reference: AgentExecutionReference) => {
    let reviewId: string | undefined;
    await waitUntil(
      async () => {
        const wait = await bureau.execution.wait(reference, ALICE);
        reviewId = wait.status === 'waiting' ? wait.review?.reviewId : undefined;
        return reviewId !== undefined;
      },
      { message: `${reference.run.id} to wait for a review` },
    );
    assert(reviewId !== undefined);
    return reviewId;
  };
  /** The task view once it reads `status`, as the Run reaches it. */
  const viewAt = async (id: string, status: TaskView['status']): Promise<TaskView> => {
    let view: TaskView | undefined;
    await waitUntil(
      async () => {
        view = await bureau.tasks.get(id);
        // A read goes to the Run by its ID, never through visibility: a task it does not find is
        // a failure now, not something to wait for.
        assert(view !== undefined, `Task "${id}" is not found.`);
        return view.status === status;
      },
      { message: `${id} to read ${status}` },
    );
    assert(view !== undefined);
    return view;
  };
  /** The owner's listing once visibility lists every one of `ids`, as it catches up. */
  const listedFor = async (on: Host, ids: readonly string[]): Promise<string[]> => {
    let listed: string[] = [];
    // Each task reads by its ID first, which needs no visibility, so a task the Bureau cannot
    // find fails now instead of waiting for a listing that never names it.
    for (const id of ids)
      assert((await on.tasks.get(id)) !== undefined, `Task "${id}" is not found.`);
    await waitUntil(
      async () => {
        const pages = await everyPage(on, { owner: ALICE }, 100);
        listed = pages.ids;
        return ids.every((id) => listed.includes(id));
      },
      { message: `${ids.join(', ')} to be listed` },
    );
    return listed;
  };
  const verified = (name: string) => {
    if (!failures.has(name)) process.stdout.write(`${APPROVAL_VERIFIED}${name}\n`);
  };

  const worker = await Worker.create({
    connection: environment.nativeConnection,
    taskQueue,
    workflowsPath,
    activities: approvalActivities({ journalPath, approvals, savedResults }),
  });

  await worker.runUntil(async () => {
    const held = await start('approval', 'tasks-held');
    const heldId = await heldReview(held);

    // AC1: a Run reads as a task view of its owner's, with the Run reference, its context, agent,
    // owner, status, times, open waits and wake time. The first read has no visibility to wait on.
    await check(LISTS, 'reads a held Run as a task view', async () => {
      const view = await bureau.tasks.get(held.run.id);
      assert(view !== undefined, `${held.run.id} is not a task`);
      assert.equal(view.id, held.run.id);
      assert.equal(view.contextId, held.session.id);
      assert.equal(view.agentName, 'approval');
      assert.equal(view.owner, ALICE);
      assert.equal(view.status, 'input-required');
      assert.equal(view.finishReason, null);
      assert.equal(view.failure, null);
      assert.equal(view.wakeAt, null);
      assert(Number.isFinite(Date.parse(view.createdAt)), view.createdAt);
      assert(Date.parse(view.updatedAt) >= Date.parse(view.createdAt), view.updatedAt);
      assert.equal(view.openWaits.length, 1);
      const [wait] = view.openWaits;
      assert(wait?.kind === 'tool-approval', JSON.stringify(view.openWaits));
      assert.equal(wait.reviewId, heldId);
      assert(heldId.endsWith(`/approval/${wait.callId}`), heldId);
      // Usage, stalls, loops and retries are not Temporal's to report.
      assert.equal(view.usage, null);
      assert.deepEqual(view.attention, []);
      assert.equal(view.retrying, null);
    });

    // AC2: a finished Run's status is its Workflow's, with Weft's finish reason and failure.
    const done = await start('approval', 'tasks-done');
    const doneId = await heldReview(done);
    await bureau.reviews.resolve({ id: doneId, decision: 'deny', principal: ALICE });
    await handle(done).result();
    const broken = await start(BROKEN, 'tasks-broken');
    const canceled = await start('approval', 'tasks-canceled');
    await heldReview(canceled);
    // A Run of the Bureau's session type that no Worker serves, which times out.
    const idleWorkflowId = `bureau-${'0'.repeat(63)}1`;
    const idleIdentity: SessionIdentity = {
      version: 1,
      scope,
      principal: ALICE,
      sessionId: idleWorkflowId,
      commandId: 'tasks-timed-out',
      digest: '0'.repeat(64),
      agentName: 'approval',
    };
    const idleStarted = await environment.client.workflow.start(sessionWorkflowName, {
      workflowId: idleWorkflowId,
      taskQueue: 'corvidae-tasks-idle',
      args: [],
      memo: { [sessionMemoKey]: idleIdentity },
      workflowExecutionTimeout: '1 second',
    });
    const timedOutId = `${idleWorkflowId}@${idleStarted.firstExecutionRunId}`;

    await check(LISTS, 'reads each finished Run with its Workflow status', async () => {
      // The Run has already completed, so its first read needs no wait.
      const first = await bureau.tasks.get(done.run.id);
      assert.equal(first?.status, 'completed');
      const completed = await viewAt(done.run.id, 'completed');
      const read = await bureau.execution.result(done, ALICE);
      assert.equal(read.status, 'completed');
      assert.equal(completed.finishReason, read.result.finishReason);
      assert.equal(completed.failure, null);
      assert.equal(completed.statusMessage, null);
      const failed = await viewAt(broken.run.id, 'failed');
      assert.equal(failed.finishReason, 'error');
      assert.equal(failed.agentName, BROKEN);
      // Weft's failure: the error's code, and null where the engine does not know a field.
      assert.deepEqual(failed.failure, {
        step: null,
        errorCode: 'BUREAU_DEFINITION_UNAVAILABLE',
        errorKind: null,
        toolCall: null,
      });
      assert.equal(failed.statusMessage, 'The pinned Bureau agent definition is unavailable.');
      const cancel = await bureau.tasks.cancel(canceled.run.id);
      assert.deepEqual(cancel, { receipt: 'cancel-requested' });
      const stopped = await viewAt(canceled.run.id, 'canceled');
      assert.equal(stopped.finishReason, 'aborted');
      assert.equal(stopped.failure, null);
      assert.equal(stopped.statusMessage, null);
      assert.equal(stopped.cleanup, 'canceled');
      assert.deepEqual(stopped.openWaits, []);
      // A repeated cancel finds the Run settled, as Weft's does.
      assert.deepEqual(await bureau.tasks.cancel(canceled.run.id), { receipt: 'canceled' });
      const timedOut = await viewAt(timedOutId, 'failed');
      assert.equal(timedOut.finishReason, 'error');
      // A timeout is no error the Run raised, so it has no code; its message is the Workflow's.
      assert.equal(timedOut.failure, null);
      assert.match(timedOut.statusMessage ?? '', /timed out/i);
    });

    // AC3: the listing filters by context, agent, status and owner, and pages by token with the
    // same total on every page.
    await check(LISTS, 'filters and pages the Temporal tasks', async () => {
      // Before any wait on visibility: the driver serves its Runs as tasks.
      assert.equal(bureau.execution.capabilities.tasks, 'supported');
      const mine = [held.run.id, done.run.id, broken.run.id, canceled.run.id, timedOutId];
      await listedFor(bureau, mine);
      // Visibility reports a closed Run's status late; wait until it lists the canceled one.
      await waitUntil(
        async () => {
          const pages = await everyPage(bureau, { owner: ALICE, status: 'canceled' }, 100);
          return pages.ids.includes(canceled.run.id);
        },
        { message: 'the canceled Run to be listed as canceled' },
      );
      const byContext = await bureau.tasks.list({
        principal: ALICE,
        contextId: held.session.id,
        limit: 100,
      });
      assert.deepEqual(
        byContext.tasks.map((task) => task.id),
        [held.run.id],
      );
      const byAgent = await bureau.tasks.list({ principal: ALICE, agentName: BROKEN, limit: 100 });
      assert.deepEqual(
        byAgent.tasks.map((task) => task.id),
        [broken.run.id],
      );
      const byStatus = await everyPage(bureau, { owner: ALICE, status: 'input-required' }, 100);
      assert(byStatus.ids.includes(held.run.id), String(byStatus.ids));
      assert(!byStatus.ids.includes(done.run.id), String(byStatus.ids));
      const forBob = await everyPage(bureau, { owner: BOB }, 100);
      assert.deepEqual(
        forBob.ids.filter((id) => mine.includes(id)),
        [],
      );
      const whole = await everyPage(bureau, { owner: ALICE }, 100);
      const paged = await everyPage(bureau, { owner: ALICE }, 2);
      assert.equal(new Set(paged.ids).size, paged.ids.length, String(paged.ids));
      assert.deepEqual(paged.ids.toSorted(), whole.ids.toSorted());
      assert(paged.totals.length > 1, String(paged.totals));
      assert(
        paged.totals.every((total) => total === paged.ids.length),
        String(paged.totals),
      );
    });

    // AC6: another principal neither lists, reads nor cancels the owner's Run, each answered as
    // an unknown task is, and a caller with the cross-owner scope lists and reads it. Attention
    // never names it: a Run waiting on a person is the person's work, as on Weft.
    await check(OWNERS, 'keeps the Temporal tasks from another principal', async () => {
      const readByAlice = await call('alice-key', 'bureau.tasks.get', { taskId: held.run.id });
      assert.equal(readByAlice.result?.['id'], held.run.id, JSON.stringify(readByAlice));
      const listedForBob = await call('bob-key', 'bureau.tasks.list', { limit: 100 });
      const bobIds = (listedForBob.result?.tasks ?? []).map((task) => String(task['id']));
      assert(listedForBob.result !== undefined, JSON.stringify(listedForBob));
      assert(!bobIds.includes(held.run.id), String(bobIds));
      const read = await call('bob-key', 'bureau.tasks.get', { taskId: held.run.id });
      const unknownId = `${held.run.id.split('@')[0]}@00000000-0000-0000-0000-000000000000`;
      const unknown = await call('bob-key', 'bureau.tasks.get', { taskId: unknownId });
      assert.equal(read.error?.data?.httpStatus, 404, JSON.stringify(read));
      assert.equal(unknown.error?.data?.httpStatus, 404, JSON.stringify(unknown));
      assert.equal(
        read.error?.message?.replace(held.run.id, '<id>'),
        unknown.error?.message?.replace(unknownId, '<id>'),
      );
      const cancel = await call('bob-key', 'bureau.tasks.cancel', { taskId: held.run.id });
      assert.equal(cancel.error?.data?.httpStatus, 404, JSON.stringify(cancel));
      const stillHeld = await bureau.tasks.get(held.run.id);
      assert.equal(stillHeld?.status, 'input-required');
      const listedForAlice = await call('alice-key', 'bureau.tasks.list', { limit: 100 });
      assert(
        (listedForAlice.result?.tasks ?? []).some((task) => task['id'] === held.run.id),
        JSON.stringify(listedForAlice),
      );
      const listedForReader = await call('reader-key', 'bureau.tasks.list', { limit: 100 });
      assert(
        (listedForReader.result?.tasks ?? []).some((task) => task['id'] === held.run.id),
        JSON.stringify(listedForReader),
      );
      const readByReader = await call('reader-key', 'bureau.tasks.get', { taskId: held.run.id });
      assert.equal(readByReader.result?.['id'], held.run.id, JSON.stringify(readByReader));
      const attention = await bureau.attention();
      assert(
        !attention.items.some((item) => 'runId' in item && item.runId === held.run.id),
        JSON.stringify(attention.items),
      );
    });

    // AC8: a start on a Temporal context through `bureau.tasks.start` is a Run on that context,
    // and a Weft context still starts on Weft.
    let continued: AgentExecutionReference | undefined;
    await check([CONTINUES, AUDITS], 'continues a Temporal context', async () => {
      const options = { contextId: done.session.id, principal: ALICE, commandId: 'continue' };
      const task = await bureau.tasks.start('approval', 'tasks-continued', options);
      assert(task.id.startsWith(`${done.session.id}-run-`), task.id);
      assert.equal(task.contextId, done.session.id);
      assert.equal(task.receipt?.runId, task.id);
      continued = referenceOf(task.id, task.contextId);
      replays.push(continued);
      const retry = await bureau.tasks.start('approval', 'tasks-continued', options);
      assert.equal(retry.id, task.id);
      const view = await bureau.tasks.get(task.id);
      assert.equal(view?.contextId, done.session.id);
      assert.equal(view?.owner, ALICE);
      const weft = await bureau.tasks.start('weft', 'Hello.', { principal: ALICE });
      assert(!weft.id.startsWith('bureau-'), weft.id);
      await weft.result();
      const followUp = await bureau.tasks.start('weft', 'Again.', {
        principal: ALICE,
        contextId: weft.contextId,
      });
      assert.equal(followUp.contextId, weft.contextId);
      assert(!followUp.id.startsWith('bureau-'), followUp.id);
      await followUp.result();
      // Weft's and Temporal's tasks list together.
      const listed = await listedFor(bureau, [weft.id, followUp.id, task.id]);
      assert.equal(new Set(listed).size, listed.length, String(listed));
    });

    // AC5: the routed start and a decision through `bureau.reviews` write Weft's audit entries
    // with the acting principal, once each, which the Run's owner reads and no one else does.
    await check(AUDITS, 'audits the routed start and the decision', async () => {
      assert(continued !== undefined);
      const runId = continued.run.id;
      const reviewId = await heldReview(continued);
      await bureau.reviews.resolve({ id: reviewId, decision: 'deny', principal: ALICE });
      await handle(continued).result();
      const trail = bureau.internals.auditTrail;
      assert(trail !== undefined);
      const records = await trail.query({ runId });
      assert.deepEqual(
        records.map((record) => [record.type, record.principal]),
        [
          ['run.started', ALICE],
          ['review.tool-approval.denied', ALICE],
        ],
      );
      const [started] = records;
      assert.deepEqual(started?.detail, { agentName: 'approval', sessionId: done.session.id });
      const forAlice = await bureau.audit.query({ runId }, { owner: ALICE });
      assert.equal(forAlice.records.length, 2, JSON.stringify(forAlice));
      const forBob = await bureau.audit.query({ runId }, { owner: BOB });
      assert.deepEqual(forBob.records, []);
    });

    // AC5: a cancel through `bureau.tasks` writes Weft's `run.aborted` entry once, with no
    // principal, as Weft's action stream writes it, even though the Run was cancelled twice.
    await check(AUDITS, 'audits the routed cancel', async () => {
      const trail = bureau.internals.auditTrail;
      assert(trail !== undefined);
      const aborted = await trail.query({ runId: canceled.run.id, type: 'run.aborted' });
      assert.equal(aborted.length, 1, JSON.stringify(aborted));
      const [entry] = aborted;
      assert.equal(entry?.principal, undefined);
      // The rest of Weft's event depends on the runtime's `Event`; the unit test compares the
      // whole of it with Weft's own entry.
      const detail = entry?.detail as Record<string, unknown> | undefined;
      assert.equal(detail?.['reason'], 'Aborted via API');
      assert.equal(
        detail?.['error'],
        JSON.stringify({
          name: 'AbortAgentRunError',
          message: 'Aborted via API',
          kind: 'abort',
          code: 'ABORTED',
        }),
      );
      assert(detail !== undefined && !('step' in detail) && !('usage' in detail));
      const forAlice = await bureau.audit.query({ runId: canceled.run.id }, { owner: ALICE });
      assert(
        forAlice.records.some((record) => record.type === 'run.aborted'),
        JSON.stringify(forAlice),
      );
    });

    // AC4: a Run waiting on a person, for a tool call's approval or for its review before it
    // starts, is the person's work, as on Weft: attention names neither, nor does either view.
    await check(ATTENTION, 'keeps waiting Temporal sessions off attention', async () => {
      const waiting = await start(PRE_START, 'tasks-pre-start');
      const preStartId = await heldReview(waiting);
      const review = await bureau.reviews.get(preStartId);
      assert.equal(review?.kind, 'human-wait');
      for (const id of [held.run.id, waiting.run.id]) {
        const view = await bureau.tasks.get(id);
        assert.equal(view?.status, 'input-required', id);
        assert.deepEqual(view?.attention, [], id);
        assert.equal(view?.stalledSince, null, id);
      }
      const attention = await bureau.attention();
      for (const id of [held.run.id, waiting.run.id]) {
        assert(
          !attention.items.some((item) => 'runId' in item && item.runId === id),
          JSON.stringify(attention.items),
        );
      }
      const stalled = await bureau.tasks.list({
        principal: ALICE,
        attention: 'stalled',
        limit: 100,
      });
      assert.deepEqual(
        stalled.tasks.map((task) => task.id).filter((id) => id.startsWith('bureau-')),
        [],
      );
      await bureau.reviews.resolve({ id: preStartId, decision: 'deny', principal: ALICE });
      await handle(waiting).result();
    });

    // AC11: where a decision was made reaches the conversation's outcome row, the closed review
    // and the decision's audit entry, as on Weft.
    await check(SURFACE, 'keeps the surface of a Temporal decision', async () => {
      const surfaced = await start('approval', 'tasks-surface');
      const reviewId = await heldReview(surfaced);
      await bureau.reviews.resolve({
        id: reviewId,
        decision: 'approve',
        principal: ALICE,
        decisionSurface: 'chat',
      });
      await handle(surfaced).result();
      const closed = await bureau.reviews.get(reviewId);
      assert.equal(closed?.status, 'approved');
      assert.equal(closed?.decisionSurface, 'chat');
      const context = await bureau.contexts.get(surfaced.session.id);
      assert(context !== undefined);
      const history = context.conversationHistory;
      const rows = history.ids.map((id) => history.messages[id]);
      const outcome = rows.find((row) => row?.metadata?.['approvalDecision'] !== undefined);
      assert(outcome !== undefined, 'No outcome row records its decision.');
      const recorded = outcome.metadata?.['approvalDecision'] as
        Record<string, unknown> | undefined;
      assert.deepEqual(recorded?.['decisionSurface'], 'chat');
      const trail = bureau.internals.auditTrail;
      assert(trail !== undefined);
      const [decided] = await trail.query({
        runId: surfaced.run.id,
        type: 'review.tool-approval.approved',
      });
      const detail = decided?.detail as Record<string, unknown> | undefined;
      assert.equal(detail?.['decisionSurface'], 'chat');
    });

    // AC7: a new host reads visibility afresh and lists the same Runs, none missing or repeated.
    await check(RESTARTS, 'lists the same Temporal tasks on a new host', async () => {
      // Before any wait on visibility: the driver serves its Runs as tasks.
      assert.equal(bureau.execution.capabilities.tasks, 'supported');
      const mine = [held.run.id, done.run.id, broken.run.id, canceled.run.id, timedOutId];
      const listedBefore = await listedFor(bureau, mine);
      const before = listedBefore.filter((id) => id.startsWith('bureau-'));
      const restarted = await host();
      try {
        const listedAfter = await listedFor(restarted, before);
        const after = listedAfter.filter((id) => id.startsWith('bureau-'));
        assert.equal(new Set(after).size, after.length, String(after));
        assert.deepEqual(after.toSorted(), before.toSorted());
        const reread = await restarted.tasks.get(held.run.id);
        assert.equal(reread?.owner, ALICE);
      } finally {
        await restarted.dispose();
      }
    });

    // Settle the held Run, so its history closes for the replay below.
    await bureau.reviews.resolve({ id: heldId, decision: 'deny', principal: ALICE });
    await handle(held).result();
    await handle(broken)
      .result()
      .catch(() => undefined);
    // A case that failed before its cancel leaves the Run held; it ends here either way.
    await handle(canceled)
      .cancel()
      .catch(() => undefined);
    await handle(canceled)
      .result()
      .catch(() => undefined);
  });

  for (const name of [LISTS, OWNERS, CONTINUES, AUDITS, SURFACE, ATTENTION]) verified(name);

  // AC9: every Run's history replays on the current code.
  await check(RESTARTS, 'replays the histories of the listed Runs', async () => {
    const histories = await Promise.all(
      replays.map(async (reference) => ({
        workflowId: handle(reference).workflowId,
        history: await handle(reference).fetchHistory(),
      })),
    );
    const replayed = [];
    for await (const result of Worker.runReplayHistories({ workflowsPath }, histories)) {
      replayed.push(result);
    }
    assert.equal(replayed.length, histories.length);
    assert.deepEqual(
      replayed.filter((result) => result.error !== undefined),
      [],
    );
  });
  verified(RESTARTS);
  await bureau.dispose();
  assert.deepEqual([...failures], [], 'Every failed case is reported above.');
  process.stdout.write('Bureau Temporal tasks verified.\n');
} finally {
  await environment.teardown();
  await rm(directory, { recursive: true, force: true });
}
