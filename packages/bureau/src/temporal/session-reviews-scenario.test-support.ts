/**
 * The reviews of a Temporal-backed Bureau's Runs through `bureau.reviews` and its management
 * operations, as a Weft-backed Bureau serves its own (COR-3184), against a real Temporal server:
 * listed for their owner from visibility and each Run, decided as the driver decides them, kept
 * from every other principal but one holding the cross-owner scope, read with their status once
 * decided or expired, and listed the same by a new host. Its Workers run in this process.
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
  type PendingReview,
} from '@lostgradient/bureau';
import { createTemporalBureauExecution } from '@lostgradient/bureau/temporal';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { DefaultLogger, Runtime, Worker } from '@temporalio/worker';

import {
  APPROVAL_AGENTS,
  approvalActivities,
  approvalDefinition,
  approvalStore,
  countOf,
  savedResultFile,
} from './session-approval-fixtures.test-support';
import { APPROVAL_VERIFIED } from './session-approval-protocol.test-support';

const [workflowsPath] = process.argv.slice(2);
assert(workflowsPath);
Runtime.install({ logger: new DefaultLogger('ERROR') });
const environment = await TestWorkflowEnvironment.createLocal();
const directory = await mkdtemp(join(tmpdir(), 'corvidae-bureau-reviews-'));
const journalPath = join(directory, 'journal.json');
const approvals = approvalStore(join(directory, 'approvals.json'), journalPath);
const savedResults = savedResultFile(join(directory, 'saved-results.json'));
const scope = 'corvidae-reviews';
const connection = environment.nativeConnection;

/** How long an approval lasts on the queue whose approvals are meant to lapse. */
const LAPSING_TTL_MILLISECONDS = 6_000;

const LISTS = 'lists Temporal reviews through bureau.reviews';
const DECIDES = 'decides a Temporal review through bureau.reviews';
const OWNERS = 'keeps Temporal reviews with their owner';
const CLOSED = 'leaves a decided or expired Temporal review out of the list';
const RESTARTS = 'lists Temporal reviews after a host restart';

/** The owners of record a credential's subject gives, as the management operations derive them. */
const ALICE = 'api-key:alice';
const KEYS: Record<string, { readonly subject: string; readonly scopes: string[] }> = {
  'alice-key': { subject: 'alice', scopes: [] },
  'bob-key': { subject: 'bob', scopes: [] },
  'reader-key': { subject: 'reader', scopes: ['bureau.reviews:read'] },
  'resolver-key': { subject: 'resolver', scopes: ['bureau.reviews:resolve'] },
};

function bureauOn(taskQueue: string, reviewBeforeStart = false): Promise<Bureau> {
  return createBureau({
    id: scope,
    // The management handler serves the asset operations too, so it needs an asset service.
    assets: { storage: createMemoryAssetStorage() },
    execution: createTemporalBureauExecution({
      client: environment.client,
      taskQueue,
      resolveAgent: (name) =>
        (APPROVAL_AGENTS as readonly string[]).includes(name)
          ? { ...approvalDefinition, ...(reviewBeforeStart ? { reviewBeforeStart: true } : {}) }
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

const count = (event: string) => countOf(journalPath, event);
/** The Runs whose closed histories the scenario replays at its end. */
const replays: AgentExecutionReference[] = [];

/** What a management operation answered. */
interface Answer {
  readonly result?: Record<string, unknown> & {
    readonly reviews?: readonly Record<string, unknown>[];
  };
  readonly error?: { readonly message?: string; readonly data?: { readonly httpStatus?: number } };
}

/** The code a rejected promise's `BureauError` carries, and its class's name. */
async function refusal(promise: Promise<unknown>): Promise<{ name: string; code: string }> {
  try {
    await promise;
  } catch (error) {
    return {
      name: error instanceof Error ? error.name : typeof error,
      code: String((error as { code?: unknown }).code),
    };
  }
  throw new Error('The call was not refused.');
}

try {
  const bureau = await bureauOn('corvidae-reviews');
  const reviewed = await bureauOn('corvidae-reviews', true);
  const lapsing = await bureauOn('corvidae-reviews-lapsing');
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
  const listedFor = async (key: string) => {
    const answer = await call(key, 'bureau.reviews.list', {});
    assert(answer.result?.reviews !== undefined, JSON.stringify(answer));
    return answer.result.reviews.map((review) => String(review['id']));
  };
  const start = async (on: Bureau, agentName: string, id: string) => {
    const started = await on.execution.start({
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
  const heldReview = async (on: Bureau, reference: AgentExecutionReference) => {
    let reviewId: string | undefined;
    await waitUntil(
      async () => {
        const wait = await on.execution.wait(reference, ALICE);
        reviewId = wait.status === 'waiting' ? wait.review?.reviewId : undefined;
        return reviewId !== undefined;
      },
      { message: `${reference.run.id} to wait for a review` },
    );
    assert(reviewId !== undefined);
    return reviewId;
  };
  const pendingIds = async (on: Bureau) => {
    const pending = await on.reviews.listPending();
    return pending.map((review) => review.id);
  };
  /** The pending review of this ID, once `listPending` lists it, as visibility catches up. */
  const listed = async (reviewId: string): Promise<PendingReview> => {
    let found: PendingReview | undefined;
    await waitUntil(
      async () => {
        const pending = await bureau.reviews.listPending();
        found = pending.find((review) => review.id === reviewId);
        return found !== undefined;
      },
      { message: `${reviewId} to be listed` },
    );
    assert(found !== undefined);
    return found;
  };
  const verified = (name: string) => {
    if (!failures.has(name)) process.stdout.write(`${APPROVAL_VERIFIED}${name}\n`);
  };

  const workers = await Promise.all([
    Worker.create({
      connection,
      taskQueue: 'corvidae-reviews',
      workflowsPath,
      activities: approvalActivities({ journalPath, approvals, savedResults }),
    }),
    Worker.create({
      connection,
      taskQueue: 'corvidae-reviews-lapsing',
      workflowsPath,
      activities: approvalActivities({
        journalPath,
        approvals,
        savedResults,
        approvalBindingTtlMs: LAPSING_TTL_MILLISECONDS,
      }),
    }),
  ]);
  const [lastingWorker, lapsingWorker] = workers;

  await lastingWorker.runUntil(() =>
    lapsingWorker.runUntil(async () => {
      const approval = await start(bureau, 'approval', 'listed');
      const approvalId = await heldReview(bureau, approval);
      const preStart = await start(reviewed, 'approval', 'reviewed');
      const preStartId = await heldReview(reviewed, preStart);

      // AC1, AC2: the owner's pending reviews are listed with Weft's fields: a held call as a
      // tool approval with its call, tool, arguments and round, the review before the first step
      // as a human wait. The synchronous `list` stays Weft's.
      await check(LISTS, 'lists a held call and the review before the first step', async () => {
        const held = await listed(approvalId);
        assert(held.kind === 'tool-approval');
        assert.equal(held.runId, approval.run.id);
        assert.equal(held.sessionId, approval.session.id);
        assert.equal(held.agentName, 'approval');
        assert.equal(held.status, 'pending');
        assert.equal(held.round, 0);
        assert.equal(held.approval.toolName, 'transfer');
        assert.deepEqual(held.approval.arguments, { id: 'listed' });
        assert(approvalId.endsWith(`/approval/${held.approval.callId}`), approvalId);
        assert(held.requestedAt > 0 && held.requestedAt <= Date.now(), String(held.requestedAt));
        const waiting = await listed(preStartId);
        assert(waiting.kind === 'human-wait');
        assert.equal(waiting.runId, preStart.run.id);
        assert.equal(waiting.sessionId, preStart.session.id);
        assert.equal(waiting.signalName, 'bureau/session/review');
        assert.equal(waiting.status, 'pending');
        assert.deepEqual(bureau.reviews.list(), []);
        const answer = await call('alice-key', 'bureau.reviews.list', {});
        const reviews = answer.result?.reviews ?? [];
        const onWire = reviews.find((review) => review['id'] === approvalId);
        assert.equal(onWire?.['kind'], 'tool-approval', JSON.stringify(answer));
        assert.equal(onWire?.['round'], 0);
        assert.equal(
          reviews.find((review) => review['id'] === preStartId)?.['kind'],
          'human-wait',
          JSON.stringify(answer),
        );
      });

      // AC4: another principal neither lists, reads nor decides the owner's reviews, each
      // answered as an unknown review is; a caller with the cross-owner scope lists them.
      await check(OWNERS, 'keeps the reviews from another principal', async () => {
        const forBob = await listedFor('bob-key');
        assert(!forBob.includes(approvalId) && !forBob.includes(preStartId), String(forBob));
        const read = await call('bob-key', 'bureau.reviews.get', { id: approvalId });
        assert.equal(read.error?.data?.httpStatus, 404, JSON.stringify(read));
        const unknown = await call('bob-key', 'bureau.reviews.get', {
          id: `${approval.run.id}/approval/unknown-call`,
        });
        assert.equal(unknown.error?.data?.httpStatus, 404, JSON.stringify(unknown));
        const decided = await call('bob-key', 'bureau.reviews.resolve', {
          id: approvalId,
          decision: 'approve',
          round: 0,
        });
        assert.equal(decided.error?.data?.httpStatus, 404, JSON.stringify(decided));
        const stillPending = await bureau.reviews.get(approvalId);
        assert.equal(stillPending?.status, 'pending');
        const forReader = await listedFor('reader-key');
        assert(forReader.includes(approvalId) && forReader.includes(preStartId), String(forReader));
      });

      // AC3: a decision through `bureau.reviews` is the driver's decision: Weft's rules refuse a
      // reject without a reason and a stale round, an approve runs the call once as one through
      // the driver does, and a decision on a decided review answers as Weft's does.
      await check([DECIDES, CLOSED], 'decides reviews through bureau.reviews', async () => {
        assert.deepEqual(
          await refusal(
            bureau.reviews.resolve({ id: approvalId, decision: 'reject', principal: ALICE }),
          ),
          { name: 'BureauError', code: 'BAD_REQUEST' },
        );
        assert.deepEqual(
          await refusal(
            bureau.reviews.resolve({
              id: approvalId,
              decision: 'approve',
              round: 2,
              principal: ALICE,
            }),
          ),
          { name: 'ReviewRoundChangedError', code: 'CONFLICT' },
        );
        const approved = await call('alice-key', 'bureau.reviews.resolve', {
          id: approvalId,
          decision: 'approve',
          round: 0,
        });
        assert.deepEqual(
          approved.result,
          { id: approvalId, kind: 'tool-approval', decision: 'approve', receipt: 'applied' },
          JSON.stringify(approved),
        );
        await handle(approval).result();
        assert.equal(count('effect:transfer:listed'), 1);
        assert.equal(count('generate:listed:1'), 1);
        // The same decision through the driver has the same effect and leaves the same row.
        const driven = await start(bureau, 'approval', 'driven');
        const drivenId = await heldReview(bureau, driven);
        assert(bureau.execution.review);
        assert.deepEqual(
          await bureau.execution.review(driven, ALICE, {
            id: 'driven/approve',
            reviewId: drivenId,
            revision: 1,
            decision: 'approve',
          }),
          { status: 'admitted', decision: 'approve' },
        );
        await handle(driven).result();
        assert.equal(count('effect:transfer:driven'), 1);
        const outcomes = async (reference: AgentExecutionReference) => {
          const reading = await bureau.execution.result(reference, ALICE);
          assert(reading.status === 'completed', JSON.stringify(reading));
          return reading.result.conversation
            .getMessages()
            .filter((message) => message.role === 'tool-result')
            .map((message) => message.toolResult?.outcome);
        };
        assert.deepEqual(await outcomes(approval), await outcomes(driven));
        assert.deepEqual(await outcomes(approval), ['success']);
        // A decision on a review already decided: the same decision finds none pending, and
        // another loses to the one recorded.
        assert.deepEqual(
          await refusal(
            bureau.reviews.resolve({ id: approvalId, decision: 'approve', principal: ALICE }),
          ),
          { name: 'BureauError', code: 'NOT_FOUND' },
        );
        assert.deepEqual(
          await refusal(
            bureau.reviews.resolve({ id: approvalId, decision: 'deny', principal: ALICE }),
          ),
          { name: 'ReviewAlreadyResolvedError', code: 'CONFLICT' },
        );
        // A reject with its reason, and the review before the first step decided by a caller
        // with the cross-owner scope, who the Run records as its decider.
        const rejectedRun = await start(bureau, 'approval', 'rejected');
        const rejectedId = await heldReview(bureau, rejectedRun);
        const rejected = await call('alice-key', 'bureau.reviews.resolve', {
          id: rejectedId,
          decision: 'reject',
          reason: 'Not this one.',
          round: 0,
        });
        assert.deepEqual(rejected.result, {
          id: rejectedId,
          kind: 'tool-approval',
          decision: 'reject',
          receipt: 'applied',
          feedback: 'Not this one.',
        });
        await handle(rejectedRun).result();
        assert.equal(count('effect:transfer:rejected'), 0);
        const started = await call('resolver-key', 'bureau.reviews.resolve', {
          id: preStartId,
          decision: 'approve',
        });
        assert.deepEqual(
          started.result,
          { id: preStartId, kind: 'human-wait', decision: 'approve', receipt: 'applied' },
          JSON.stringify(started),
        );
        // AC5: each decided review leaves the list, and `get` reads it with its status.
        const pending = await pendingIds(bureau);
        for (const id of [approvalId, rejectedId, preStartId, drivenId]) {
          assert(!pending.includes(id), id);
        }
        const read = await bureau.reviews.get(approvalId);
        assert.equal(read?.status, 'approved');
        assert.equal(read?.resolvedBy, ALICE);
        assert.equal(typeof read?.resolvedAt, 'number');
        const readRejected = await bureau.reviews.get(rejectedId);
        assert.equal(readRejected?.status, 'rejected');
        assert.equal(readRejected?.resolutionReason, 'Not this one.');
        const readPreStart = await bureau.reviews.get(preStartId);
        assert.equal(readPreStart?.status, 'approved');
        assert.equal(readPreStart?.resolvedBy, 'api-key:resolver');
        const onWire = await call('alice-key', 'bureau.reviews.get', { id: approvalId });
        assert.equal(onWire.result?.['status'], 'approved', JSON.stringify(onWire));
      });

      // AC5: an approval that lapses leaves the list, and `get` reads it as expired, decided by
      // the expiry, before and after its Run ends.
      await check(CLOSED, 'leaves an expired review out of the list', async () => {
        const lapsed = await start(lapsing, 'approval', 'lapsed');
        const lapsedId = await heldReview(lapsing, lapsed);
        await listed(lapsedId);
        await waitUntil(
          async () => {
            const pending = await pendingIds(bureau);
            return !pending.includes(lapsedId);
          },
          {
            message: 'the lapsed approval to leave the list',
          },
        );
        const read = await bureau.reviews.get(lapsedId);
        assert.equal(read?.status, 'expired');
        assert.equal(read?.resolvedBy, 'system:expiry');
        await handle(lapsed).result();
        const after = await bureau.reviews.get(lapsedId);
        assert.equal(after?.status, 'expired');
        assert.equal(after?.resolvedBy, 'system:expiry');
        assert.equal(count('effect:transfer:lapsed'), 0);
      });

      // AC6: a new host on the same namespace lists the same pending reviews, which it reads from
      // visibility and the Runs alone.
      await check(RESTARTS, 'lists the same reviews from a new host', async () => {
        const kept = await start(bureau, 'approval', 'kept');
        const keptId = await heldReview(bureau, kept);
        await listed(keptId);
        const restarted = await bureauOn('corvidae-reviews');
        try {
          await waitUntil(
            async () => {
              const [before, after] = await Promise.all([
                pendingIds(bureau),
                pendingIds(restarted),
              ]);
              return (
                after.includes(keptId) &&
                JSON.stringify(before.toSorted()) === JSON.stringify(after.toSorted())
              );
            },
            { message: 'the new host to list the same reviews' },
          );
          const keptReview = await restarted.reviews.get(keptId);
          assert.equal(keptReview?.status, 'pending');
          assert.equal(await restarted.ownerOf({ kind: 'review', id: keptId }), ALICE);
          assert.equal(await restarted.ownerOf({ kind: 'run', id: kept.run.id }), ALICE);
          // Settle it, so its history closes for the replay below.
          await restarted.reviews.resolve({ id: keptId, decision: 'deny', principal: ALICE });
          await handle(kept).result();
        } finally {
          await restarted.dispose();
        }
      });
    }),
  );

  for (const name of [LISTS, OWNERS, DECIDES]) verified(name);

  // AC8: every Run's history, the reviews Query's patch included, replays on the current code.
  await check([CLOSED, RESTARTS], 'replays the histories of reviewed Runs', async () => {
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
  verified(CLOSED);
  verified(RESTARTS);
  await Promise.all([bureau.dispose(), reviewed.dispose(), lapsing.dispose()]);
  assert.deepEqual([...failures], [], 'Every failed case is reported above.');
  process.stdout.write('Bureau Temporal reviews verified.\n');
} finally {
  await environment.teardown();
  await rm(directory, { recursive: true, force: true });
}
